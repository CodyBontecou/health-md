use super::*;
use healthmd_protocol::models::{ExportOutcome, TransferFinalize};

const SECOND_DATE: &str = "2026-01-02";

#[derive(Clone, Copy)]
enum Corpus {
    Empty,
    Ready,
    Incomplete,
    Stale,
    Missing,
    InvalidDocument,
    ManifestAbsent,
}

impl Corpus {
    fn inspection(self) -> &'static str {
        match self {
            Self::Empty | Self::Ready => "verified",
            Self::Missing => "storage_error",
            _ => "invalid_transfer",
        }
    }
}

fn outcome(status: &str, success: i64, total: i64, failed: &[&str]) -> ExportOutcome {
    ExportOutcome {
        status: status.into(),
        success_count: success,
        total_count: total,
        failed_date_identifiers: failed.iter().map(|&date| date.into()).collect(),
    }
}

fn outcome_projection(outcome: &ExportOutcome) -> Value {
    json!({"status":outcome.status,"successCount":outcome.success_count.to_string(),
        "totalCount":outcome.total_count.to_string(),"failedDateIdentifiers":outcome.failed_date_identifiers})
}

fn stage_corpus(
    fixture: &TempDir,
    file: bool,
    corpus: Corpus,
    dates: &[&str],
) -> (
    Receiver,
    StorageLayout,
    TransferSession,
    Vec<TransferPartition>,
) {
    let mut file_manifest = None;
    let body = if file {
        if !matches!(corpus, Corpus::ManifestAbsent) {
            file_manifest = Some(if matches!(corpus, Corpus::Empty) {
                0
            } else {
                6
            });
        }
        b"abcdef".to_vec()
    } else if matches!(corpus, Corpus::InvalidDocument) {
        b"synthetic non-document".to_vec()
    } else {
        serde_json::to_vec(&json!({
            "schema":"healthmd.health_data","schema_version":8,"date":DATE,"raw_capture_status":"complete"
        }))
        .unwrap()
    };
    let (mut receiver, layout, session) = prepare_dates(fixture, file, file_manifest, dates);
    let empty = matches!(corpus, Corpus::Empty | Corpus::ManifestAbsent);
    let length = i64::try_from(body.len()).unwrap();
    if let Receiver::Raw(raw) = &mut receiver {
        if !matches!(corpus, Corpus::ManifestAbsent) {
            raw.store_manifest(if empty {
                raw_manifest(&session, 0, None)
            } else {
                raw_manifest(&session, length, Some(sha256_hex(&body)))
            })
            .unwrap();
        }
    }
    let mut frontier = Vec::new();
    if !empty {
        let mut partition = descriptor(if file { ITEM } else { DATE }, length, length);
        partition.sha256 = sha256_hex(&body);
        if !matches!(corpus, Corpus::Incomplete) {
            receiver.persist(&session, &partition, &body);
            frontier.push(partition);
        }
        let spool = layout
            .corpus_sessions_dir()
            .join(session.job_id.0.to_string())
            .join(if file {
                "file-partition-00000000.bin"
            } else {
                "partition-00000000.bin"
            });
        match corpus {
            Corpus::Stale => fs::write(&spool, vec![b'x'; body.len()]).unwrap(),
            Corpus::Missing => fs::remove_file(&spool).unwrap(),
            _ => {}
        }
    }
    (receiver, layout, session, frontier)
}

