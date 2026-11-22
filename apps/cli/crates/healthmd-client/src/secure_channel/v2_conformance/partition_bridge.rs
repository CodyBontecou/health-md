use std::io::{BufRead, BufReader, Read, Write};

use super::*;
use crate::job::JobState;
use serde_json::{Value, json};

pub(crate) mod connection_bridge;

#[derive(Deserialize)]
struct PortCall {
    method: String,
    bytes: String,
}

#[derive(Deserialize)]
struct Transcript {
    outcome: String,
    replies: Vec<String>,
}

struct Frames {
    open: v2::TransferOpen,
    chunk: Vec<u8>,
    complete: v2::TransferPartitionComplete,
}

#[derive(Clone, Copy)]
enum Attempt<'a> {
    Corrupt(&'a Path),
    Commit,
    Replay,
}

fn send(stream: &mut impl Write, value: Value) {
    serde_json::to_writer(&mut *stream, &value).unwrap();
    stream.write_all(b"\n").unwrap();
    stream.flush().unwrap();
}

fn receive<T: serde::de::DeserializeOwned>(stream: &mut impl BufRead) -> T {
    receive_bounded(stream, 1024 * 1024)
}

fn receive_bounded<T: serde::de::DeserializeOwned>(stream: &mut impl BufRead, maximum: u64) -> T {
    let mut line = Vec::new();
    stream
        .take(maximum + 1)
        .read_until(b'\n', &mut line)
        .unwrap();
    assert_eq!(line.last(), Some(&b'\n'), "missing bounded bridge reply");
    serde_json::from_slice(&line).expect("valid bridge reply")
}

fn expect_call(stream: &mut impl BufRead, method: &str, bytes: &[u8]) {
    let call: PortCall = receive(stream);
    assert_eq!(call.method, method);
    assert!(
        STANDARD.decode(call.bytes).unwrap() == bytes,
        "port bytes changed"
    );
}

fn finish_candidate(child: Child, mut output: impl BufRead, expected: &[Vec<u8>], outcome: &str) {
    let transcript: Transcript = receive(&mut output);
    assert_eq!(transcript.outcome, outcome);
    let replies: Vec<_> = transcript
        .replies
        .into_iter()
        .map(|line| STANDARD.decode(line).unwrap())
        .collect();
    assert!(replies == expected, "acknowledgement transcript changed");
    assert_eq!(
        output.read(&mut [0]).unwrap(),
        0,
        "unexpected extra bridge output"
    );
    let finished = child.wait_with_output().unwrap();
    assert!(
        finished.status.success() && finished.stderr.is_empty(),
        "bridge failed"
    );
}

fn run_attempt(
    node: &Path,
    receiver: &mut V2ArtifactReceiver,
    frames: &Frames,
    attempt: Attempt<'_>,
) {
    let encode = |message| encode_v2_plaintext(&v2::Envelope::new(message)).unwrap();
    let open = encode(v2::Message::TransferOpen(frames.open.clone()));
    let complete = encode(v2::Message::TransferPartitionComplete(
        frames.complete.clone(),
    ));
    let mut child = spawn_candidate(node, "partition-bridge");
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    send(
        &mut input,
        json!({
            "open": STANDARD.encode(&open),
            "chunk": STANDARD.encode(&frames.chunk),
            "complete": STANDARD.encode(&complete),
        }),
    );

    expect_call(&mut output, "prepare", &open);
    let disposition = receiver.disposition(frames.open.clone()).unwrap();
    let mut expected = Vec::new();
    let outcome = if matches!(attempt, Attempt::Replay) {
        assert_eq!(
            disposition.disposition,
            v2::TransferDispositionKind::AlreadyCommitted
        );
        send(
            &mut input,
            json!({"ok": true, "disposition": "already_committed"}),
        );
        expected.push(encode(v2::Message::TransferDisposition(disposition)));
        "already_committed"
    } else {
        assert_eq!(disposition.disposition, v2::TransferDispositionKind::Needed);
        send(&mut input, json!({"ok": true, "disposition": "needed"}));
        expected.push(encode(v2::Message::TransferDisposition(disposition)));

        expect_call(&mut output, "append", &frames.chunk);
        let acknowledgement = receiver.receive_binary_frame(&frames.chunk).unwrap();
        send(&mut input, json!({"ok": true}));
        expected.push(encode(v2::Message::TransferChunkAcknowledgement(
            acknowledgement,
        )));

        expect_call(&mut output, "commit", &complete);
        if let Attempt::Corrupt(pending) = attempt {
            let mut staged = fs::read(pending).unwrap();
            staged[0] ^= 1;
            fs::write(pending, staged).unwrap();
            assert!(receiver.commit_partition(&frames.complete).is_err());
            send(&mut input, json!({"ok": false}));
            "refused"
        } else {
            let acknowledgement = receiver.commit_partition(&frames.complete).unwrap();
            send(&mut input, json!({"ok": true}));
            expected.push(encode(v2::Message::TransferPartitionAcknowledgement(
                acknowledgement,
            )));
            "committed"
        }
    };
    drop(input);
    finish_candidate(child, output, &expected, outcome);
}

