use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{Timelike as _, Utc};
use healthmd_protocol::{
    TRANSFER_FRAME_BYTES,
    foundation::{
        OwnedTransferChunk, android_v2_request_fingerprint, canonicalize_android_v2_envelope,
        decode_owned_transfer_chunk, encode_owned_transfer_chunk,
    },
    transfer::sha256_hex,
    v2,
};
use serde::Deserialize;
use uuid::Uuid;

use super::{decode_v2_plaintext, encode_v2_plaintext};
use crate::{
    storage::StorageLayout,
    v2_job::{V2JobRecord, V2JobStore},
    v2_receiver::{V2ArtifactReceiver, raw_snapshot_fixture},
};

#[derive(Deserialize)]
struct Vector {
    request_json_base64: String,
    request_fingerprint: String,
    envelope_json_base64: Option<String>,
    request_unnamed_reference_json_base64: Option<String>,
}

#[test]
#[ignore = "requires a built TypeScript package and an explicitly selected Node binary"]
fn synthetic_v2_binary_chunks_match_the_native_and_swift_frames() {
    let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    assert!(node.is_absolute());
    let fixture_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/contracts/direct-protocol/v1/fixtures/swift-reference.json");
    let fixture: serde_json::Value =
        serde_json::from_slice(&fs::read(fixture_path).unwrap()).unwrap();
    let swift_frame = STANDARD
        .decode(fixture["binary_frame_base64"].as_str().unwrap())
        .unwrap();
    let maximum_android_sequence = u64::try_from(i32::MAX).unwrap();
    for (sequence, bytes) in [
        (1, vec![0xab; 32]),
        (1, vec![]),
        (maximum_android_sequence, vec![0xab; TRANSFER_FRAME_BYTES]),
        (u64::from(u32::MAX), vec![0xff, 0, 0x80]),
    ] {
        let chunk = OwnedTransferChunk {
            transfer_id: "11111111-2222-4333-8444-555555555555".into(),
            sequence,
            sha256: sha256_hex(&bytes),
            chunk_bytes: bytes,
        };
        let native = encode_owned_transfer_chunk(&chunk).unwrap();
        if chunk.chunk_bytes.len() == 32 {
            assert!(native == swift_frame, "diverged from the Swift fixture");
        }
        if sequence == maximum_android_sequence {
            assert!(
                sha256_hex(&native)
                    == "93452878b6f9d94c4030cb45f398217345c0b35208e8590564dfa430fadfd7f2"
            );
        }
        let portable = candidate(&node, "binary-chunk", &native);
        assert!(
            portable.status.success() && portable.stderr.is_empty(),
            "candidate failed"
        );
        assert!(portable.stdout == native, "binary frame diverged");
        assert!(decode_owned_transfer_chunk(&portable.stdout).unwrap() == chunk);
    }
    let mutate = |index, byte| {
        let mut frame = swift_frame.clone();
        frame[index] = byte;
        frame
    };
    for input in [
        swift_frame[..65].to_vec(),
        mutate(0, 0),
        mutate(9, 2),
        mutate(29, 0),
        mutate(33, 31),
        mutate(66, 0),
    ] {
        assert!(decode_owned_transfer_chunk(&input).is_err());
        let rejected = candidate(&node, "binary-chunk", &input);
        assert_eq!(rejected.status.code(), Some(2));
        assert!(rejected.stdout.is_empty());
        assert!(rejected.stderr == b"Direct binary transfer frame unavailable.\n");
    }
}