fn observe_finalization(
    file: bool,
    name: &str,
    corpus: Corpus,
    dates: &[&str],
    edit: impl FnOnce(&mut TransferFinalize),
    expected_status: &str,
    reached_corpus: bool,
) -> Value {
    let temporary = TempDir::new().unwrap();
    let (mut receiver, layout, session, frontier) = stage_corpus(&temporary, file, corpus, dates);
    let mut finalize = TransferFinalize {
        session_id: session.session_id,
        job_id: session.job_id,
        request_fingerprint: session.request_fingerprint.clone(),
        total_partitions: i64::try_from(frontier.len()).unwrap(),
        total_bytes: frontier.iter().map(|partition| partition.byte_count).sum(),
        final_partition_sha256: frontier.last().map(|partition| partition.sha256.clone()),
        outcome: None,
    };
    edit(&mut finalize);
    let mut request = json!(finalize);
    request["totalPartitions"] = json!(finalize.total_partitions.to_string());
    request["totalBytes"] = json!(finalize.total_bytes.to_string());
    if let Some(outcome) = &finalize.outcome {
        request["outcome"] = outcome_projection(outcome);
    }
    let mut journal = json!({
        "mode":if file {"file"} else {"raw"},
        "sessionID":session.session_id,"jobID":session.job_id,"requestFingerprint":session.request_fingerprint,
        "partitionByteCounts":frontier.iter().map(|partition| partition.byte_count.to_string()).collect::<Vec<_>>(),
    });
    if let Some(partition) = frontier.last() {
        journal["finalPartitionSHA256"] = json!(partition.sha256);
    }
    if file {
        journal["resolvedDates"] = json!(dates);
        journal["historyPathConflict"] = json!(false);
    }
    let jobs = JobStore::new(layout.clone()).unwrap();
    let result = match &mut receiver {
        Receiver::Raw(raw) => raw.finalize(&finalize).map(|artifact| {
            let bytes = fs::read(&artifact.path).unwrap();
            assert_eq!(sha256_hex(&bytes), artifact.sha256);
            assert_eq!(i64::try_from(bytes.len()).unwrap(), artifact.byte_count);
            let response: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(response["raw_result"]["schema"], "healthmd.raw_result");
            assert_eq!(artifact.total_days, i64::try_from(dates.len()).unwrap());
            let ack = RawReceiver::final_acknowledgement(&finalize, &artifact);
            (ack, json!({"mode":"raw","byteCount":artifact.byte_count.to_string(),"sha256":artifact.sha256}), None)
        }),
        Receiver::File(files) => files.finalize(&finalize).map(|receipt| {
            let bytes = fs::read(&receipt.response_path).unwrap();
            assert_eq!(sha256_hex(&bytes), receipt.response_sha256);
            assert_eq!(i64::try_from(bytes.len()).unwrap(), receipt.response_byte_count);
            assert_eq!(fs::read(temporary.path().join("vault/synthetic.txt")).unwrap(),
                if matches!(corpus, Corpus::Empty) { &b""[..] } else { &b"abcdef"[..] });
            let ack = FileReceiver::final_acknowledgement(&finalize, &receipt);
            let durable_outcome = ExportOutcome {
                status: receipt.payload.status,
                success_count: receipt.payload.success_count,
                total_count: receipt.payload.total_count,
                failed_date_identifiers: receipt.payload.failed_date_identifiers,
            };
            (ack, json!({"mode":"file","byteCount":receipt.response_byte_count.to_string(),
                "sha256":receipt.response_sha256,"skippedNotes":!receipt.payload.skipped_relative_paths.is_empty()}),
                Some(outcome_projection(&durable_outcome)))
        }),
    };

    let job = jobs.load(session.job_id.0).unwrap();
    let (status, expected_ack, durable, expected_outcome) = match result {
        Ok((ack, durable, outcome)) => {
            assert_eq!(job.state, JobState::AwaitingPeerAcknowledgement, "{name}");
            assert!(job.response_artifact.is_some());
            let mut ack_projection = json!(ack);
            ack_projection["totalPartitions"] = json!(ack.total_partitions.to_string());
            ack_projection["totalBytes"] = json!(ack.total_bytes.to_string());
            ack_projection["responseByteCount"] =
                json!(ack.response_byte_count.unwrap().to_string());
            match &receiver {
                Receiver::Raw(raw) => raw.acknowledge_peer_completion(session.job_id.0).unwrap(),
                Receiver::File(files) => {
                    files.acknowledge_peer_completion(session.job_id.0).unwrap()
                }
            }
            assert_eq!(
                jobs.load(session.job_id.0).unwrap().state,
                JobState::Completed
            );
            (
                if file { "commit_files" } else { "assemble_raw" },
                ack_projection,
                durable,
                outcome,
            )
        }
        Err(error) => {
            assert_ne!(job.state, JobState::AwaitingPeerAcknowledgement, "{name}");
            assert!(job.response_artifact.is_none());
            if file {
                assert_eq!(
                    fs::read_dir(temporary.path().join("vault"))
                        .unwrap()
                        .count(),
                    0
                );
            }
            let status = match error {
                ClientError::InvalidTransfer(_) => "invalid_transfer",
                ClientError::Storage(_) => "storage_error",
                other => panic!("unexpected synthetic finalization {name}: {other:?}"),
            };
            (status, Value::Null, Value::Null, None)
        }
    };
    assert_eq!(status, expected_status, "{name}");
    json!({"name":format!("{}-{name}",if file {"file"} else {"raw"}), "journal":journal,"request":request,
        "inspection":reached_corpus.then(|| corpus.inspection()), "expectedStatus":status,
        "durable":durable,"expectedAcknowledgement":expected_ack,"expectedOutcome":expected_outcome})
}

