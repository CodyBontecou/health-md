use std::io::{BufRead, BufReader, Read, Write};

use super::*;
use serde_json::{Value, json};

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
    const MAX_LINE: u64 = 1024 * 1024;
    let mut line = Vec::new();
    stream.take(MAX_LINE).read_until(b'\n', &mut line).unwrap();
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
    let transcript: Transcript = receive(&mut output);
    assert_eq!(transcript.outcome, outcome);
    let replies: Vec<_> = transcript
        .replies
        .into_iter()
        .map(|line| STANDARD.decode(line).unwrap())
        .collect();
    assert!(replies == expected, "acknowledgement transcript changed");
    drop(input);
    assert_eq!(
        output.read(&mut [0]).unwrap(),
        0,
        "unexpected extra bridge output"
    );
    let finished = child.wait_with_output().unwrap();
    assert!(
        finished.status.success() && finished.stderr.is_empty(),
        "partition bridge failed"
    );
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
