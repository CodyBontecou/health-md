use super::*;
use crate::{
    ClientError,
    direct::{
        admit_android_export_request, fake_peer_tests::PairedAndroidPeer,
        negotiate_android_export_peer, record_android_acceptance, record_android_progress,
        record_android_rejection,
    },
    file_receiver::GeneratedDestination,
    packet::PacketConnection,
    secure_channel::{SecureChannel, SecurePayload, V2SecurePayload},
    v2_receiver::V2ArtifactReceipt,
};
use healthmd_protocol::{
    ANDROID_APPLICATION_PROTOCOL_VERSION, MAXIMUM_PACKET_BYTES, TRANSFER_FRAME_BYTES,
    encoding::{SwiftUuid, canonical_json},
    wire::{DirectMessage, PeerCapabilities, PeerPlatform, TransferCapabilities, Unlabeled},
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{
        AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader as AsyncBufReader,
    },
    net::{TcpListener, TcpStream},
    process::{Child as AsyncChild, Command as AsyncCommand},
    time::{Instant, timeout, timeout_at},
};

struct ConnectionFixture {
    request: v2::ExportRequest,
    destination_root: Option<PathBuf>,
    accepted: v2::ExportAccepted,
    session: v2::TransferSession,
    manifest: v2::ArtifactManifest,
    partition: v2::TransferPartition,
    frame: Vec<u8>,
    complete: v2::TransferPartitionComplete,
    finalize: v2::TransferFinalize,
}

#[derive(Clone, Copy, PartialEq)]
enum Journey {
    Confirm,
    Disconnect,
    Reconnect,
    Cancel,
    Reject,
    Stall,
    RefuseCapabilities,
}

#[derive(Clone)]
pub(crate) struct SyntheticAndroidTransfer {
    node: PathBuf,
    journey: Journey,
    launches: Arc<AtomicUsize>,
}

tokio::task_local! {
    pub(crate) static SYNTHETIC_ANDROID_TRANSFER: SyntheticAndroidTransfer;
}

fn synthetic_source_hello(source: Uuid, product_id: v2::ProductId) -> v2::SourceHello {
    let (schema, format, providers, settings_policies) = match product_id {
        v2::ProductId::AndroidProviderNativeSnapshotV1 => (
            "healthmd.android_provider_native_snapshot",
            v2::ArtifactFormat::Json,
            vec!["health_connect".into()],
            Vec::new(),
        ),
        v2::ProductId::GeneratedFilesV1 => (
            "healthmd.generated-files",
            v2::ArtifactFormat::Markdown,
            Vec::new(),
            vec![v2::SettingsPolicy::SavedDeviceSettings],
        ),
        _ => panic!("unexpected synthetic product"),
    };
    v2::SourceHello {
        source: v2::SourceIdentity {
            installation_id: source,
            platform: v2::SourcePlatform::Android,
            display_name: "Synthetic Android".into(),
            app_version: "test".into(),
        },
        products: vec![v2::ProductCapability {
            product_id,
            artifact_schema: v2::ArtifactSchema {
                id: schema.into(),
                major: 1,
            },
            formats: vec![format],
            providers,
            settings_policies,
            supports_resume: true,
        }],
        limits: v2::ProtocolLimits {
            maximum_control_bytes: MAXIMUM_PACKET_BYTES.try_into().unwrap(),
            maximum_chunk_bytes: TRANSFER_FRAME_BYTES.try_into().unwrap(),
            preferred_partition_bytes: 512 * 1024,
        },
    }
}

async fn send_source_hellos(
    peer: &mut SecureChannel,
    source: Uuid,
    destination: Uuid,
    protocol_version: i32,
    source_hello: Option<v2::SourceHello>,
) {
    let hello = PeerCapabilities {
        export_history_observation_versions: None,
        scoped_daily_note_versions: None,
        protocol_versions: vec![protocol_version],
        platform: PeerPlatform::Android,
        installation_id: SwiftUuid(source),
        supported_raw_profiles: Vec::new(),
        supports_durable_jobs: true,
        supports_canonical_extraction: true,
        transfer: TransferCapabilities::default(),
        query: None,
        wake: None,
    };
    peer.send(&DirectMessage::Hello(Unlabeled::from(hello)))
        .await
        .unwrap();
    let SecurePayload::Message(reply) = peer.receive().await.unwrap() else {
        panic!("expected CLI Hello");
    };
    let DirectMessage::Hello(Unlabeled { value: reply }) = *reply else {
        panic!("expected CLI Hello");
    };
    assert_eq!(reply.installation_id, SwiftUuid(destination));
    assert_eq!(reply.platform, PeerPlatform::Cli);
    if let Some(source_hello) = source_hello {
        peer.send_v2(&v2::Envelope::new(v2::Message::SourceHello(source_hello)))
            .await
            .unwrap();
    }
}

