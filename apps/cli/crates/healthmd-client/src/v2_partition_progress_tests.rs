use super::*;
use healthmd_protocol::{
    encoding::SwiftUuid, models::TransferChunk, transfer::encode_binary_chunk,
};
use partition_admission_tests::{offer, receiver_controls, receiver_fixture};
use partition_progress::witness::capture;
use tests::GeneratedFileProjectionRunner;

type Trace = Vec<(Value, Value)>;

fn chunk(transfer_id: Uuid, sequence: i64, bytes: &[u8]) -> TransferChunk {
    TransferChunk {
        transfer_id: SwiftUuid(transfer_id),
        sequence,
        data: bytes.to_vec(),
        sha256: sha256_hex(bytes),
    }
}

fn completion(open: &TransferOpen) -> TransferPartitionComplete {
    TransferPartitionComplete {
        job_id: open.session.job_id,
        session_id: open.session.session_id,
        partition_index: open.partition.index,
        transfer_id: open.partition.transfer_id,
        partition_sha256: open.partition.sha256.clone(),
    }
}

fn assert_invalid<T: std::fmt::Debug>(result: Result<T, ClientError>, expected: &str) {
    assert!(
        matches!(result, Err(ClientError::InvalidTransfer(ref reason)) if reason == expected),
        "{result:?}"
    );
}

fn matrix() -> Trace {
    capture(|| {
        let (_temp, mut receiver, id) = receiver_fixture(false);
        let open = offer(receiver.journal.as_ref().unwrap(), id, 0, 0, b"abc");
        let correct = chunk(open.partition.transfer_id, 1, b"abc");
        let message = completion(&open);
        assert_invalid(
            partition_progress::append(None, None),
            "Android binary transfer frame is invalid",
        );
        assert_invalid(
            partition_progress::append(None, Some(&correct)),
            "no v2 partition is open",
        );
        let journal = receiver.journal.as_ref().unwrap();
        assert_invalid(
            partition_progress::complete(journal, None, &message),
            "no v2 partition is open",
        );
        receiver.disposition(open.clone()).unwrap();
        let pending = receiver.pending.as_mut().unwrap();
        for (candidate, reason) in [
            (
                chunk(open.partition.transfer_id, -1, b"abc"),
                "binary chunk sequence is invalid",
            ),
            (
                chunk(open.partition.transfer_id, i64::from(u32::MAX) + 1, b"abc"),
                "binary chunk sequence is invalid",
            ),
            (
                chunk(Uuid::from_u128(987), 1, b"abc"),
                "Android binary chunk changed or is out of order",
            ),
            (
                chunk(open.partition.transfer_id, 2, b"abc"),
                "Android binary chunk changed or is out of order",
            ),
            (
                chunk(open.partition.transfer_id, 1, b"abcd"),
                "binary chunk exceeds partition byte count",
            ),
            (
                chunk(
                    open.partition.transfer_id,
                    1,
                    &vec![0; TRANSFER_FRAME_BYTES + 1],
                ),
                "Android binary chunk changed or is out of order",
            ),
        ] {
            assert_invalid(
                partition_progress::append(Some(pending), Some(&candidate)),
                reason,
            );
        }
        let mut wrong_digest = correct.clone();
        wrong_digest.sha256 = "0".repeat(64);
        assert_invalid(
            partition_progress::append(Some(pending), Some(&wrong_digest)),
            "Android binary chunk changed or is out of order",
        );
        assert_eq!(
            partition_progress::append(Some(pending), Some(&correct)).unwrap(),
            (1, 3)
        );

        pending.received_bytes = u64::MAX;
        assert_invalid(
            partition_progress::append(Some(pending), Some(&correct)),
            "partition byte count overflow",
        );
        pending.received_bytes = 3;
        pending.next_sequence = 2;
        let empty = chunk(open.partition.transfer_id, 2, b"");
        assert_eq!(
            partition_progress::append(Some(pending), Some(&empty)).unwrap(),
            (2, 3)
        );
        let journal = receiver.journal.as_ref().unwrap();
        partition_progress::complete(journal, Some(pending), &message).unwrap();
        for field in ["job", "session", "index", "transfer", "digest"] {
            let mut changed = message.clone();
            match field {
                "job" => changed.job_id = Uuid::from_u128(701),
                "session" => changed.session_id = Uuid::from_u128(702),
                "index" => changed.partition_index += 1,
                "transfer" => changed.transfer_id = Uuid::from_u128(703),
                "digest" => changed.partition_sha256 = "a".repeat(64),
                _ => unreachable!(),
            }
            assert_invalid(
                partition_progress::complete(journal, Some(pending), &changed),
                "v2 partition completion does not match pending bytes",
            );
        }
        pending.next_sequence = 3;
        assert_invalid(
            partition_progress::complete(journal, Some(pending), &message),
            "v2 partition completion does not match pending bytes",
        );
        pending.next_sequence = 2;
        pending.received_bytes -= 1;
        assert_invalid(
            partition_progress::complete(journal, Some(pending), &message),
            "v2 partition completion does not match pending bytes",
        );
        partition_progress::verify_spool(pending, Ok((3, message.partition_sha256.clone())))
            .unwrap();
        assert_invalid(
            partition_progress::verify_spool(pending, Ok((2, message.partition_sha256.clone()))),
            "v2 partition digest mismatch",
        );
        assert_invalid(
            partition_progress::verify_spool(pending, Ok((3, "0".repeat(64)))),
            "v2 partition digest mismatch",
        );
        assert!(matches!(
            partition_progress::verify_spool(
                pending,
                Err(ClientError::Storage("synthetic".into()))
            ),
            Err(ClientError::Storage(_))
        ));
    })
}