#[test]
#[ignore = "requires a built TypeScript package and an explicitly selected Node binary"]
fn synthetic_v2_completion_bridge_preserves_finalization_and_peer_confirmation() {
    let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    assert!(node.is_absolute());
    let temporary = tempfile::TempDir::new().unwrap();
    let layout = StorageLayout {
        root: temporary.path().join("data"),
    };
    let jobs = V2JobStore::new(layout.clone()).unwrap();
    let job_id = Uuid::from_u128(3);
    let fixture = raw_snapshot_fixture(
        Utc::now().with_nanosecond(0).unwrap(),
        Uuid::from_u128(1),
        Uuid::from_u128(2),
        job_id,
    );
    jobs.save(&V2JobRecord::new(fixture.request.clone(), None))
        .unwrap();
    let reopen = || {
        let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        receiver
            .prepare(
                fixture.request.clone(),
                fixture.accepted.clone(),
                fixture.session.clone(),
            )
            .unwrap();
        receiver.store_manifest(fixture.manifest.clone()).unwrap();
        receiver
    };
    let frames = Frames {
        open: v2::TransferOpen {
            session: fixture.session.clone(),
            partition: fixture.partition.clone(),
        },
        chunk: fixture.frame.clone(),
        complete: fixture.complete.clone(),
    };
    run_attempt(&node, &mut reopen(), &frames, Attempt::Commit);

    let encode = |message| encode_v2_plaintext(&v2::Envelope::new(message)).unwrap();
    let session = encode(v2::Message::TransferSession(fixture.session.clone()));
    let confirmation = encode(v2::Message::CompletionConfirmed(v2::JobPayload { job_id }));
    let mut retained = None;
    for (wrong_total, confirm) in [(true, false), (false, false), (false, true)] {
        let mut receiver = reopen();
        let mut finalize = fixture.finalize.clone();
        if wrong_total {
            finalize.total_bytes += 1;
        }
        let bytes = encode(v2::Message::TransferFinalize(finalize.clone()));
        let mut child = spawn_candidate(&node, "completion-bridge");
        let mut input = child.stdin.take().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        send(
            &mut input,
            json!({
                "session": STANDARD.encode(&session),
                "finalize": STANDARD.encode(&bytes),
                "confirmation": confirm.then(|| STANDARD.encode(&confirmation)),
            }),
        );
        expect_call(&mut output, "finalize", &bytes);
        let result = receiver.finalize(&finalize);
        if wrong_total {
            assert!(result.is_err());
            let record = jobs.load(job_id).unwrap();
            assert_eq!(record.state, JobState::Preparing);
            assert_eq!(record.committed_partitions, 1);
            assert_eq!(record.committed_bytes, fixture.finalize.total_bytes);
            assert!(record.response_artifact.is_none());
            send(&mut input, json!({"ok":false}));
            drop(input);
            finish_candidate(child, output, &[], "refused");
            continue;
        }

        let acknowledgement = encode(v2::Message::TransferFinalAcknowledgement(result.unwrap()));
        assert_eq!(
            jobs.load(job_id).unwrap().state,
            JobState::AwaitingPeerAcknowledgement
        );
        let receipt = receiver.receipt(job_id).unwrap();
        assert!(
            fs::read(&receipt.path).unwrap() == fixture.snapshot,
            "response bytes changed"
        );
        send(
            &mut input,
            json!({"ok":true, "acknowledgement":STANDARD.encode(&acknowledgement)}),
        );
        if confirm {
            assert!(
                retained.as_ref() == Some(&acknowledgement),
                "lost acknowledgement replay diverged"
            );
            expect_call(&mut output, "confirm", &confirmation);
            assert_eq!(
                jobs.load(job_id).unwrap().state,
                JobState::AwaitingPeerAcknowledgement
            );
            receiver.acknowledge_completion(job_id).unwrap();
            send(&mut input, json!({"ok":true}));
            drop(input);
            finish_candidate(child, output, &[acknowledgement], "confirmed");
            assert_eq!(jobs.load(job_id).unwrap().state, JobState::Completed);
            assert!(
                !layout
                    .v2_artifact_spools_dir()
                    .join(job_id.to_string())
                    .exists()
            );
            assert_eq!(receiver.receipt(job_id).unwrap().sha256, receipt.sha256);
        } else {
            drop(input);
            finish_candidate(
                child,
                output,
                std::slice::from_ref(&acknowledgement),
                "finalized",
            );
            assert_eq!(
                jobs.load(job_id).unwrap().state,
                JobState::AwaitingPeerAcknowledgement
            );
            retained = Some(acknowledgement);
        }
    }
}

#[test]
#[ignore = "requires a built TypeScript package and an explicitly selected Node binary"]
fn synthetic_v2_partition_bridge_uses_real_native_spool_and_restarts() {
    let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    assert!(node.is_absolute());
    let temporary = tempfile::TempDir::new().unwrap();
    let layout = StorageLayout {
        root: temporary.path().join("data"),
    };
    let jobs = V2JobStore::new(layout.clone()).unwrap();
    let job_id = Uuid::from_u128(3);
    let fixture = raw_snapshot_fixture(
        Utc::now().with_nanosecond(0).unwrap(),
        Uuid::from_u128(1),
        Uuid::from_u128(2),
        job_id,
    );
    jobs.save(&V2JobRecord::new(fixture.request.clone(), None))
        .unwrap();
    let frames = Frames {
        open: v2::TransferOpen {
            session: fixture.session.clone(),
            partition: fixture.partition,
        },
        chunk: fixture.frame,
        complete: fixture.complete,
    };
    let pending = layout
        .v2_artifact_spools_dir()
        .join(job_id.to_string())
        .join("pending.partition");
    for (attempt, frontier) in [
        (Attempt::Corrupt(&pending), 0),
        (Attempt::Commit, 1),
        (Attempt::Replay, 1),
    ] {
        let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        receiver
            .prepare(
                fixture.request.clone(),
                fixture.accepted.clone(),
                fixture.session.clone(),
            )
            .unwrap();
        receiver.store_manifest(fixture.manifest.clone()).unwrap();
        run_attempt(&node, &mut receiver, &frames, attempt);
        let journal = jobs.load(job_id).unwrap();
        assert_eq!(journal.committed_partitions, frontier);
        assert_eq!(
            journal.committed_bytes,
            frontier * frames.open.partition.byte_count
        );
    }
}