fn spawn_connection_candidate(node: &Path) -> Result<AsyncChild, ClientError> {
    let package = std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").map_or_else(
        || Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/healthmd-typescript"),
        PathBuf::from,
    );
    assert!(package.is_absolute());
    let package = package.canonicalize().expect("preview package exists");
    let dist = package.join("dist");
    AsyncCommand::new(node)
        .kill_on_drop(true)
        .env_clear()
        .current_dir(&package)
        .arg("--permission")
        .arg(format!("--allow-fs-read={}/*", dist.display()))
        .arg(dist.join("desktop/internal/private-direct-v2-runner.mjs"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| ClientError::UnexpectedMessage)
}

async fn drive_connection(
    node: &Path,
    layout: &StorageLayout,
    jobs: &V2JobStore,
    fixture: &ConnectionFixture,
    journey: Journey,
    paired: &PairedAndroidPeer,
) -> Option<Vec<u8>> {
    let job_id = fixture.request.job_id;
    let (source, destination) = paired.binding();
    assert_eq!(fixture.accepted.peer_binding.source_installation_id, source);
    assert_eq!(
        fixture.accepted.peer_binding.destination_installation_id,
        destination
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let peer = tokio::spawn({
        let request = fixture.request.clone();
        let accepted = fixture.accepted.clone();
        let session = fixture.session.clone();
        let manifest = fixture.manifest.clone();
        let open = v2::TransferOpen {
            session: session.clone(),
            partition: fixture.partition.clone(),
        };
        let frame = fixture.frame.clone();
        let complete = fixture.complete.clone();
        let finalize = fixture.finalize.clone();
        let paired = paired.clone();
        async move {
            if journey == Journey::Reconnect {
                paired.assert_wrong_credential_refused(address).await;
            }
            let mut peer = paired.connect(address).await;
            let product = if journey == Journey::RefuseCapabilities {
                v2::ProductId::GeneratedFilesV1
            } else {
                request.product.product_id()
            };
            send_source_hellos(
                &mut peer,
                source,
                destination,
                ANDROID_APPLICATION_PROTOCOL_VERSION,
                Some(synthetic_source_hello(source, product)),
            )
            .await;
            if journey == Journey::RefuseCapabilities {
                assert!(matches!(
                    peer.receive_v2().await,
                    Err(ClientError::Connection(_))
                ));
                return None;
            }
            assert!(
                matches!(peer.receive_v2().await.unwrap().message, v2::Message::ExportRequest(value) if value == request)
            );
            if journey == Journey::Stall {
                assert!(matches!(
                    peer.receive_v2().await,
                    Err(ClientError::Connection(_))
                ));
                return None;
            }
            peer.send_v2(&v2::Envelope::new(v2::Message::Ping(v2::Empty {})))
                .await
                .unwrap();
            assert!(matches!(
                peer.receive_v2().await.unwrap().message,
                v2::Message::Pong(_)
            ));
            if journey == Journey::Reject {
                peer.send_v2(&v2::Envelope::new(v2::Message::ExportRejected(
                    v2::ExportFailure {
                        job_id: None,
                        code: v2::ErrorCode::UnsupportedProvider,
                        phase: v2::ExportPhase::Preparing,
                        retryable: false,
                        public_message: "Synthetic peer details.".into(),
                        details: [("synthetic".into(), vec!["private detail".into()])].into(),
                    },
                )))
                .await
                .unwrap();
                return None;
            }
            peer.send_v2(&v2::Envelope::new(v2::Message::ExportAccepted(accepted)))
                .await
                .unwrap();
            if journey == Journey::Cancel {
                peer.send_v2(&v2::Envelope::new(v2::Message::ExportProgress(
                    v2::ExportProgress {
                        job_id,
                        phase: v2::ExportPhase::Preparing,
                        completed_units: 1,
                        total_units: 2,
                        committed_bytes: 0,
                        message: "Synthetic progress.".into(),
                    },
                )))
                .await
                .unwrap();
            }
            for message in [
                v2::Message::TransferSession(session),
                v2::Message::ArtifactManifest(manifest),
                v2::Message::TransferOpen(open),
            ] {
                peer.send_v2(&v2::Envelope::new(message)).await.unwrap();
            }
            let v2::Message::TransferDisposition(disposition) =
                peer.receive_v2().await.unwrap().message
            else {
                panic!("unexpected disposition");
            };
            if journey == Journey::Reconnect {
                assert_eq!(
                    disposition.disposition,
                    v2::TransferDispositionKind::AlreadyCommitted
                );
            } else {
                assert_eq!(disposition.disposition, v2::TransferDispositionKind::Needed);
                peer.send_binary_transfer_frame(&frame).await.unwrap();
                assert!(
                    matches!(peer.receive_v2().await.unwrap().message, v2::Message::TransferChunkAcknowledgement(value) if value.accepted)
                );
                if journey == Journey::Cancel {
                    assert!(
                        matches!(peer.receive_v2().await.unwrap().message, v2::Message::Cancel(value) if value.job_id == job_id)
                    );
                    peer.send_v2(&v2::Envelope::new(v2::Message::CancelAcknowledged(
                        v2::JobPayload { job_id },
                    )))
                    .await
                    .unwrap();
                    return None;
                }
                peer.send_v2(&v2::Envelope::new(v2::Message::TransferPartitionComplete(
                    complete,
                )))
                .await
                .unwrap();
                assert!(
                    matches!(peer.receive_v2().await.unwrap().message, v2::Message::TransferPartitionAcknowledgement(value) if value.accepted)
                );
            }
            peer.send_v2(&v2::Envelope::new(v2::Message::TransferFinalize(finalize)))
                .await
                .unwrap();
            let final_ack = peer.receive_v2().await.unwrap();
            assert!(matches!(
                &final_ack.message,
                v2::Message::TransferFinalAcknowledgement(value) if value.accepted
            ));
            if journey != Journey::Disconnect {
                peer.send_v2(&v2::Envelope::new(v2::Message::CompletionConfirmed(
                    v2::JobPayload { job_id },
                )))
                .await
                .unwrap();
            }
            Some(encode_v2_plaintext(&final_ack).unwrap())
        }
    });
    let driver = SyntheticAndroidTransfer {
        node: node.to_path_buf(),
        journey,
        launches: Arc::default(),
    };
    let launches = Arc::clone(&driver.launches);
    let export_timeout = if journey == Journey::Stall {
        Duration::from_secs(3)
    } else {
        Duration::from_secs(8)
    };
    let result = SYNTHETIC_ANDROID_TRANSFER
        .scope(
            driver,
            paired.export(
                layout,
                listener,
                fixture.request.clone(),
                fixture.destination_root.clone(),
                journey == Journey::Reconnect,
                export_timeout,
            ),
        )
        .await;
    assert_eq!(
        launches.load(Ordering::Relaxed),
        usize::from(journey != Journey::RefuseCapabilities)
    );
    match journey {
        Journey::Disconnect | Journey::Stall => {
            assert!(matches!(result, Err(ClientError::ExportPaused(job)) if job == job_id))
        }
        Journey::RefuseCapabilities => assert!(matches!(
            result, Err(ClientError::InvalidTransfer(message))
                if message == "the Android app does not advertise the requested export product"
        )),
        Journey::Cancel => assert!(matches!(result, Err(ClientError::Cancelled))),
        Journey::Reject => assert!(
            matches!(result, Err(ClientError::ExportRejected(value)) if value.code == v2::ErrorCode::UnsupportedProvider)
        ),
        Journey::Confirm | Journey::Reconnect => {
            assert_eq!(
                result.unwrap().receipt,
                V2ArtifactReceiver::new(layout.clone(), jobs.clone())
                    .receipt(job_id)
                    .unwrap()
            );
        }
    }
    let final_acknowledgement = timeout(Duration::from_secs(5), peer)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        jobs.load(job_id).unwrap().state,
        match journey {
            Journey::Disconnect => JobState::AwaitingPeerAcknowledgement,
            Journey::Cancel => JobState::Cancelled,
            Journey::Reject => JobState::Failed,
            Journey::Stall | Journey::RefuseCapabilities => JobState::Paused,
            _ => JobState::Completed,
        }
    );
    final_acknowledgement
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn drive_candidate(
    driver: &SyntheticAndroidTransfer,
    layout: &StorageLayout,
    jobs: &V2JobStore,
    admitted_request: &v2::ExportRequest,
    channel: &mut SecureChannel,
    deadline: Instant,
    scoped_daily_note_version: Option<i32>,
) -> Result<V2ArtifactReceipt, ClientError> {
    timeout_at(
        deadline,
        run_candidate(
            driver,
            layout,
            jobs,
            admitted_request,
            channel,
            deadline,
            scoped_daily_note_version,
        ),
    )
    .await
    .map_err(|_| ClientError::TimedOut)?
}

async fn write_runner(
    input: &mut tokio::process::ChildStdin,
    reply: Value,
) -> Result<(), ClientError> {
    let mut bytes = serde_json::to_vec(&reply).map_err(|_| ClientError::MalformedPacket)?;
    bytes.push(b'\n');
    input
        .write_all(&bytes)
        .await
        .map_err(|_| ClientError::UnexpectedMessage)
}

#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
async fn run_candidate(
    driver: &SyntheticAndroidTransfer,
    layout: &StorageLayout,
    jobs: &V2JobStore,
    admitted_request: &v2::ExportRequest,
    channel: &mut SecureChannel,
    deadline: Instant,
    scoped_daily_note_version: Option<i32>,
) -> Result<V2ArtifactReceipt, ClientError> {
    let journey = driver.journey;
    let job_id = admitted_request.job_id;
    let destination = jobs
        .load(job_id)?
        .peer_binding
        .ok_or(ClientError::UnexpectedMessage)?
        .destination_installation_id;
    let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
    if admitted_request.product.product_id() == v2::ProductId::GeneratedFilesV1 {
        receiver.configure_scoped_daily_notes(scoped_daily_note_version)?;
    }
    receiver.set_deadline(deadline.into_std());
    let mut child = spawn_connection_candidate(&driver.node)?;
    driver.launches.fetch_add(1, Ordering::Relaxed);
    let mut input = child.stdin.take().unwrap();
    let mut output = AsyncBufReader::new(child.stdout.take().unwrap());
    write_runner(&mut input, json!({
        "version": 1,
        "request": STANDARD.encode(canonical_json(admitted_request).map_err(|_| ClientError::MalformedPacket)?),
    })).await?;
    let encode = |message| encode_v2_plaintext(&v2::Envelope::new(message)).unwrap();
    let mut expected_ack = Some(encode(v2::Message::ExportRequest(admitted_request.clone())));
    let mut terminal_error = None;
    let mut accepted = None;
    let mut inbound = None;
    let mut acknowledgements = 0;
    let mut final_acknowledgement = None;
    let mut cancellation_sent = false;
    let mut progress_count = 0;
    loop {
        let mut line = Vec::new();
        let limit = 4 * MAXIMUM_PACKET_BYTES.div_ceil(3) as u64 + 257;
        (&mut output)
            .take(limit)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| ClientError::UnexpectedMessage)?;
        if line.last() != Some(&b'\n') {
            return Err(ClientError::UnexpectedMessage);
        }
        let call: Value =
            serde_json::from_slice(&line).map_err(|_| ClientError::MalformedPacket)?;
        if let Some(outcome) = call["outcome"].as_str() {
            assert_eq!(
                outcome,
                match journey {
                    Journey::Disconnect => "disconnected",
                    Journey::Cancel => "cancelled",
                    Journey::Reject => "rejected",
                    _ => "confirmed",
                }
            );
            assert!(inbound.is_none() && expected_ack.is_none());
            break;
        }
        let request: PortCall = serde_json::from_value(call).unwrap();
        let bytes = STANDARD.decode(request.bytes).unwrap();
        let reply = if request.method == "cancellationRequested" {
            assert!(bytes.is_empty() && inbound.is_none());
            json!({"ok":true,"requested":jobs.cancellation_requested(job_id)})
        } else if request.method == "receive" {
            assert!(bytes.is_empty() && inbound.is_none() && expected_ack.is_none());
            match channel.receive_v2_payload().await {
                Ok(frame) => {
                    let (kind, plaintext) = match &frame {
                        V2SecurePayload::Message(envelope) => {
                            ("control", encode_v2_plaintext(envelope).unwrap())
                        }
                        V2SecurePayload::BinaryTransferFrame(bytes) => ("chunk", bytes.clone()),
                    };
                    if matches!(&frame, V2SecurePayload::Message(envelope) if matches!(envelope.message, v2::Message::Ping(_)))
                    {
                        expected_ack = Some(encode(v2::Message::Pong(v2::Empty {})));
                    } else {
                        inbound = Some(frame);
                    }
                    json!({"ok":true,"kind":kind,"bytes":STANDARD.encode(plaintext)})
                }
                Err(ClientError::Connection(_))
                    if journey == Journey::Disconnect && final_acknowledgement.is_some() =>
                {
                    json!({"ok":true,"eof":true})
                }
                Err(error) => panic!("unexpected synthetic channel failure: {error}"),
            }
        } else if request.method == "send" {
            let message = decode_v2_plaintext(&bytes).unwrap();
            let expected: Vec<u8> = if let Some(expected) = expected_ack.take() {
                expected
            } else {
                assert!(
                    journey == Journey::Cancel
                        && jobs.cancellation_requested(job_id)
                        && !cancellation_sent
                );
                cancellation_sent = true;
                encode(v2::Message::Cancel(v2::JobPayload { job_id }))
            };
            assert!(
                bytes == expected,
                "candidate sent a changed acknowledgement"
            );
            if journey == Journey::Cancel
                && matches!(
                    message.message,
                    v2::Message::TransferChunkAcknowledgement(_)
                )
            {
                jobs.request_cancellation(job_id)?;
            }
            channel.send_v2(&message).await?;
            acknowledgements += 1;
            json!({"ok":true})
        } else {
            match inbound.take().unwrap() {
                V2SecurePayload::BinaryTransferFrame(frame) => {
                    assert_eq!(request.method, "append");
                    assert!(bytes == frame, "candidate changed a binary frame");
                    expected_ack = Some(encode(v2::Message::TransferChunkAcknowledgement(
                        receiver.receive_binary_frame(&frame).unwrap(),
                    )));
                    json!({"ok":true})
                }
                V2SecurePayload::Message(envelope) => {
                    assert!(
                        bytes == encode_v2_plaintext(&envelope).unwrap(),
                        "candidate changed a control frame"
                    );
                    match (request.method.as_str(), envelope.message) {
                        ("acceptExport", v2::Message::ExportAccepted(value)) => {
                            record_android_acceptance(
                                jobs,
                                admitted_request,
                                destination,
                                accepted.as_ref(),
                                &value,
                            )
                            .unwrap();
                            accepted = Some(value);
                            json!({"ok":true})
                        }
                        ("recordRejection", v2::Message::ExportRejected(value)) => {
                            record_android_rejection(jobs, job_id, &value)?;
                            terminal_error = Some(if value.code == v2::ErrorCode::Cancelled {
                                ClientError::Cancelled
                            } else {
                                ClientError::ExportRejected(crate::ExportRejection {
                                    code: value.code,
                                    phase: value.phase,
                                    retryable: value.retryable,
                                })
                            });
                            json!({"ok":true})
                        }
                        ("recordProgress", v2::Message::ExportProgress(progress)) => {
                            record_android_progress(jobs, job_id, &progress).unwrap();
                            assert_eq!(
                                jobs.load(job_id).unwrap().message.as_deref(),
                                Some("Android direct export is progressing.")
                            );
                            progress_count += 1;
                            json!({"ok":true})
                        }
                        ("cancelAcknowledged", v2::Message::CancelAcknowledged(value)) => {
                            assert_eq!(value.job_id, job_id);
                            assert!(cancellation_sent && jobs.cancellation_requested(job_id));
                            assert_ne!(jobs.load(job_id).unwrap().state, JobState::Cancelled);
                            assert!(
                                layout
                                    .v2_artifact_spools_dir()
                                    .join(job_id.to_string())
                                    .join("pending.partition")
                                    .is_file()
                            );
                            jobs.mark_cancelled(job_id)?;
                            terminal_error = Some(ClientError::Cancelled);
                            json!({"ok":true})
                        }
                        ("admitSession", v2::Message::TransferSession(session)) => {
                            receiver
                                .prepare(
                                    admitted_request.clone(),
                                    accepted.clone().unwrap(),
                                    session,
                                )
                                .unwrap();
                            json!({"ok":true})
                        }
                        ("storeManifest", v2::Message::ArtifactManifest(manifest)) => {
                            receiver.store_manifest(manifest).unwrap();
                            json!({"ok":true})
                        }
                        ("prepare", v2::Message::TransferOpen(open)) => {
                            let disposition = receiver.disposition(open).unwrap();
                            let expected = if journey == Journey::Reconnect {
                                v2::TransferDispositionKind::AlreadyCommitted
                            } else {
                                v2::TransferDispositionKind::Needed
                            };
                            assert_eq!(disposition.disposition, expected);
                            let wire = if journey == Journey::Reconnect {
                                "already_committed"
                            } else {
                                "needed"
                            };
                            expected_ack =
                                Some(encode(v2::Message::TransferDisposition(disposition)));
                            json!({"ok":true,"disposition":wire})
                        }
                        ("commit", v2::Message::TransferPartitionComplete(complete)) => {
                            expected_ack =
                                Some(encode(v2::Message::TransferPartitionAcknowledgement(
                                    receiver.commit_partition(&complete).unwrap(),
                                )));
                            json!({"ok":true})
                        }
                        ("finalize", v2::Message::TransferFinalize(finalize)) => {
                            let bytes = encode(v2::Message::TransferFinalAcknowledgement(
                                receiver.finalize(&finalize).unwrap(),
                            ));
                            final_acknowledgement = Some(bytes.clone());
                            expected_ack = Some(bytes.clone());
                            json!({"ok":true,"acknowledgement":STANDARD.encode(bytes)})
                        }
                        ("confirm", v2::Message::CompletionConfirmed(confirmation)) => {
                            assert_eq!(confirmation.job_id, job_id);
                            assert_eq!(
                                jobs.load(job_id).unwrap().state,
                                JobState::AwaitingPeerAcknowledgement
                            );
                            receiver.acknowledge_completion(confirmation.job_id)?;
                            jobs.clear_cancellation_request(job_id);
                            json!({"ok":true})
                        }
                        _ => panic!("unexpected native port"),
                    }
                }
            }
        };
        write_runner(&mut input, reply).await?;
    }
    drop(input);
    assert_eq!(output.read(&mut [0]).await.unwrap(), 0);
    let finished = child
        .wait_with_output()
        .await
        .map_err(|_| ClientError::UnexpectedMessage)?;
    assert!(finished.status.success() && finished.stderr.is_empty());
    assert_eq!(
        acknowledgements,
        match journey {
            Journey::Reconnect => 4,
            Journey::Cancel => 5,
            Journey::Reject => 2,
            _ => 6,
        }
    );
    assert_eq!(progress_count, u32::from(journey == Journey::Cancel));
    if let Some(error) = terminal_error {
        return Err(error);
    }
    if journey == Journey::Disconnect {
        return Err(ClientError::UnexpectedMessage);
    }
    receiver.receipt(job_id)
}