fn receiver_faults(generated: bool) {
    let (_temp, mut receiver, artifact) = receiver_fixture(generated);
    let open = offer(receiver.journal.as_ref().unwrap(), artifact, 0, 0, b"abc");
    let message = completion(&open);
    let frame = encode_binary_chunk(&chunk(open.partition.transfer_id, 1, b"abc")).unwrap();
    let extra = encode_binary_chunk(&chunk(open.partition.transfer_id, 2, b"")).unwrap();
    let layout = receiver.layout.clone();
    let job = open.session.job_id;
    let journal_path = receiver
        .session_directory(job)
        .unwrap()
        .join("receiver-journal.json");
    let record_path = layout
        .v2_jobs_dir()
        .join(job.to_string())
        .join("record.json");
    let frontier = partition_path(&layout, job, 0).unwrap();
    let retained_journal = fs::read(&journal_path).unwrap();
    let retained_record = fs::read(&record_path).unwrap();
    let unchanged = || {
        assert_eq!(fs::read(&journal_path).unwrap(), retained_journal);
        assert_eq!(fs::read(&record_path).unwrap(), retained_record);
    };

    receiver.disposition(open.clone()).unwrap();
    let pending = receiver.pending.as_ref().unwrap().path.clone();
    let held = pending.with_extension("held");
    fs::rename(&pending, &held).unwrap();
    assert!(matches!(
        receiver.append_for_runner(&frame),
        Err(ClientError::Storage(_))
    ));
    assert_eq!(receiver.pending.as_ref().unwrap().received_bytes, 0);
    assert_eq!(receiver.pending.as_ref().unwrap().next_sequence, 1);
    unchanged();
    fs::rename(&held, &pending).unwrap();
    assert_invalid(
        receiver.receive_binary_frame(b"bad frame"),
        "Android binary transfer frame is invalid",
    );
    let (ack, facts) = receiver.append_for_runner(&frame).unwrap();
    assert_eq!(ack.sequence, 1);
    assert_eq!(facts["received"], "3");
    assert_eq!(facts["nextSequence"], 2);
    assert_eq!(facts["sha256"], ack.sha256);
    assert_eq!(receiver.receive_binary_frame(&extra).unwrap().sequence, 2);
    assert_invalid(
        receiver.commit_partition(&message),
        "v2 partition completion does not match pending bytes",
    );
    assert!(receiver.pending.is_none());
    assert!(!frontier.exists());
    unchanged();

    for fault in ["changed_spool", "missing_spool", "rename_refused", "none"] {
        receiver.disposition(open.clone()).unwrap();
        receiver.receive_binary_frame(&frame).unwrap();
        match fault {
            "changed_spool" => fs::write(&pending, b"def").unwrap(),
            "missing_spool" => fs::remove_file(&pending).unwrap(),
            "rename_refused" => fs::create_dir(&frontier).unwrap(),
            _ => (),
        }
        let result = receiver.commit_partition_for_runner(&message);
        match fault {
            "changed_spool" => assert_invalid(result, "v2 partition digest mismatch"),
            "missing_spool" => assert!(matches!(result, Err(ClientError::Storage(_)))),
            "rename_refused" => {
                assert!(matches!(result, Err(ClientError::Storage(_))));
                fs::remove_dir(&frontier).unwrap();
            }
            _ => {
                let (ack, facts) = result.unwrap();
                assert!(ack.accepted);
                assert_eq!(ack.partition_sha256, message.partition_sha256);
                assert_eq!(facts["sha256"], message.partition_sha256);
                assert_eq!(facts["bytes"], "3");
                assert_eq!(facts["committedPartitions"], "1");
                assert_eq!(facts["committedBytes"], "3");
                assert_eq!(fs::read(&frontier).unwrap(), b"abc");
                let record = receiver.jobs.load(job).unwrap();
                assert_eq!(
                    (record.committed_partitions, record.committed_bytes),
                    (1, 3)
                );
                return;
            }
        }
        assert!(receiver.pending.is_none());
        assert!(!frontier.exists());
        unchanged();
    }
}