#[test]
#[ignore = "requires a built TypeScript package and an explicitly selected Node binary"]
fn synthetic_v2_partition_receiver_matches_native_commit_and_replay() {
    let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    assert!(node.is_absolute());
    let temporary = tempfile::TempDir::new().unwrap();
    let layout = StorageLayout {
        root: temporary.path().join("data"),
    };
    let jobs = V2JobStore::new(layout.clone()).unwrap();
    let fixture = raw_snapshot_fixture(
        Utc::now().with_nanosecond(0).unwrap(),
        Uuid::from_u128(1),
        Uuid::from_u128(2),
        Uuid::from_u128(3),
    );
    jobs.save(&V2JobRecord::new(fixture.request.clone(), None))
        .unwrap();
    let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
    receiver
        .prepare(
            fixture.request.clone(),
            fixture.accepted.clone(),
            fixture.session.clone(),
        )
        .unwrap();
    receiver.store_manifest(fixture.manifest.clone()).unwrap();
    let open = v2::TransferOpen {
        session: fixture.session.clone(),
        partition: fixture.partition,
    };
    let encode = |message| encode_v2_plaintext(&v2::Envelope::new(message)).unwrap();
    let expected = [
        v2::Message::TransferDisposition(receiver.disposition(open.clone()).unwrap()),
        v2::Message::TransferChunkAcknowledgement(
            receiver.receive_binary_frame(&fixture.frame).unwrap(),
        ),
        v2::Message::TransferPartitionAcknowledgement(
            receiver.commit_partition(&fixture.complete).unwrap(),
        ),
    ]
    .map(&encode);
    let request = |replay| {
        serde_json::to_vec(&serde_json::json!({
        "open": STANDARD.encode(encode(v2::Message::TransferOpen(open.clone()))),
        "chunk": STANDARD.encode(&fixture.frame),
        "complete": STANDARD.encode(encode(v2::Message::TransferPartitionComplete(fixture.complete.clone()))),
        "replay": replay,
    })).unwrap()
    };
    let output = |replay| {
        let actual = candidate(&node, "partition-receiver", &request(replay));
        assert!(
            actual.status.success() && actual.stderr.is_empty(),
            "candidate failed"
        );
        let bytes: Vec<String> = serde_json::from_slice(&actual.stdout).unwrap();
        bytes
            .into_iter()
            .map(|item| STANDARD.decode(item).unwrap())
            .collect::<Vec<_>>()
    };
    assert!(
        output(false) == expected,
        "native partition acknowledgements diverged"
    );

    let mut resumed = V2ArtifactReceiver::new(layout, jobs);
    resumed
        .prepare(fixture.request, fixture.accepted, fixture.session)
        .unwrap();
    resumed.store_manifest(fixture.manifest).unwrap();
    let disposition = resumed.disposition(open.clone()).unwrap();
    assert_eq!(
        disposition.disposition,
        v2::TransferDispositionKind::AlreadyCommitted
    );
    assert!(
        output(true) == [encode(v2::Message::TransferDisposition(disposition))],
        "replayed disposition diverged"
    );
}

#[derive(Deserialize)]
struct Candidate {
    envelope_base64: String,
    fingerprint: String,
}

pub(crate) mod partition_bridge;

fn spawn_candidate(node: &Path, mode: &str) -> Child {
    let package = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/healthmd-typescript")
        .canonicalize()
        .expect("TypeScript preview package is available");
    let runner = package.join("tests/helpers/direct-v2-native.mjs");
    Command::new(node)
        .env_clear()
        .arg("--permission")
        .arg(format!("--allow-fs-read={}", runner.display()))
        .arg(format!(
            "--allow-fs-read={}/*",
            package.join("dist").display()
        ))
        .arg(runner)
        .arg(mode)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("pinned Node process starts")
}

fn candidate(node: &Path, mode: &str, payload: &[u8]) -> Output {
    let mut child = spawn_candidate(node, mode);
    child.stdin.take().unwrap().write_all(payload).unwrap();
    child.wait_with_output().expect("Node process completes")
}

fn compare(node: &Path, payload: &[u8], fingerprint: Option<&str>, fixture: Option<&str>) {
    let request: v2::ExportRequest = serde_json::from_slice(payload).unwrap();
    let native =
        encode_v2_plaintext(&v2::Envelope::new(v2::Message::ExportRequest(request))).unwrap();
    let native_fingerprint = android_v2_request_fingerprint(payload).unwrap();
    if let Some(expected) = fixture {
        assert!(
            native == STANDARD.decode(expected).unwrap(),
            "native envelope changed"
        );
    }
    if let Some(expected) = fingerprint {
        assert!(native_fingerprint == expected, "native fingerprint changed");
    }
    let output = candidate(node, "export-request", payload);
    assert!(
        output.status.success() && output.stderr.is_empty(),
        "candidate failed"
    );
    let portable: Candidate = serde_json::from_slice(&output.stdout).unwrap();
    assert!(
        native == STANDARD.decode(portable.envelope_base64).unwrap(),
        "envelope diverged"
    );
    assert!(
        native_fingerprint == portable.fingerprint,
        "fingerprint diverged"
    );
}