fn synthetic_raw((source, destination): (Uuid, Uuid)) -> (ConnectionFixture, Vec<u8>) {
    let raw = raw_snapshot_fixture(
        Utc::now().with_nanosecond(0).unwrap(),
        source,
        destination,
        Uuid::from_u128(3),
    );
    (
        ConnectionFixture {
            request: raw.request,
            destination_root: None,
            accepted: raw.accepted,
            session: raw.session,
            manifest: raw.manifest,
            partition: raw.partition,
            frame: raw.frame,
            complete: raw.complete,
            finalize: raw.finalize,
        },
        raw.snapshot,
    )
}

fn synthetic_generated(target: &Path, binding: (Uuid, Uuid)) -> ConnectionFixture {
    let (mut fixture, _) = synthetic_raw(binding);
    fixture.destination_root = Some(target.to_path_buf());
    let destination = GeneratedDestination::open(target).unwrap();
    fixture.request.product = v2::ExportProduct::GeneratedFilesV1 {
        settings_policy: v2::SettingsPolicy::SavedDeviceSettings,
        profile_reference: None,
    };
    fixture.request.destination = Some(v2::DestinationBinding {
        binding_sha256: destination.binding_sha256().unwrap(),
        display_name: "synthetic".into(),
    });
    let fingerprint = v2::request_fingerprint(&fixture.request).unwrap();
    fixture.session.request_fingerprint.clone_from(&fingerprint);
    fixture
        .accepted
        .request_fingerprint
        .clone_from(&fingerprint);
    fixture.accepted.product_id = v2::ProductId::GeneratedFilesV1;
    fixture.accepted.provider_id = None;
    fixture.accepted.settings_snapshot_sha256 = Some("2".repeat(64));
    let bytes = b"fresh".to_vec();
    let digest = sha256_hex(&bytes);
    let count = u64::try_from(bytes.len()).unwrap();
    fixture.manifest.kind = v2::ArtifactKind::GeneratedFile;
    fixture.manifest.schema.id = "healthmd.generated-files".into();
    fixture.manifest.media_type = "text/markdown; charset=utf-8".into();
    fixture.manifest.byte_count = count;
    fixture.manifest.sha256.clone_from(&digest);
    fixture.manifest.provider_id = None;
    fixture.manifest.logical_checksum_sha256 = None;
    fixture.manifest.snapshot_status = None;
    fixture.manifest.relative_path = Some("daily.md".into());
    fixture.manifest.write_mode = Some(v2::FileWriteMode::Append);
    fixture.partition.byte_count = count;
    fixture.partition.sha256.clone_from(&digest);
    fixture.complete.partition_sha256.clone_from(&digest);
    fixture.finalize.request_fingerprint = fingerprint;
    fixture.finalize.total_bytes = count;
    fixture.finalize.final_partition_sha256 = Some(digest.clone());
    fixture.frame = encode_owned_transfer_chunk(&OwnedTransferChunk {
        transfer_id: fixture.partition.transfer_id.to_string(),
        sequence: 1,
        sha256: digest,
        chunk_bytes: bytes,
    })
    .unwrap();
    fixture
}

