use super::*;
use crate::{
    ClientError,
    direct::{
        PrivateAndroidRunner, PrivateAndroidRunnerPins, TestRunnerEvents,
        admit_android_export_request, fake_peer_tests::PairedAndroidPeer, measure_test_pins,
        negotiate_android_export_peer, record_android_rejection,
    },
    file_receiver::GeneratedDestination,
    packet::PacketConnection,
    secure_channel::{SecureChannel, SecurePayload},
    v2_receiver::SYNTHETIC_GENERATED_FILE_CUT,
};
use healthmd_protocol::{
    ANDROID_APPLICATION_PROTOCOL_VERSION, MAXIMUM_PACKET_BYTES, TRANSFER_FRAME_BYTES,
    encoding::SwiftUuid,
    wire::{DirectMessage, PeerCapabilities, PeerPlatform, TransferCapabilities, Unlabeled},
};
use std::{
    sync::{
        Arc, OnceLock,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::Notify,
    time::timeout,
};

#[cfg(unix)]
use crate::{
    file_receiver::{SYNTHETIC_ANDROID_STAGE, SYNTHETIC_SCOPED_NOTE_PLAN, SyntheticAndroidStage},
    v2_receiver::{GeneratedFileCommitAction, SYNTHETIC_GENERATED_FILE_ACTION},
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
    CutAfterInstall,
    RefuseScopedCapture,
    Reconnect,
    ReconnectWithIncumbent,
    ReconnectWithoutConfirmation,
    RetainedPathAlias,
    Cancel,
    CancelSplit,
    Reject,
    Stall,
    RefuseCapabilities,
}

impl Journey {
    fn cancels(self) -> bool {
        matches!(self, Self::Cancel | Self::CancelSplit)
    }

    fn replays_partition(self) -> bool {
        matches!(
            self,
            Self::Reconnect | Self::ReconnectWithIncumbent | Self::ReconnectWithoutConfirmation
        )
    }

    fn loses_confirmation(self) -> bool {
        matches!(self, Self::Disconnect | Self::ReconnectWithoutConfirmation)
    }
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
    scoped_notes: bool,
) {
    let hello = PeerCapabilities {
        export_history_observation_versions: None,
        scoped_daily_note_versions: scoped_notes.then(|| vec![1]),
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
    assert_eq!(
        reply.scoped_daily_note_versions,
        scoped_notes.then(|| vec![1])
    );
    if let Some(source_hello) = source_hello {
        peer.send_v2(&v2::Envelope::new(v2::Message::SourceHello(source_hello)))
            .await
            .unwrap();
    }
}

fn runner_installation(node: &Path) -> PrivateAndroidRunner {
    #[cfg(unix)]
    if let Some(root) = std::env::var_os("HEALTHMD_SCOPED_STAGE_TEST_BUNDLE") {
        let pin = std::env::var("HEALTHMD_SCOPED_STAGE_TEST_BUNDLE_PIN").unwrap();
        return PrivateAndroidRunner::from_installed_bundle(root.as_ref(), &pin).unwrap();
    }
    let package = std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").map_or_else(
        || Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/healthmd-typescript"),
        PathBuf::from,
    );
    static PINS: OnceLock<PrivateAndroidRunnerPins> = OnceLock::new();
    let pins =
        PINS.get_or_init(|| measure_test_pins(&node.canonicalize().unwrap(), &package).unwrap());
    PrivateAndroidRunner::from_installation(node, &package, pins.clone()).unwrap()
}

fn recovery_installation(node: &Path) -> PrivateAndroidRunner {
    #[cfg(unix)]
    if let Some(bundle) = std::env::var_os("HEALTHMD_RECOVERY_TEST_BUNDLE") {
        let pin = std::env::var("HEALTHMD_RECOVERY_TEST_BUNDLE_PIN").unwrap();
        return PrivateAndroidRunner::from_installed_bundle(bundle.as_ref(), &pin).unwrap();
    }
    runner_installation(node)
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
    let idle_after_chunk = Arc::new(Notify::new());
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
        let idle_after_chunk = Arc::clone(&idle_after_chunk);
        let jobs = jobs.clone();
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
                manifest.scoped_note_policy.is_some(),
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
            if journey.cancels() {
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
            if journey == Journey::RetainedPathAlias {
                let mut alias = manifest;
                alias.artifact_id = Uuid::new_v4();
                alias.relative_path = Some("DAILY.MD".into());
                for message in [
                    v2::Message::TransferSession(session),
                    v2::Message::ArtifactManifest(alias),
                ] {
                    peer.send_v2(&v2::Envelope::new(message)).await.unwrap();
                }
                assert!(matches!(
                    peer.receive_v2().await,
                    Err(ClientError::Connection(_))
                ));
                return None;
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
            if journey.replays_partition() {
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
                if journey.cancels() {
                    let fragment = if journey == Journey::CancelSplit {
                        Some(
                            peer.start_split_v2_packet(&v2::Envelope::new(v2::Message::Ping(
                                v2::Empty {},
                            )))
                            .await,
                        )
                    } else {
                        None
                    };
                    idle_after_chunk.notified().await;
                    jobs.request_cancellation(job_id).unwrap();
                    assert!(
                        matches!(peer.receive_v2().await.unwrap().message, v2::Message::Cancel(value) if value.job_id == job_id)
                    );
                    if let Some(rest) = fragment {
                        peer.finish_split_v2_packet(&rest).await;
                        assert!(matches!(
                            peer.receive_v2().await.unwrap().message,
                            v2::Message::Pong(_)
                        ));
                    }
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
            if matches!(
                journey,
                Journey::CutAfterInstall | Journey::RefuseScopedCapture
            ) {
                assert!(matches!(
                    peer.receive_v2().await,
                    Err(ClientError::Connection(_))
                ));
                return None;
            }
            let final_ack = peer.receive_v2().await.unwrap();
            assert!(matches!(
                &final_ack.message,
                v2::Message::TransferFinalAcknowledgement(value) if value.accepted
            ));
            if !journey.loses_confirmation() {
                peer.send_v2(&v2::Envelope::new(v2::Message::CompletionConfirmed(
                    v2::JobPayload { job_id },
                )))
                .await
                .unwrap();
            }
            Some(encode_v2_plaintext(&final_ack).unwrap())
        }
    });
    let launches = Arc::new(AtomicUsize::new(0));
    let candidate = (journey != Journey::ReconnectWithIncumbent).then(|| {
        let mut runner = runner_installation(node);
        runner.events = Some(TestRunnerEvents {
            launches: Arc::clone(&launches),
            idle_after_chunk,
            require_partial: journey == Journey::CancelSplit,
        });
        runner
    });
    // Includes a fresh digest of the large standalone Node 24 executable.
    let export_timeout = Duration::from_secs(22);
    let recovery = (journey != Journey::ReconnectWithIncumbent
        && (journey.replays_partition() || journey == Journey::RetainedPathAlias))
        .then(|| recovery_installation(node));
    let export = paired.export(
        layout,
        listener,
        fixture.request.clone(),
        fixture.destination_root.clone(),
        recovery.as_ref(),
        export_timeout,
        candidate,
    );
    let result = if journey == Journey::CutAfterInstall {
        SYNTHETIC_GENERATED_FILE_CUT.scope(job_id, export).await
    } else {
        export.await
    };
    assert_eq!(
        launches.load(Ordering::Relaxed),
        usize::from(!matches!(
            journey,
            Journey::RefuseCapabilities | Journey::ReconnectWithIncumbent
        ))
    );
    match journey {
        Journey::Disconnect
        | Journey::CutAfterInstall
        | Journey::ReconnectWithoutConfirmation
        | Journey::Stall
        | Journey::RetainedPathAlias => {
            assert!(matches!(result, Err(ClientError::ExportPaused(job)) if job == job_id))
        }
        Journey::RefuseCapabilities => assert!(matches!(
            result, Err(ClientError::InvalidTransfer(message))
                if message == "the Android app does not advertise the requested export product"
        )),
        Journey::RefuseScopedCapture => assert!(matches!(
            result, Err(ClientError::InvalidTransfer(message))
                if message == "scoped daily note does not match its accepted policy"
        )),
        Journey::Cancel | Journey::CancelSplit => {
            assert!(matches!(result, Err(ClientError::Cancelled)))
        }
        Journey::Reject => assert!(
            matches!(result, Err(ClientError::ExportRejected(value)) if value.code == v2::ErrorCode::UnsupportedProvider)
        ),
        Journey::Confirm | Journey::Reconnect | Journey::ReconnectWithIncumbent => {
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
            Journey::Disconnect
            | Journey::ReconnectWithoutConfirmation
            | Journey::RetainedPathAlias => JobState::AwaitingPeerAcknowledgement,
            Journey::Cancel | Journey::CancelSplit => JobState::Cancelled,
            Journey::Reject => JobState::Failed,
            Journey::CutAfterInstall
            | Journey::RefuseScopedCapture
            | Journey::Stall
            | Journey::RefuseCapabilities => JobState::Paused,
            _ => JobState::Completed,
        }
    );
    final_acknowledgement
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

fn synthetic_generated(
    target: &Path,
    binding: (Uuid, Uuid),
    mode: v2::FileWriteMode,
    bytes: &[u8],
) -> ConnectionFixture {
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
    let digest = sha256_hex(bytes);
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
    fixture.manifest.write_mode = Some(mode);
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
        chunk_bytes: bytes.to_vec(),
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

#[cfg(unix)]
async fn observe_generated_stage<T>(
    layout: &StorageLayout,
    fixture: &ConnectionFixture,
    journey: impl Future<Output = T>,
) -> (T, Option<SyntheticAndroidStage>) {
    let stage_path = layout
        .v2_artifact_spools_dir()
        .join(fixture.request.job_id.to_string())
        .join(format!("commit-{}.stage", fixture.manifest.artifact_id));
    SYNTHETIC_ANDROID_STAGE
        .scope((stage_path, std::cell::RefCell::new(None)), async {
            let result = journey.await;
            let stage = SYNTHETIC_ANDROID_STAGE.with(|(_, stage)| stage.take());
            (result, stage)
        })
        .await
}

#[cfg(unix)]
async fn compare_generated_stage(
    node: &Path,
    fixture: &ConnectionFixture,
    stage: SyntheticAndroidStage,
    installed: &[u8],
) {
    assert_eq!(sha256_hex(&stage.source), fixture.manifest.sha256);
    assert_eq!(stage.bytes, i64::try_from(installed.len()).unwrap());
    assert_eq!(stage.sha256, sha256_hex(installed));
    let preview = runner_installation(node)
        .replay_synthetic_generated_file_stage(
            fixture.manifest.write_mode.unwrap(),
            stage.existing.as_deref(),
            &stage.source,
            tokio::time::Instant::now() + Duration::from_secs(15),
        )
        .await
        .unwrap();
    assert_eq!(
        preview,
        serde_json::json!({"stageBytes": stage.bytes, "stageSha256": stage.sha256})
    );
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
                false,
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
    let fixture = synthetic_generated(
        &target,
        paired.binding(),
        v2::FileWriteMode::Append,
        b"fresh",
    );
    let job_id = fixture.request.job_id;
    let first = drive_connection(
        &node,
        &layout,
        &jobs,
        &fixture,
        Journey::Disconnect,
        &paired,
    );
    #[cfg(unix)]
    let (first_ack, stage) = observe_generated_stage(&layout, &fixture, first).await;
    #[cfg(not(unix))]
    let first_ack = first.await;
    assert_eq!(fs::read(&note).unwrap(), b"old\nfresh");
    #[cfg(unix)]
    {
        let stage = stage.expect("encrypted transfer built a native append stage");
        assert_eq!(stage.existing.as_deref(), Some(&b"old"[..]));
        compare_generated_stage(&node, &fixture, stage, &fs::read(&note).unwrap()).await;
    }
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
    let journal_path = layout
        .v2_artifact_spools_dir()
        .join(job_id.to_string())
        .join("receiver-journal.json");
    let retained = fs::read(&journal_path).unwrap();
    assert!(
        drive_connection(
            &node,
            &layout,
            &jobs,
            &fixture,
            Journey::RetainedPathAlias,
            &paired
        )
        .await
        .is_none()
    );
    assert_eq!(fs::read(&journal_path).unwrap(), retained);
    assert_eq!(fs::read(&note).unwrap(), b"old\nfresh");
    assert_eq!(read_receipt(), initial_receipt);
    let reconnect = drive_connection(&node, &layout, &jobs, &fixture, Journey::Reconnect, &paired);
    #[cfg(unix)]
    let replay = {
        let (replay, stage) = observe_generated_stage(&layout, &fixture, reconnect).await;
        assert!(stage.is_none(), "cold reconnect rebuilt the retained stage");
        replay
    };
    #[cfg(not(unix))]
    let replay = reconnect.await;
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
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let recovery = recovery_installation(&node);
    let cached = paired
        .export(
            &layout,
            listener,
            fixture.request.clone(),
            fixture.destination_root.clone(),
            Some(&recovery),
            Duration::ZERO,
            Some(runner_installation(&node)),
        )
        .await
        .unwrap();
    assert_eq!(cached.receipt.sha256, initial_receipt.0);
    assert_eq!(fs::read(cached.receipt.path).unwrap(), initial_receipt.1);
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_generated_overwrite_stage_matches_installed_bytes() {
    let (node, temporary, layout, jobs) = test_context();
    let target = temporary.path().join("synthetic-destination");
    fs::create_dir(&target).unwrap();
    let note = target.join("daily.md");
    fs::write(&note, b"previous longer contents\r\n").unwrap();
    let paired = PairedAndroidPeer::pair(&layout).await;
    let fixture = synthetic_generated(
        &target,
        paired.binding(),
        v2::FileWriteMode::Overwrite,
        b"fresh",
    );
    let (ack, stage) = observe_generated_stage(
        &layout,
        &fixture,
        drive_connection(&node, &layout, &jobs, &fixture, Journey::Confirm, &paired),
    )
    .await;
    assert!(ack.is_some());
    let installed = fs::read(note).unwrap();
    assert_eq!(installed, b"fresh");
    let stage = stage.expect("encrypted transfer built a native overwrite stage");
    assert!(stage.existing.is_none());
    compare_generated_stage(&node, &fixture, stage, &installed).await;
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_generated_markdown_stages_survive_install_cut_and_reconnect() {
    use serde_json::{Value, json};
    use std::os::unix::fs::MetadataExt as _;

    let previous =
        b"---\nowner: mine\n---\n# Personal\nMy preamble.\n## Sleep\nold\n## Journal\nkeep\n";
    let incoming = b"---\nsteps: 2\n---\n# Generated\nFresh preamble.\n## Sleep\nnew current section.\n## Activity\nnew recorded section.\n";
    for (mode, preamble) in [
        (
            v2::FileWriteMode::MergeMarkdown,
            "# Generated\nFresh preamble.\n",
        ),
        (
            v2::FileWriteMode::MergeMarkdownPreservingPreamble,
            "# Personal\nMy preamble.\n",
        ),
    ] {
        let (node, temporary, layout, jobs) = test_context();
        let target = temporary.path().join("synthetic-destination");
        fs::create_dir(&target).unwrap();
        let note = target.join("daily.md");
        fs::write(&note, previous).unwrap();
        let paired = PairedAndroidPeer::pair(&layout).await;
        let fixture = synthetic_generated(&target, paired.binding(), mode, incoming);
        let job = fixture.request.job_id;
        let spool = layout.v2_artifact_spools_dir().join(job.to_string());
        let receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        let (ack, stage) = observe_generated_stage(
            &layout,
            &fixture,
            drive_connection(
                &node,
                &layout,
                &jobs,
                &fixture,
                Journey::CutAfterInstall,
                &paired,
            ),
        )
        .await;
        assert!(ack.is_none());
        let paused = jobs.load(job).unwrap();
        assert_eq!(paused.committed_partitions, 1);
        assert_eq!(paused.committed_bytes, fixture.manifest.byte_count);
        assert!(paused.response_artifact.is_none() && receiver.receipt(job).is_err());
        let installed = fs::read(&note).unwrap();
        let expected = format!(
            "---\nowner: mine\nsteps: 2\n---\n{preamble}## Sleep\nnew current section.\n## Journal\nkeep\n\n## Activity\nnew recorded section.\n\n"
        );
        assert_eq!(installed, expected.as_bytes());
        let metadata = fs::metadata(&note).unwrap();
        let assert_install_unchanged = || {
            assert_eq!(fs::read(&note).unwrap(), installed);
            let retained = fs::metadata(&note).unwrap();
            assert_eq!(
                (retained.dev(), retained.ino()),
                (metadata.dev(), metadata.ino())
            );
        };
        let retained_stage = spool.join(format!("commit-{}.stage", fixture.manifest.artifact_id));
        assert_eq!(fs::read(&retained_stage).unwrap(), installed);
        let journal_path = spool.join("receiver-journal.json");
        let journal_bytes = fs::read(&journal_path).unwrap();
        let journal: Value = serde_json::from_slice(&journal_bytes).unwrap();
        let plan = &journal["commit_plans"][fixture.manifest.artifact_id.to_string()];
        assert_eq!(plan["committed"], false);
        assert_eq!(plan["before_sha256"], sha256_hex(previous));
        assert_eq!(plan["after_sha256"], sha256_hex(&installed));
        let stage = stage.expect("encrypted Markdown transfer prepared a stage before install");
        assert_eq!(stage.existing.as_deref(), Some(previous.as_slice()));
        compare_generated_stage(&node, &fixture, stage, &installed).await;
        let projected: Value = runner_installation(&node)
            .replay_synthetic_generated_file_projection(
                json!({"version": 1, "generatedFileCommit": {
                    "beforeSha256": plan["before_sha256"],
                    "afterSha256": plan["after_sha256"],
                    "currentSha256": sha256_hex(&installed),
                }}),
                tokio::time::Instant::now() + Duration::from_secs(15),
            )
            .await
            .unwrap();
        assert_eq!(projected, json!({"action": "already_installed"}));
        assert_eq!(fs::read(&journal_path).unwrap(), journal_bytes);
        assert_install_unchanged();

        let resume = drive_connection(
            &node,
            &layout,
            &jobs,
            &fixture,
            Journey::ReconnectWithoutConfirmation,
            &paired,
        );
        let ((ack, observed_stage), action) = SYNTHETIC_GENERATED_FILE_ACTION
            .scope((job, std::cell::Cell::new(None)), async {
                let result = observe_generated_stage(&layout, &fixture, resume).await;
                let action = SYNTHETIC_GENERATED_FILE_ACTION.with(|(_, action)| action.get());
                (result, action)
            })
            .await;
        let ack = ack.expect("first reconnect emitted a final acknowledgement");
        assert!(
            observed_stage.is_none(),
            "install recovery rebuilt the retained stage"
        );
        assert_eq!(action, Some(GeneratedFileCommitAction::AlreadyInstalled));
        assert_eq!(fs::read(&retained_stage).unwrap(), installed);
        assert_install_unchanged();
        let receipt = receiver.receipt(job).unwrap();
        let receipt_bytes = fs::read(&receipt.path).unwrap();
        let receipt_body: Value = serde_json::from_slice(&receipt_bytes).unwrap();
        assert_eq!(receipt_body["relative_paths"], json!(["daily.md"]));
        assert_eq!(receipt_body["files_written"], 1);

        let (replayed_ack, observed_stage) = observe_generated_stage(
            &layout,
            &fixture,
            drive_connection(&node, &layout, &jobs, &fixture, Journey::Reconnect, &paired),
        )
        .await;
        assert_eq!(replayed_ack, Some(ack));
        assert!(
            observed_stage.is_none(),
            "confirmation recovery rebuilt the retained stage"
        );
        assert_eq!(receiver.receipt(job).unwrap(), receipt);
        assert_eq!(fs::read(&receipt.path).unwrap(), receipt_bytes);
        assert_install_unchanged();
        assert!(!spool.exists());
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_generated_scoped_note_observes_native_stage_and_cold_recovery() {
    use healthmd_core::semantic::SemanticProfile;

    for scenario in [
        ScopedNoteScenario::Update(false),
        ScopedNoteScenario::Update(true),
        ScopedNoteScenario::Missing(false),
    ] {
        qualify_encrypted_scoped_note(SemanticProfile::AndroidSleepV6, scenario).await;
    }
}

#[cfg(unix)]
#[derive(Clone, Copy)]
enum ScopedNoteScenario {
    Update(bool),
    Missing(bool),
    RefuseProfile,
    RefuseClock,
    RefuseInstalledPin,
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires an immutable installed preview bundle, trusted manifest pin and a synthetic localhost peer"]
async fn synthetic_v2_generated_scoped_note_falls_back_after_installed_pin_refusal() {
    qualify_encrypted_scoped_note(
        healthmd_core::semantic::SemanticProfile::AndroidSleepV6,
        ScopedNoteScenario::RefuseInstalledPin,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_generated_historical_scoped_notes_bind_profile_clock_and_recover() {
    use healthmd_core::semantic::SemanticProfile;

    for (profile, refusal) in [
        (
            SemanticProfile::AndroidFrozenV4,
            ScopedNoteScenario::RefuseProfile,
        ),
        (
            SemanticProfile::AndroidAnalyticalV5,
            ScopedNoteScenario::RefuseClock,
        ),
    ] {
        for scenario in [
            ScopedNoteScenario::Update(false),
            ScopedNoteScenario::Update(true),
            ScopedNoteScenario::Missing(true),
            refusal,
        ] {
            qualify_encrypted_scoped_note(profile, scenario).await;
        }
    }
}

#[cfg(unix)]
async fn qualify_encrypted_scoped_note(
    profile: healthmd_core::semantic::SemanticProfile,
    scenario: ScopedNoteScenario,
) {
    use healthmd_core::semantic::SemanticProfile;
    use healthmd_protocol::notes::ScopedDailyNotePolicy;
    use serde_json::{Value, json};
    use std::os::unix::fs::MetadataExt as _;

    const DAY: &str = "2026-07-23";
    let record_profile = match profile {
        SemanticProfile::AndroidFrozenV4 => "android-frozen-v4",
        SemanticProfile::AndroidAnalyticalV5 => "android-analytical-v5",
        SemanticProfile::AndroidSleepV6 => "android-sleep-v6",
        _ => panic!("unexpected Android scoped-note profile"),
    };
    let exists = !matches!(scenario, ScopedNoteScenario::Missing(_));
    let create_if_missing = matches!(scenario, ScopedNoteScenario::Missing(true));
    let inject_sections = !matches!(scenario, ScopedNoteScenario::Update(false));
    let rejects = matches!(
        scenario,
        ScopedNoteScenario::RefuseProfile | ScopedNoteScenario::RefuseClock
    );
    let capture_profile = if matches!(scenario, ScopedNoteScenario::RefuseProfile) {
        SemanticProfile::AndroidAnalyticalV5
    } else {
        profile
    };
    let capture_clock = if matches!(scenario, ScopedNoteScenario::RefuseClock) {
        "America/New_York"
    } else {
        "UTC"
    };
    let (node, temporary, layout, jobs) = test_context();
    let target = temporary.path().join("synthetic-destination");
    fs::create_dir(&target).unwrap();
    let note = target.join("daily.md");
    let mut journal_body = crate::test_support::personal_journal();
    if exists && !rejects && profile != SemanticProfile::AndroidSleepV6 {
        let morning = crate::test_support::scoped_note_patch(true);
        let frontmatter = morning.split("## Activity").next().unwrap();
        journal_body = healthmd_core::render::merge_scoped_daily_note_for_capture(
            SemanticProfile::AndroidSleepV6,
            &journal_body,
            frontmatter,
            DAY,
            "UTC",
            false,
        )
        .unwrap();
        assert!(journal_body.contains("healthmd_injection_kind: daily_capture_v1"));
    }
    if exists {
        fs::write(&note, &journal_body).unwrap();
    }
    let patch = if profile == SemanticProfile::AndroidSleepV6 {
        let patch = crate::test_support::scoped_note_patch(true);
        if inject_sections {
            patch
        } else {
            patch.split("## Activity").next().unwrap().into()
        }
    } else {
        let mut record = json!({"date": DAY, "type": "health-data", "activity": {"steps": 42}});
        if capture_profile == SemanticProfile::AndroidAnalyticalV5 {
            record["schemaVersion"] = 5.into();
            record["schemaProfile"] = "android-analytical-v5".into();
        }
        healthmd_core::render::prepare_scoped_android_night_note(
            capture_profile,
            &record.to_string(),
            capture_clock,
            "---\nsteps: 42\n---\n",
            "## Activity\nCurrent steps.\n",
            &["steps".into()],
            inject_sections,
        )
        .unwrap()
    };
    let paired = PairedAndroidPeer::pair(&layout).await;
    let mut fixture = synthetic_generated(
        &target,
        paired.binding(),
        v2::FileWriteMode::MergeMarkdownPreservingPreamble,
        patch.as_bytes(),
    );
    fixture.request.date_selection = v2::DateSelection::Exact {
        start_date: DAY.into(),
        end_date: DAY.into(),
    };
    let fingerprint = v2::request_fingerprint(&fixture.request).unwrap();
    fixture
        .accepted
        .request_fingerprint
        .clone_from(&fingerprint);
    fixture.session.request_fingerprint.clone_from(&fingerprint);
    fixture.finalize.request_fingerprint = fingerprint;
    fixture.accepted.resolved_range = v2::ResolvedRange {
        start_date: DAY.into(),
        end_date: DAY.into(),
        time_zone_id: "UTC".into(),
    };
    let policy = ScopedDailyNotePolicy {
        version: 1,
        record_profile: record_profile.into(),
        owner_date: DAY.into(),
        calendar_timezone: "UTC".into(),
        create_if_missing,
        inject_sections,
    };
    fixture.manifest.scoped_note_policy = Some(policy.clone());
    let job = fixture.request.job_id;
    let spool = layout.v2_artifact_spools_dir().join(job.to_string());
    let stage = spool.join(format!("commit-{}.stage", fixture.manifest.artifact_id));
    let receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
    let run = |journey| {
        let transfer = drive_connection(&node, &layout, &jobs, &fixture, journey, &paired);
        SYNTHETIC_SCOPED_NOTE_PLAN.scope(
            (stage.clone(), std::cell::RefCell::new(None)),
            async move {
                let ack = transfer.await;
                let plan = SYNTHETIC_SCOPED_NOTE_PLAN.with(|(_, plan)| plan.take());
                (ack, plan)
            },
        )
    };
    if rejects {
        let (ack, plan) = run(Journey::RefuseScopedCapture).await;
        let paused = jobs.load(job).unwrap();
        assert_eq!(paused.committed_partitions, 1);
        assert_eq!(paused.committed_bytes, fixture.manifest.byte_count);
        assert!(ack.is_none() && plan.is_none() && !stage.exists());
        assert!(paused.response_artifact.is_none() && receiver.receipt(job).is_err());
        assert_eq!(fs::read_to_string(&note).unwrap(), journal_body);
        return;
    }
    if !exists && !create_if_missing {
        let (ack, plan) = run(Journey::Confirm).await;
        assert!(ack.is_some() && plan.is_none());
        assert!(!note.exists() && !stage.exists());
        let receipt = receiver.receipt(job).unwrap();
        let body: Value = serde_json::from_slice(&fs::read(receipt.path).unwrap()).unwrap();
        assert_eq!(body["files_written"], 0);
        assert_eq!(body["skipped_relative_paths"], json!(["daily.md"]));
        return;
    }
    let (ack, plan) = run(Journey::CutAfterInstall).await;
    assert!(ack.is_none() && receiver.receipt(job).is_err());
    let input = plan.expect("native scoped-note stage admitted a comparison plan");
    let installed = fs::read(&note).unwrap();
    assert_eq!(fs::read(&stage).unwrap(), installed);
    let text = std::str::from_utf8(&installed).unwrap();
    assert_eq!(text.contains("Current steps."), inject_sections);
    assert_eq!(
        text.matches("Personal journal.\r\n").count(),
        if exists { 500 } else { 0 }
    );
    if profile != SemanticProfile::AndroidSleepV6 {
        assert!(text.contains("healthmd_injection_kind: daily_capture_v2"));
        assert!(text.contains("healthmd_daily_injection_v1: null"));
    }
    let staged = &fs::read(spool.join("receiver-journal.json")).unwrap();
    let retained: Value = serde_json::from_slice(staged).unwrap();
    assert_eq!(retained["scoped_daily_note_version"], 1);
    let manifest = &retained["manifests"][fixture.manifest.artifact_id.to_string()];
    assert_eq!(manifest["scoped_note_policy"], json!(policy));
    let commit = &retained["commit_plans"][fixture.manifest.artifact_id.to_string()];
    assert_eq!(commit["committed"], false);
    assert_eq!(
        commit["before_sha256"],
        json!(exists.then(|| sha256_hex(journal_body.as_bytes())))
    );
    assert_eq!(commit["after_sha256"], sha256_hex(&installed));
    let metadata = fs::metadata(&note).unwrap();
    let reconnect = if matches!(scenario, ScopedNoteScenario::RefuseInstalledPin) {
        let root = PathBuf::from(std::env::var_os("HEALTHMD_SCOPED_STAGE_TEST_BUNDLE").unwrap());
        let mut crossed_pin = std::env::var("HEALTHMD_SCOPED_STAGE_TEST_BUNDLE_PIN").unwrap();
        let replacement = if crossed_pin.starts_with('0') {
            "1"
        } else {
            "0"
        };
        crossed_pin.replace_range(..1, replacement);
        assert!(matches!(
            PrivateAndroidRunner::from_installed_bundle(&root, &crossed_pin),
            Err(ClientError::UnexpectedMessage)
        ));
        Journey::ReconnectWithIncumbent
    } else {
        let preview = runner_installation(&node)
            .replay_synthetic_scoped_note_plan(
                inject_sections,
                &input,
                tokio::time::Instant::now() + Duration::from_secs(15),
            )
            .await
            .unwrap();
        assert_eq!(
            preview,
            json!({
                "stageBytes": installed.len(), "stageSha256": sha256_hex(&installed),
            })
        );
        Journey::Reconnect
    };
    assert_eq!(
        fs::read(spool.join("receiver-journal.json")).unwrap(),
        *staged
    );
    let ((ack, rebuilt), action) = SYNTHETIC_GENERATED_FILE_ACTION
        .scope((job, std::cell::Cell::new(None)), async {
            let result = run(reconnect).await;
            let action = SYNTHETIC_GENERATED_FILE_ACTION.with(|(_, observed)| observed.get());
            (result, action)
        })
        .await;
    assert!(ack.is_some() && rebuilt.is_none());
    assert_eq!(action, Some(GeneratedFileCommitAction::AlreadyInstalled));
    assert_eq!(fs::read(&note).unwrap(), installed);
    assert_eq!(fs::metadata(&note).unwrap().ino(), metadata.ino());
    let receipt = receiver.receipt(job).unwrap();
    let body: Value = serde_json::from_slice(&fs::read(receipt.path).unwrap()).unwrap();
    assert_eq!(body["relative_paths"], json!(["daily.md"]));
    assert!(!spool.exists());
}

#[tokio::test]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_private_recovery_refuses_terminal_and_missing_jobs() {
    let (node, _temporary, layout, jobs) = test_context();
    let paired = PairedAndroidPeer::pair(&layout).await;
    let (fixture, _) = synthetic_raw(paired.binding());
    let recovery = recovery_installation(&node);
    let job_id = fixture.request.job_id;
    let mut record = V2JobRecord::new(fixture.request.clone(), None);
    for state in [
        None,
        Some(JobState::Failed),
        Some(JobState::Cancelled),
        Some(JobState::CancellationPending),
        Some(JobState::Paused),
    ] {
        if let Some(state) = state {
            record.state = state;
            jobs.save(&record).unwrap();
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let result = paired
            .export(
                &layout,
                listener,
                fixture.request.clone(),
                None,
                Some(&recovery),
                Duration::from_secs(1),
                Some(runner_installation(&node)),
            )
            .await;
        match state {
            None => {
                assert!(matches!(result, Err(ClientError::JobNotFound)));
                assert!(matches!(jobs.load(job_id), Err(ClientError::JobNotFound)));
            }
            Some(JobState::Paused) => {
                assert!(matches!(result, Err(ClientError::ExportPaused(id)) if id == job_id));
                assert_eq!(jobs.load(job_id).unwrap().state, JobState::Paused);
            }
            Some(state) => {
                assert!(matches!(result, Err(ClientError::JobNotResumable(id, _)) if id == job_id));
                assert_eq!(jobs.load(job_id).unwrap().state, state);
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_connection_progress_and_cancel_use_native_job_authority() {
    for journey in [Journey::Cancel, Journey::CancelSplit] {
        let (node, _temporary, layout, jobs) = test_context();
        let paired = PairedAndroidPeer::pair(&layout).await;
        let (fixture, _) = synthetic_raw(paired.binding());
        let job_id = fixture.request.job_id;
        assert!(
            drive_connection(&node, &layout, &jobs, &fixture, journey, &paired)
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_native_host_refuses_unapproved_child_output() {
    for output in [
        json!({"outcome": "confirmed"}),
        json!({"method": "send", "bytes": STANDARD.encode(b"unapproved")}),
        json!({"method": "receive", "bytes": "", "unexpected": true}),
    ] {
        let (node, temporary, layout, jobs) = test_context();
        let paired = PairedAndroidPeer::pair(&layout).await;
        let (source, owner) = paired.binding();
        let (fixture, _) = synthetic_raw((source, owner));
        let job_id = fixture.request.job_id;
        let package = temporary.path().join("fixture");
        let entry = package.join("dist/desktop/internal/private-direct-v2-runner.mjs");
        fs::create_dir_all(entry.parent().unwrap()).unwrap();
        let javascript = format!(
            "import {{ createHash }} from 'node:crypto'; import {{ createInterface }} from 'node:readline'; createHash('sha256').digest(); const reader = createInterface({{ input: process.stdin }}); const lines = reader[Symbol.asyncIterator](); await lines.next(); console.log(JSON.stringify({{ version: 1, loadedLibraries: process.report.getReport().sharedObjects }})); await lines.next(); process.stdout.write({}); reader.close();",
            serde_json::to_string(&format!("{output}\n")).unwrap()
        );
        fs::write(entry, javascript).unwrap();
        fs::write(package.join("package.json"), "{}").unwrap();
        let pins = measure_test_pins(&node.canonicalize().unwrap(), &package).unwrap();
        let mut runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
        let launches = Arc::new(AtomicUsize::new(0));
        runner.events = Some(TestRunnerEvents {
            launches: Arc::clone(&launches),
            idle_after_chunk: Arc::new(Notify::new()),
            require_partial: false,
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let peer = async {
            let mut peer = paired.connect(address).await;
            send_source_hellos(
                &mut peer,
                source,
                owner,
                ANDROID_APPLICATION_PROTOCOL_VERSION,
                Some(synthetic_source_hello(
                    source,
                    v2::ProductId::AndroidProviderNativeSnapshotV1,
                )),
                false,
            )
            .await;
            assert!(matches!(
                peer.receive_v2().await,
                Err(ClientError::Connection(_))
            ));
        };
        let export = paired.export(
            &layout,
            listener,
            fixture.request,
            None,
            None,
            Duration::from_secs(22),
            Some(runner),
        );
        let (result, ()) = tokio::join!(export, peer);
        assert_eq!(launches.load(Ordering::Relaxed), 1);
        assert!(matches!(result, Err(ClientError::ExportPaused(id)) if id == job_id));
        let job = jobs.load(job_id).unwrap();
        assert_eq!(job.state, JobState::Paused);
        assert!(job.response_artifact.is_none());
    }
}