#[test]
#[ignore = "requires a built TypeScript package and an explicitly selected Node binary"]
fn synthetic_v2_export_requests_match_typescript_at_the_pre_encryption_boundary() {
    let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    assert!(node.is_absolute());

    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/contracts/direct-protocol/v2/fixtures");
    for name in ["interop.json", "profile-policy-reference.json"] {
        let fixture: Vector =
            serde_json::from_slice(&fs::read(fixtures.join(name)).unwrap()).unwrap();
        let mut request = STANDARD.decode(fixture.request_json_base64).unwrap();
        compare(
            &node,
            &request,
            Some(&fixture.request_fingerprint),
            fixture.envelope_json_base64.as_deref(),
        );
        if let Some(unnamed) = fixture.request_unnamed_reference_json_base64 {
            compare(&node, &STANDARD.decode(unnamed).unwrap(), None, None);
        }

        request.push(b'\n');
        assert!(android_v2_request_fingerprint(&request).is_err());
        let rejected = candidate(&node, "export-request", &request);
        assert_eq!(rejected.status.code(), Some(2));
        assert!(rejected.stdout.is_empty());
        assert!(rejected.stderr == b"Direct v2 export request unavailable.\n");
    }
}

#[test]
#[ignore = "requires a built TypeScript package and an explicitly selected Node binary"]
fn synthetic_v2_transfer_acknowledgements_match_typescript_at_the_pre_encryption_boundary() {
    let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    assert!(node.is_absolute());
    let id = "11111111-2222-4333-8444-555555555555";
    let digest = "a".repeat(64);
    let binding = format!(r#""session_id":"{id}","job_id":"{id}""#);
    let partition =
        format!(r#"{binding},"partition_index":9007199254740993,"partition_sha256":"{digest}""#);
    let cases = [
        (
            "transfer_disposition",
            format!(r#"{partition},"disposition":"already_committed""#),
        ),
        (
            "transfer_disposition",
            format!(r#"{partition},"disposition":"needed""#),
        ),
        (
            "transfer_disposition",
            format!(r#"{partition},"disposition":"rejected","message":"synthetic rejection""#),
        ),
        (
            "transfer_chunk_acknowledgement",
            format!(
                r#""transfer_id":"{id}","sequence":2147483647,"accepted":true,"sha256":"{digest}""#
            ),
        ),
        (
            "transfer_partition_acknowledgement",
            format!(r#"{partition},"transfer_id":"{id}","accepted":false"#),
        ),
        (
            "transfer_final_acknowledgement",
            format!(
                r#"{binding},"accepted":true,"total_partitions":1,"total_bytes":9223372036854775807,"final_partition_sha256":"{digest}","response_byte_count":9007199254740993,"response_sha256":"{digest}""#
            ),
        ),
        (
            "transfer_final_acknowledgement",
            format!(r#"{binding},"accepted":true,"total_partitions":0,"total_bytes":0"#),
        ),
    ];
    let frame = |kind: &str, fields: &str| {
        format!(r#"{{"type":"{kind}","protocol_version":2,"payload":{{{fields}}}}}"#)
    };
    for (kind, fields) in cases {
        let input = frame(kind, &fields);
        let message = serde_json::from_str::<v2::Envelope>(&input).unwrap();
        let native = encode_v2_plaintext(&message).unwrap();
        assert!(canonicalize_android_v2_envelope(input.as_bytes()).unwrap() == native);
        let portable = candidate(&node, "transfer-acknowledgement", input.as_bytes());
        assert!(
            portable.status.success() && portable.stderr.is_empty(),
            "candidate failed"
        );
        assert!(
            portable.stdout == native,
            "transfer acknowledgement diverged"
        );
    }
    for input in [
        frame(
            "transfer_disposition",
            &format!(r#"{partition},"disposition":"needed","message":null"#),
        ),
        frame(
            "transfer_chunk_acknowledgement",
            &format!(
                r#""transfer_id":"{id}","sequence":2147483648,"accepted":true,"sha256":"{digest}""#
            ),
        ),
        frame(
            "transfer_final_acknowledgement",
            &format!(
                r#"{binding},"accepted":true,"total_partitions":1,"total_bytes":9223372036854775808"#
            ),
        ),
    ] {
        assert!(canonicalize_android_v2_envelope(input.as_bytes()).is_err());
        let portable = candidate(&node, "transfer-acknowledgement", input.as_bytes());
        assert_eq!(portable.status.code(), Some(2));
        assert!(portable.stdout.is_empty());
        assert!(portable.stderr == b"Direct v2 transfer acknowledgement unavailable.\n");
    }
}

#[test]
#[ignore = "requires a built TypeScript package and an explicitly selected Node binary"]
fn synthetic_v2_source_transfer_matches_typescript_at_the_post_decryption_boundary() {
    let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    assert!(node.is_absolute());
    let id = "11111111-2222-4333-8444-555555555555";
    let digest = "a".repeat(64);
    let binding = format!(r#""session_id":"{id}","job_id":"{id}""#);
    let request = format!(r#"{binding},"request_fingerprint":"{digest}""#);
    let session = format!(
        r#"{request},"created_at":"2026-07-24T10:11:12Z","partition_target_bytes":67108864,"peer_binding":{{"source_installation_id":"{id}","destination_installation_id":"{id}"}}"#
    );
    let partition = format!(
        r#""index":1,"transfer_id":"{id}","artifact_id":"{id}","artifact_offset":9007199254740993,"byte_count":15,"chunk_count":1,"sha256":"{digest}""#
    );
    let artifact = format!(
        r#""job_id":"{id}","artifact_id":"{id}","byte_count":9223372036854775807,"sha256":"{digest}""#
    );
    let cases = [
        ("transfer_session", session.clone()),
        (
            "transfer_open",
            format!(r#""session":{{{session}}},"partition":{{{partition}}}"#),
        ),
        (
            "transfer_open",
            format!(
                r#""session":{{{session}}},"partition":{{{partition},"previous_sha256":"{digest}"}}"#
            ),
        ),
        (
            "transfer_partition_complete",
            format!(
                r#"{binding},"transfer_id":"{id}","partition_index":1,"partition_sha256":"{digest}""#
            ),
        ),
        (
            "transfer_finalize",
            format!(
                r#"{request},"total_partitions":2,"total_bytes":9007199254740993,"final_partition_sha256":"{digest}""#
            ),
        ),
        (
            "transfer_finalize",
            format!(r#"{request},"total_partitions":0,"total_bytes":0"#),
        ),
        (
            "artifact_manifest",
            format!(
                r#"{artifact},"kind":"raw_snapshot","schema":{{"major":1,"id":"healthmd.raw-snapshot"}},"media_type":"application/x-ndjson","logical_checksum_sha256":"{digest}","provider_id":"health_connect","snapshot_status":"complete""#
            ),
        ),
        (
            "artifact_manifest",
            format!(
                r#"{artifact},"kind":"generated_file","schema":{{"major":1,"id":"healthmd.generated-files"}},"media_type":"text/markdown","relative_path":"synthetic.md","write_mode":"merge_markdown","scoped_note_policy":{{"version":1,"record_profile":"android-frozen-v4","owner_date":"2026-07-01","calendar_timezone":"UTC","create_if_missing":false,"inject_sections":true}}"#
            ),
        ),
        (
            "artifact_manifest",
            format!(
                r#"{artifact},"kind":"daily_records","schema":{{"major":4,"id":"healthmd.health_data"}},"media_type":"application/json""#
            ),
        ),
        ("completion_confirmed", format!(r#""job_id":"{id}""#)),
    ];
    let frame = |kind: &str, fields: &str| {
        format!(r#"{{"type":"{kind}","protocol_version":2,"payload":{{{fields}}}}}"#)
    };
    for (kind, fields) in cases {
        let input = frame(kind, &fields);
        let native = decode_v2_plaintext(input.as_bytes()).unwrap();
        let expected = canonicalize_android_v2_envelope(input.as_bytes()).unwrap();
        let portable = candidate(&node, "source-transfer", input.as_bytes());
        assert!(
            portable.status.success() && portable.stderr.is_empty(),
            "candidate failed"
        );
        assert!(
            portable.stdout == expected,
            "source transfer bytes diverged"
        );
        assert!(
            decode_v2_plaintext(&portable.stdout).unwrap() == native,
            "received message diverged"
        );
    }
    for input in [
        frame(
            "completion_confirmed",
            &format!(r#""job_id":"{id}","unexpected":0"#),
        ),
        frame(
            "transfer_open",
            &format!(
                r#""session":{{{session}}},"partition":{{{partition},"previous_sha256":null}}"#
            ),
        ),
        frame(
            "transfer_finalize",
            &format!(r#"{request},"total_partitions":1,"total_bytes":9223372036854775808"#),
        ),
    ] {
        assert!(canonicalize_android_v2_envelope(input.as_bytes()).is_err());
        let portable = candidate(&node, "source-transfer", input.as_bytes());
        assert_eq!(portable.status.code(), Some(2));
        assert!(portable.stdout.is_empty());
        assert!(portable.stderr == b"Direct v2 source transfer control unavailable.\n");
    }
}