fn test_context() -> (PathBuf, tempfile::TempDir, StorageLayout, V2JobStore) {
    let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    assert!(node.is_absolute());
    let temporary = tempfile::TempDir::new().unwrap();
    let layout = StorageLayout {
        root: temporary.path().join("data"),
    };
    let jobs = V2JobStore::new(layout.clone()).unwrap();
    (node, temporary, layout, jobs)
}

#[tokio::test]
#[ignore = "requires a synthetic localhost peer"]
async fn synthetic_v2_connection_refuses_unqualified_sources_before_request() {
    let (fixture, _) = synthetic_raw((Uuid::from_u128(1), Uuid::from_u128(2)));
    let source = fixture.accepted.peer_binding.source_installation_id;
    let destination = fixture.accepted.peer_binding.destination_installation_id;
    let wrong_identity = Uuid::from_u128(10);
    let raw_hello = synthetic_source_hello(source, fixture.request.product.product_id());
    let mut wrong_provider = raw_hello.clone();
    wrong_provider.products[0].providers = vec!["synthetic_other".into()];
    let mut wrong_format = raw_hello.clone();
    wrong_format.products[0].formats = vec![v2::ArtifactFormat::Ndjson];
    let supported = ANDROID_APPLICATION_PROTOCOL_VERSION;

    for (advertised_source, version, source_hello, failure) in [
        (
            wrong_identity,
            supported,
            None,
            ClientError::Authentication(
                "the connected source identity changed during negotiation".into(),
            ),
        ),
        (
            source,
            1,
            None,
            ClientError::Authentication(
                "the connected Health.md source has no compatible application protocol".into(),
            ),
        ),
        (
            source,
            supported,
            Some(synthetic_source_hello(
                wrong_identity,
                fixture.request.product.product_id(),
            )),
            ClientError::Authentication(
                "the connected Android source advertised invalid capabilities".into(),
            ),
        ),
        (
            source,
            supported,
            Some(synthetic_source_hello(
                source,
                v2::ProductId::GeneratedFilesV1,
            )),
            ClientError::InvalidTransfer(
                "the Android app does not advertise the requested export product".into(),
            ),
        ),
        (
            source,
            supported,
            Some(wrong_provider),
            ClientError::InvalidTransfer(
                "the Android app does not advertise the requested provider or raw format".into(),
            ),
        ),
        (
            source,
            supported,
            Some(wrong_format),
            ClientError::InvalidTransfer(
                "the Android app does not advertise the requested provider or raw format".into(),
            ),
        ),
    ] {
        let key = [9; 32];
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let peer = async {
            let stream = TcpStream::connect(address).await.unwrap();
            let mut peer = SecureChannel::new(
                PacketConnection::new(stream),
                key,
                destination,
                "test".into(),
            );
            send_source_hellos(
                &mut peer,
                advertised_source,
                destination,
                version,
                source_hello,
            )
            .await;
            assert!(matches!(
                peer.receive_v2().await,
                Err(ClientError::Connection(_))
            ));
        };
        let client = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut channel =
                SecureChannel::new(PacketConnection::new(stream), key, source, "test".into());
            let result = match negotiate_android_export_peer(
                &mut channel,
                SwiftUuid(destination),
                Some(PeerPlatform::Android),
            )
            .await
            {
                Ok(_) => admit_android_export_request(&mut channel, source, &fixture.request).await,
                Err(error) => Err(error),
            };
            let error = result.unwrap_err();
            assert_eq!(
                std::mem::discriminant(&error),
                std::mem::discriminant(&failure)
            );
            assert_eq!(error.to_string(), failure.to_string());
        };
        timeout(Duration::from_secs(5), async { tokio::join!(peer, client) })
            .await
            .unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_full_transfer_connection_uses_native_secure_channel() {
    let (node, _temporary, layout, jobs) = test_context();
    let paired = PairedAndroidPeer::pair(&layout).await;
    let (fixture, expected) = synthetic_raw(paired.binding());
    drive_connection(&node, &layout, &jobs, &fixture, Journey::Confirm, &paired).await;
    let receiver = V2ArtifactReceiver::new(layout, jobs);
    assert!(fs::read(receiver.receipt(fixture.request.job_id).unwrap().path).unwrap() == expected);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_generated_transfer_reconnect_does_not_append_twice() {
    let (node, temporary, layout, jobs) = test_context();
    let target = temporary.path().join("synthetic-destination");
    fs::create_dir(&target).unwrap();
    let note = target.join("daily.md");
    fs::write(&note, b"old").unwrap();
    let paired = PairedAndroidPeer::pair(&layout).await;
    let fixture = synthetic_generated(&target, paired.binding());
    let job_id = fixture.request.job_id;
    let first_ack = drive_connection(
        &node,
        &layout,
        &jobs,
        &fixture,
        Journey::Disconnect,
        &paired,
    )
    .await;
    assert_eq!(fs::read(&note).unwrap(), b"old\nfresh");
    let read_receipt = || {
        let receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        let receipt = receiver.receipt(job_id).unwrap();
        (receipt.sha256, fs::read(receipt.path).unwrap())
    };
    let initial_receipt = read_receipt();
    assert!(matches!(
        record_android_rejection(
            &jobs,
            job_id,
            &v2::ExportFailure {
                job_id: Some(job_id),
                code: v2::ErrorCode::InternalFailure,
                phase: v2::ExportPhase::Transferring,
                retryable: false,
                public_message: "Synthetic late rejection.".into(),
                details: Default::default(),
            }
        ),
        Err(ClientError::UnexpectedMessage)
    ));
    assert_eq!(
        jobs.load(job_id).unwrap().state,
        JobState::AwaitingPeerAcknowledgement
    );
    let replay =
        drive_connection(&node, &layout, &jobs, &fixture, Journey::Reconnect, &paired).await;
    assert!(
        first_ack == replay,
        "native final acknowledgement changed on reconnect"
    );
    assert_eq!(fs::read(note).unwrap(), b"old\nfresh");
    assert!(
        read_receipt() == initial_receipt,
        "durable generated receipt changed"
    );
    assert!(
        !layout
            .v2_artifact_spools_dir()
            .join(job_id.to_string())
            .exists()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_connection_progress_and_cancel_use_native_job_authority() {
    let (node, _temporary, layout, jobs) = test_context();
    let paired = PairedAndroidPeer::pair(&layout).await;
    let (fixture, _) = synthetic_raw(paired.binding());
    let job_id = fixture.request.job_id;
    assert!(
        drive_connection(&node, &layout, &jobs, &fixture, Journey::Cancel, &paired)
            .await
            .is_none()
    );
    let record = jobs.load(job_id).unwrap();
    assert_eq!(record.state, JobState::Cancelled);
    assert!(record.response_artifact.is_none());
    assert!(!jobs.cancellation_requested(job_id));
    assert!(
        !layout
            .v2_artifact_spools_dir()
            .join(job_id.to_string())
            .exists()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_connection_rejection_is_recorded_without_peer_text() {
    let (node, _temporary, layout, jobs) = test_context();
    let paired = PairedAndroidPeer::pair(&layout).await;
    let (fixture, _) = synthetic_raw(paired.binding());
    let job_id = fixture.request.job_id;
    assert!(
        drive_connection(&node, &layout, &jobs, &fixture, Journey::Reject, &paired)
            .await
            .is_none()
    );
    let record = jobs.load(job_id).unwrap();
    assert_eq!(record.state, JobState::Failed);
    assert!(record.response_artifact.is_none());
    let failure = record.failure.unwrap();
    assert_eq!(failure.code, v2::ErrorCode::UnsupportedProvider);
    assert_eq!(
        failure.public_message,
        "Android rejected the direct export."
    );
    assert!(failure.details.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_public_export_gates_launch_and_pauses_at_native_deadline() {
    for journey in [Journey::RefuseCapabilities, Journey::Stall] {
        let (node, _temporary, layout, jobs) = test_context();
        let paired = PairedAndroidPeer::pair(&layout).await;
        let (fixture, _) = synthetic_raw(paired.binding());
        assert!(
            drive_connection(&node, &layout, &jobs, &fixture, journey, &paired)
                .await
                .is_none()
        );
        let record = jobs.load(fixture.request.job_id).unwrap();
        assert!(record.response_artifact.is_none());
        assert!(
            !layout
                .v2_artifact_spools_dir()
                .join(fixture.request.job_id.to_string())
                .exists()
        );
    }
}
