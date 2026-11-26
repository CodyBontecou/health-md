use super::*;
use finalization::{admit, witness::capture};
use partition_admission_tests::{chunk_and_commit, offer, receiver_fixture};
use tests::{
    GeneratedFileProjectionRunner, android_raw_snapshot_transfer_is_durable_and_validated,
    check_generated_file_transfer,
};

type Trace = Vec<(Value, Value)>;

fn request(journal: &ReceiverJournal, total_bytes: u64) -> TransferFinalize {
    TransferFinalize {
        session_id: journal.session.session_id,
        job_id: journal.request.job_id,
        request_fingerprint: v2::request_fingerprint(&journal.request).unwrap(),
        total_partitions: u64::try_from(journal.committed_partitions.len()).unwrap(),
        total_bytes,
        final_partition_sha256: journal
            .committed_partitions
            .last()
            .map(|item| item.sha256.clone()),
    }
}

fn matrix() -> Trace {
    capture(|| {
        let (mut first, mut journal) = manifest_admission_tests::seed();
        first.byte_count = 3;
        let mut second = first.clone();
        second.artifact_id = Uuid::from_u128(200);
        second.byte_count = 4;
        let a = offer(&journal, first.artifact_id, 0, 0, b"abc");
        journal.committed_partitions.push(a.partition);
        let b = offer(&journal, second.artifact_id, 1, 0, b"defg");
        journal.committed_partitions.push(b.partition);
        journal.manifests.insert(first.artifact_id, first);
        journal.manifests.insert(second.artifact_id, second);
        let valid = request(&journal, 7);
        let binding = "v2 transfer finalization does not match durable state";
        for (change, expected) in [
            ("exact", None),
            ("session", Some(binding)),
            ("job", Some(binding)),
            ("fingerprint", Some(binding)),
            ("count", Some(binding)),
            ("bytes", Some(binding)),
            ("terminal", Some(binding)),
            ("missing-terminal", Some(binding)),
            ("manifest-total", Some(binding)),
            ("empty", Some(binding)),
            (
                "same-total-wrong-artifact",
                Some("artifact transfer is incomplete"),
            ),
            (
                "same-total-unbalanced-coverage",
                Some("artifact transfer is incomplete"),
            ),
            ("partition-overflow", Some("transfer byte count overflow")),
            ("manifest-overflow", Some("manifest byte count overflow")),
            ("job-bound", None),
            (
                "job-over",
                Some("direct transfer exceeds the per-job byte limit"),
            ),
            (
                "manifest-job-over",
                Some("direct transfer exceeds the per-job byte limit"),
            ),
        ] {
            let mut saved = journal.clone();
            let mut final_message = valid.clone();
            match change {
                "exact" => (),
                "session" => final_message.session_id = Uuid::from_u128(90),
                "job" => final_message.job_id = Uuid::from_u128(91),
                "fingerprint" => final_message.request_fingerprint.clear(),
                "count" => final_message.total_partitions += 1,
                "bytes" => final_message.total_bytes -= 1,
                "terminal" => final_message.final_partition_sha256 = Some("c".repeat(64)),
                "missing-terminal" => final_message.final_partition_sha256 = None,
                "manifest-total" => saved.manifests.values_mut().next().unwrap().byte_count += 1,
                "empty" => {
                    saved.manifests.clear();
                    saved.committed_partitions.clear();
                    final_message = request(&saved, 0);
                }
                "same-total-wrong-artifact" => {
                    saved.committed_partitions[1].artifact_id =
                        saved.committed_partitions[0].artifact_id
                }
                "same-total-unbalanced-coverage" => {
                    saved.committed_partitions[0].byte_count += 1;
                    saved.committed_partitions[1].byte_count -= 1;
                }
                "partition-overflow" => saved.committed_partitions[0].byte_count = u64::MAX,
                "manifest-overflow" => {
                    saved.manifests.values_mut().next().unwrap().byte_count = u64::MAX
                }
                "job-bound" | "job-over" => {
                    let delta = u64::from(change == "job-over");
                    let maximum = crate::limits::MAXIMUM_JOB_BYTES;
                    saved.committed_partitions[0].byte_count = maximum - 4 + delta;
                    saved.manifests.values_mut().next().unwrap().byte_count = maximum - 4 + delta;
                    final_message = request(&saved, maximum + delta);
                }
                "manifest-job-over" => {
                    saved.manifests.values_mut().next().unwrap().byte_count =
                        crate::limits::MAXIMUM_JOB_BYTES;
                    final_message.job_id = Uuid::from_u128(91);
                }
                _ => unreachable!(),
            }
            let result = admit(&final_message, &saved);
            if let Some(expected) = expected {
                assert!(
                    matches!(result, Err(ClientError::InvalidTransfer(reason)) if reason == expected),
                    "{change}"
                );
            } else {
                result.unwrap();
            }
        }
        let receipt = V2ArtifactReceipt {
            path: PathBuf::from("synthetic"),
            byte_count: 9_007_199_254_740_993,
            sha256: "e".repeat(64),
            status: "success".into(),
            product_id: ProductId::GeneratedFilesV1,
        };
        let plain = finalization::acknowledgement(&valid, &journal, &receipt);
        assert_eq!(plain.response_byte_count, Some(receipt.byte_count));
        let mut skipped = journal.clone();
        skipped
            .skipped_notes
            .insert(journal.manifests.values().next().unwrap().artifact_id);
        let skipped = finalization::acknowledgement(&valid, &skipped, &receipt);
        assert_ne!(plain.message, skipped.message);
        let mut no_terminal = valid;
        no_terminal.final_partition_sha256 = None;
        assert!(
            finalization::acknowledgement(&no_terminal, &journal, &receipt)
                .final_partition_sha256
                .is_none()
        );
    })
}

