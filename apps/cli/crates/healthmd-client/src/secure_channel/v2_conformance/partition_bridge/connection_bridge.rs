use super::*;
use crate::{
    ClientError,
    file_receiver::GeneratedDestination,
    packet::PacketConnection,
    secure_channel::{SecureChannel, V2SecurePayload},
};
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;

struct ConnectionFixture {
    request: v2::ExportRequest,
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
}

async fn drive_connection(
    node: &Path,
    layout: &StorageLayout,
    jobs: &V2JobStore,
    fixture: &ConnectionFixture,
    journey: Journey,
) -> Vec<u8> {
    let job_id = fixture.request.job_id;
    let source = fixture.accepted.peer_binding.source_installation_id;
    let destination = fixture.accepted.peer_binding.destination_installation_id;
    let key = if journey == Journey::Reconnect {
        [8; 32]
    } else {
        [7; 32]
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let peer = tokio::spawn({
        let session = fixture.session.clone();
        let manifest = fixture.manifest.clone();
        let open = v2::TransferOpen {
            session: session.clone(),
            partition: fixture.partition.clone(),
        };
        let frame = fixture.frame.clone();
        let complete = fixture.complete.clone();
        let finalize = fixture.finalize.clone();
        async move {
            let stream = TcpStream::connect(address).await.unwrap();
            let mut peer = SecureChannel::new(
                PacketConnection::new(stream),
                key,
                destination,
                "test".into(),
            );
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
            assert!(
                matches!(peer.receive_v2().await.unwrap().message, v2::Message::TransferFinalAcknowledgement(value) if value.accepted)
            );
            if journey != Journey::Disconnect {
                peer.send_v2(&v2::Envelope::new(v2::Message::CompletionConfirmed(
                    v2::JobPayload { job_id },
                )))
                .await
                .unwrap();
            }
        }
    });
    let (stream, _) = listener.accept().await.unwrap();
    let mut channel = SecureChannel::new(PacketConnection::new(stream), key, source, "test".into());
    let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
    let mut child = spawn_candidate(node, "connection-bridge");
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    send(&mut input, json!({}));
    let encode = |message| encode_v2_plaintext(&v2::Envelope::new(message)).unwrap();
    let mut expected_ack = None;
    let mut inbound = None;
    let mut acknowledgements = 0;
    let mut final_acknowledgement = None;
    loop {
        let call: Value = receive(&mut output);
        if let Some(outcome) = call["outcome"].as_str() {
            assert_eq!(
                outcome,
                if journey == Journey::Disconnect {
                    "disconnected"
                } else {
                    "confirmed"
                }
            );
            assert!(inbound.is_none() && expected_ack.is_none());
            break;
        }
        let request: PortCall = serde_json::from_value(call).unwrap();
        let bytes = STANDARD.decode(request.bytes).unwrap();
        let reply = if request.method == "receive" {
            assert!(bytes.is_empty() && inbound.is_none() && expected_ack.is_none());
            match timeout(Duration::from_secs(5), channel.receive_v2_payload())
                .await
                .unwrap()
            {
                Ok(frame) => {
                    let (kind, plaintext) = match &frame {
                        V2SecurePayload::Message(envelope) => {
                            ("control", encode_v2_plaintext(envelope).unwrap())
                        }
                        V2SecurePayload::BinaryTransferFrame(bytes) => ("chunk", bytes.clone()),
                    };
                    inbound = Some(frame);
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
            let expected: Vec<u8> = expected_ack.take().unwrap();
            assert!(
                bytes == expected,
                "candidate sent a changed acknowledgement"
            );
            channel
                .send_v2(&decode_v2_plaintext(&bytes).unwrap())
                .await
                .unwrap();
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
                        ("admitSession", v2::Message::TransferSession(session)) => {
                            receiver
                                .prepare(fixture.request.clone(), fixture.accepted.clone(), session)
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
                            receiver
                                .acknowledge_completion(confirmation.job_id)
                                .unwrap();
                            json!({"ok":true})
                        }
                        _ => panic!("unexpected native port"),
                    }
                }
            }
        };
        send(&mut input, reply);
    }
    drop(input);
    assert_eq!(output.read(&mut [0]).unwrap(), 0);
    let finished = child.wait_with_output().unwrap();
    assert!(finished.status.success() && finished.stderr.is_empty());
    timeout(Duration::from_secs(5), peer)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        acknowledgements,
        if journey == Journey::Reconnect { 2 } else { 4 }
    );
    assert_eq!(
        jobs.load(job_id).unwrap().state,
        if journey == Journey::Disconnect {
            JobState::AwaitingPeerAcknowledgement
        } else {
            JobState::Completed
        }
    );
    final_acknowledgement.unwrap()
}

fn synthetic_raw() -> (ConnectionFixture, Vec<u8>) {
    let raw = raw_snapshot_fixture(
        Utc::now().with_nanosecond(0).unwrap(),
        Uuid::from_u128(1),
        Uuid::from_u128(2),
        Uuid::from_u128(3),
    );
    (
        ConnectionFixture {
            request: raw.request,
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

fn synthetic_generated(target: &Path) -> ConnectionFixture {
    let (mut fixture, _) = synthetic_raw();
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_full_transfer_connection_uses_native_secure_channel() {
    let (node, _temporary, layout, jobs) = test_context();
    let (fixture, expected) = synthetic_raw();
    jobs.save(&V2JobRecord::new(fixture.request.clone(), None))
        .unwrap();
    drive_connection(&node, &layout, &jobs, &fixture, Journey::Confirm).await;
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
    let fixture = synthetic_generated(&target);
    let job_id = fixture.request.job_id;
    jobs.save(&V2JobRecord::new(
        fixture.request.clone(),
        Some(target.to_string_lossy().into()),
    ))
    .unwrap();
    let first_ack = drive_connection(&node, &layout, &jobs, &fixture, Journey::Disconnect).await;
    assert_eq!(fs::read(&note).unwrap(), b"old\nfresh");
    let read_receipt = || {
        let receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        let receipt = receiver.receipt(job_id).unwrap();
        (receipt.sha256, fs::read(receipt.path).unwrap())
    };
    let initial_receipt = read_receipt();
    let replay = drive_connection(&node, &layout, &jobs, &fixture, Journey::Reconnect).await;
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
