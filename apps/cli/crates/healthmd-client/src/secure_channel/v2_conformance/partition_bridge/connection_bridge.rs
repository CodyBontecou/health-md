use super::*;
use crate::{
    packet::PacketConnection,
    secure_channel::{SecureChannel, V2SecurePayload},
};
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built TypeScript package, pinned Node and a synthetic localhost peer"]
async fn synthetic_v2_full_transfer_connection_uses_native_secure_channel() {
    let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    assert!(node.is_absolute());
    let temporary = tempfile::TempDir::new().unwrap();
    let layout = StorageLayout {
        root: temporary.path().join("data"),
    };
    let jobs = V2JobStore::new(layout.clone()).unwrap();
    let job_id = Uuid::from_u128(3);
    let source = Uuid::from_u128(1);
    let destination = Uuid::from_u128(2);
    let fixture = raw_snapshot_fixture(
        Utc::now().with_nanosecond(0).unwrap(),
        source,
        destination,
        job_id,
    );
    jobs.save(&V2JobRecord::new(fixture.request.clone(), None))
        .unwrap();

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
                [7; 32],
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
            let disposition = peer.receive_v2().await.unwrap().message;
            assert!(
                matches!(disposition, v2::Message::TransferDisposition(value) if value.disposition == v2::TransferDispositionKind::Needed)
            );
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
            peer.send_v2(&v2::Envelope::new(v2::Message::TransferFinalize(finalize)))
                .await
                .unwrap();
            assert!(
                matches!(peer.receive_v2().await.unwrap().message, v2::Message::TransferFinalAcknowledgement(value) if value.accepted)
            );
            peer.send_v2(&v2::Envelope::new(v2::Message::CompletionConfirmed(
                v2::JobPayload { job_id },
            )))
            .await
            .unwrap();
        }
    });
    let (stream, _) = listener.accept().await.unwrap();
    let mut channel = SecureChannel::new(
        PacketConnection::new(stream),
        [7; 32],
        source,
        "test".into(),
    );
    let mut receiver = V2ArtifactReceiver::new(layout, jobs.clone());
    let mut child = spawn_candidate(&node, "connection-bridge");
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    send(&mut input, json!({}));
    let encode = |message| encode_v2_plaintext(&v2::Envelope::new(message)).unwrap();
    let mut expected_ack = None;
    let mut inbound = None;
    let mut acknowledgements = 0;
    loop {
        let call: Value = receive(&mut output);
        if let Some(outcome) = call["outcome"].as_str() {
            assert_eq!(outcome, "confirmed");
            assert!(inbound.is_none() && expected_ack.is_none());
            break;
        }
        let request: PortCall = serde_json::from_value(call).unwrap();
        let bytes = STANDARD.decode(request.bytes).unwrap();
        let reply = if request.method == "receive" {
            assert!(bytes.is_empty() && inbound.is_none() && expected_ack.is_none());
            let frame = timeout(Duration::from_secs(5), channel.receive_v2_payload())
                .await
                .unwrap()
                .unwrap();
            let (kind, plaintext) = match &frame {
                V2SecurePayload::Message(envelope) => {
                    ("control", encode_v2_plaintext(envelope).unwrap())
                }
                V2SecurePayload::BinaryTransferFrame(bytes) => ("chunk", bytes.clone()),
            };
            inbound = Some(frame);
            json!({"ok":true,"kind":kind,"bytes":STANDARD.encode(plaintext)})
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
                            assert_eq!(
                                disposition.disposition,
                                v2::TransferDispositionKind::Needed
                            );
                            expected_ack =
                                Some(encode(v2::Message::TransferDisposition(disposition)));
                            json!({"ok":true,"disposition":"needed"})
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
    assert_eq!(acknowledgements, 4);
    assert_eq!(jobs.load(job_id).unwrap().state, JobState::Completed);
    assert!(fs::read(receiver.receipt(job_id).unwrap().path).unwrap() == fixture.snapshot);
}