fn receiver_refusals() {
    let (_temp, mut receiver, artifact) = receiver_fixture(true);
    let opened = offer(
        receiver.journal.as_ref().unwrap(),
        artifact,
        0,
        0,
        b"abcdef",
    );
    receiver.disposition(opened.clone()).unwrap();
    chunk_and_commit(&mut receiver, &opened, b"abcdef");

    let journal = receiver.journal.as_ref().unwrap();
    let valid = request(journal, 6);
    let directory = receiver.session_directory(valid.job_id).unwrap();
    let journal_path = directory.join("receiver-journal.json");
    let before = fs::read(&journal_path).unwrap();
    let job_before = receiver.jobs.load(valid.job_id).unwrap();
    let output =
        PathBuf::from(job_before.destination_root.as_ref().unwrap()).join("synthetic.json");
    for change in ["wrong_digest", "wrong_total", "crossed_session"] {
        let mut refused = valid.clone();
        match change {
            "wrong_digest" => refused.final_partition_sha256 = Some("0".repeat(64)),
            "wrong_total" => refused.total_bytes += 1,
            _ => refused.session_id = Uuid::from_u128(187),
        }
        assert!(
            matches!(receiver.finalize(&refused), Err(ClientError::InvalidTransfer(reason))
            if reason == "v2 transfer finalization does not match durable state")
        );
        assert!(!output.exists());
        assert_eq!(receiver.jobs.load(valid.job_id).unwrap(), job_before);
        assert_eq!(fs::read(&journal_path).unwrap(), before);
    }
    let ack = receiver.finalize(&valid).unwrap();
    let receipt = receiver.receipt(valid.job_id).unwrap();
    assert_eq!(
        ack.response_sha256.as_deref(),
        Some(receipt.sha256.as_str())
    );
    assert_eq!(ack.response_byte_count, Some(receipt.byte_count));
    assert_eq!(fs::read(output).unwrap(), b"abcdef");
    assert_eq!(
        receiver.jobs.load(valid.job_id).unwrap().state,
        JobState::AwaitingPeerAcknowledgement
    );
}

fn live() -> Trace {
    capture(|| {
        receiver_refusals();
        check_generated_file_transfer(false, crate::test_support::NoteCase::Legacy).unwrap();
        check_generated_file_transfer(true, crate::test_support::NoteCase::SkipMissing).unwrap();
        android_raw_snapshot_transfer_is_durable_and_validated();
    })
}

fn frame(trace: Trace) -> (Value, Value) {
    let (checks, actions): (Vec<_>, Vec<_>) = trace.into_iter().unzip();
    (
        json!({"version":1,"role":"direct_v2_finalization_compare","checks":checks}),
        json!({"actions":actions}),
    )
}

#[test]
fn native_v2_finalization_preserves_artifact_coverage_and_published_receipts() {
    let rows = [("matrix", matrix()), ("receiver", live())];
    assert_eq!(rows[0].1.len(), 20);
    assert!(rows[1].1.len() >= 12 && rows[1].1.len() <= 64);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V2_FINALIZATION_ORACLE") {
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
    for trace in [matrix(), live()] {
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
#[ignore = "requires a sealed synthetic v2 finalization witness"]
async fn sealed_native_v2_finalization_preserves_fallback() {
    let bundle = PathBuf::from(std::env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let pin = std::env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &pin).unwrap();
    compare(&runner, true).await;
    assert!(matches!(
        GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &"0".repeat(64)),
        Err(ClientError::UnexpectedMessage),
    ));
    assert!(live().len() >= 12);
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires an installed protected Windows v2 finalization witness"]
async fn windows_native_v2_finalization_preserves_fallback() {
    let slot = PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let pin = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, matched) in [(pin, true), ("0".repeat(64), false)] {
        let runner =
            GeneratedFileProjectionRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        compare(&runner, matched).await;
    }
}