fn live(generated: bool) -> Trace {
    capture(|| {
        receiver_faults(generated);
        receiver_controls(generated);
    })
}

fn frame(trace: Trace) -> (Value, Value) {
    let (checks, actions): (Vec<_>, Vec<_>) = trace.into_iter().unzip();
    (
        json!({"version":1,"role":"direct_v2_partition_progress_compare","checks":checks}),
        json!({"actions":actions}),
    )
}

#[test]
fn native_v2_partition_progress_preserves_durable_acknowledgements() {
    let rows = [
        ("matrix", matrix()),
        ("raw", live(false)),
        ("files", live(true)),
    ];
    assert_eq!(rows[0].1.len(), 25);
    assert_eq!(rows[1].1.len(), 29);
    assert_eq!(rows[2].1.len(), 29);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V2_PARTITION_PROGRESS_ORACLE") {
        let rows: Vec<_> = rows
            .into_iter()
            .map(|(name, trace)| {
                let (frame, expected) = frame(trace);
                json!({"name":name,"frame":frame,"expected":expected})
            })
            .collect();
        fs::write(path, serde_json::to_vec_pretty(&rows).unwrap()).unwrap();
    }
}

async fn compare(runner: &GeneratedFileProjectionRunner, matched: bool) {
    for trace in [matrix(), live(false), live(true)] {
        let (input, expected) = frame(trace);
        let response = runner
            .replay_synthetic_direct_control_frames(
                vec![input],
                tokio::time::Instant::now() + std::time::Duration::from_secs(30),
            )
            .await;
        if matched {
            assert_eq!(response.unwrap(), expected);
        } else {
            assert!(response.is_err());
        }
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed synthetic v2 partition progress witness"]
async fn sealed_native_v2_partition_progress_preserves_fallback() {
    let bundle = PathBuf::from(std::env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let pin = std::env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &pin).unwrap();
    compare(&runner, true).await;
    assert!(matches!(
        GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &"0".repeat(64)),
        Err(ClientError::UnexpectedMessage)
    ));
    assert_eq!(live(false).len() + live(true).len(), 58);
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires an installed protected Windows v2 partition progress witness"]
async fn windows_native_v2_partition_progress_preserves_fallback() {
    let slot = PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let pin = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, matched) in [(pin, true), ("0".repeat(64), false)] {
        let runner =
            GeneratedFileProjectionRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        compare(&runner, matched).await;
    }
}