#[test]
fn synthetic_direct_v1_finalization_oracle() {
    use Corpus::*;
    const INVALID: &str = "invalid_transfer";
    type Change = fn(&mut TransferFinalize);
    let mut cases = Vec::new();
    for file in [false, true] {
        let success = if file { "commit_files" } else { "assemble_raw" };
        for (name, corpus, edit, status, inspected) in [
            ("ready", Ready, (|_| {}) as Change, success, true),
            ("empty", Empty, |_| {}, success, true),
            (
                "crossed-job",
                Ready,
                |f| f.job_id = SwiftUuid(Uuid::nil()),
                INVALID,
                false,
            ),
            (
                "crossed-session",
                Ready,
                |f| f.session_id = SwiftUuid(Uuid::nil()),
                INVALID,
                false,
            ),
            (
                "crossed-fingerprint-version",
                Ready,
                |f| f.request_fingerprint.version += 1,
                INVALID,
                false,
            ),
            (
                "crossed-fingerprint-digest",
                Ready,
                |f| f.request_fingerprint.sha256 = "0".repeat(64),
                INVALID,
                false,
            ),
            (
                "crossed-bytes",
                Ready,
                |f| f.total_bytes += 1,
                INVALID,
                false,
            ),
            (
                "crossed-partitions",
                Ready,
                |f| f.total_partitions += 1,
                INVALID,
                false,
            ),
            (
                "crossed-tail",
                Ready,
                |f| f.final_partition_sha256 = Some("0".repeat(64)),
                INVALID,
                false,
            ),
            (
                "missing-tail",
                Ready,
                |f| f.final_partition_sha256 = None,
                INVALID,
                false,
            ),
            (
                "tail-on-empty",
                Empty,
                |f| f.final_partition_sha256 = Some("0".repeat(64)),
                INVALID,
                false,
            ),
            ("incomplete", Incomplete, |_| {}, INVALID, true),
            ("stale", Stale, |_| {}, INVALID, true),
            ("missing", Missing, |_| {}, "storage_error", true),
            (
                "missing-spool-with-bad-outcome",
                Missing,
                |f| f.outcome = Some(outcome("failed", -1, 0, &[])),
                "storage_error",
                true,
            ),
            (
                "malformed-outcome",
                Ready,
                |f| f.outcome = Some(outcome("failed", -1, 0, &[])),
                if file { INVALID } else { success },
                true,
            ),
        ] {
            cases.push(observe_finalization(
                file,
                name,
                corpus,
                &[DATE],
                edit,
                status,
                inspected,
            ));
        }
    }
    cases.push(observe_finalization(
        false,
        "missing-day-manifest",
        ManifestAbsent,
        &[DATE],
        |_| {},
        INVALID,
        true,
    ));
    cases.push(observe_finalization(
        false,
        "invalid-document",
        InvalidDocument,
        &[DATE],
        |_| {},
        INVALID,
        true,
    ));
    for (name, edit, status) in [
        (
            "partial-outcome",
            (|f: &mut TransferFinalize| {
                f.outcome = Some(outcome("partial_success", 1, 2, &[SECOND_DATE]))
            }) as Change,
            "commit_files",
        ),
        (
            "all-failed-outcome",
            |f| f.outcome = Some(outcome("partial_success", 0, 2, &[DATE, SECOND_DATE])),
            "commit_files",
        ),
        (
            "explicit-success",
            |f| f.outcome = Some(outcome("success", 2, 2, &[])),
            "commit_files",
        ),
        (
            "duplicate-failed-date",
            |f| f.outcome = Some(outcome("partial_success", 0, 2, &[DATE, DATE])),
            INVALID,
        ),
        (
            "unknown-failed-date",
            |f| f.outcome = Some(outcome("partial_success", 1, 2, &["2026-01-03"])),
            INVALID,
        ),
        (
            "crossed-outcome-total",
            |f| f.outcome = Some(outcome("success", 3, 3, &[])),
            INVALID,
        ),
        (
            "partial-without-failures",
            |f| f.outcome = Some(outcome("partial_success", 2, 2, &[])),
            INVALID,
        ),
        (
            "success-with-failures",
            |f| f.outcome = Some(outcome("success", 1, 2, &[DATE])),
            INVALID,
        ),
        (
            "incomplete-failure-count",
            |f| f.outcome = Some(outcome("partial_success", 0, 2, &[DATE])),
            INVALID,
        ),
        (
            "negative-success-count",
            |f| f.outcome = Some(outcome("partial_success", -1, 2, &[DATE, SECOND_DATE])),
            INVALID,
        ),
    ] {
        cases.push(observe_finalization(
            true,
            name,
            Ready,
            &[DATE, SECOND_DATE],
            edit,
            status,
            true,
        ));
    }
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_FINALIZATION_ORACLE") {
        let output = fs::File::create_new(path).unwrap();
        serde_json::to_writer(output, &cases).unwrap();
    }
}
