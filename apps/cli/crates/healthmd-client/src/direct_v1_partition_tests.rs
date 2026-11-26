use super::v1_partition_projection::{partition_projection, session_projection};
use super::*;
use chrono::Timelike as _;
use healthmd_protocol::{
    models::{
        ExportAccepted, FileManifest, FileWriteMode, RawDayManifest, TransferChunk,
        TransferDisposition, TransferDispositionKind, TransferItemSegment, TransferOpen,
        TransferPartition, TransferPartitionComplete, TransferSession,
    },
    transfer::{request_fingerprint, sha256_hex},
};
use serde_json::{Value, json};
use tempfile::TempDir;

const DATE: &str = "2026-01-01";
const ITEM: &str = "abcdefab-cdef-4abc-8def-abcdefabcdef";
const CHUNK: i64 = 512 * 1024;
const LIMIT: i64 = 64 * 1024 * 1024;

enum Receiver {
    Raw(RawReceiver),
    File(FileReceiver),
}

impl Receiver {
    fn disposition(&mut self, open: TransferOpen) -> Result<TransferDisposition, ClientError> {
        match self {
            Self::Raw(receiver) => receiver.disposition(open),
            Self::File(receiver) => receiver.disposition(open),
        }
    }

    fn append(
        &mut self,
        chunk: TransferChunk,
    ) -> Result<healthmd_protocol::models::TransferChunkAcknowledgement, ClientError> {
        match self {
            Self::Raw(receiver) => receiver.receive_chunk(chunk),
            Self::File(receiver) => receiver.receive_chunk(chunk),
        }
    }

    fn complete(
        &mut self,
        complete: TransferPartitionComplete,
    ) -> Result<healthmd_protocol::models::TransferPartitionAcknowledgement, ClientError> {
        match self {
            Self::Raw(receiver) => receiver.commit_partition(complete),
            Self::File(receiver) => receiver.commit_partition(complete),
        }
    }

    fn persist(&mut self, session: &TransferSession, descriptor: &TransferPartition, data: &[u8]) {
        let open = TransferOpen {
            session: session.clone(),
            partition: descriptor.clone(),
        };
        assert_eq!(
            self.disposition(open).unwrap().disposition,
            TransferDispositionKind::Needed
        );
        let chunk = TransferChunk {
            transfer_id: descriptor.transfer_id,
            sequence: 1,
            data: data.into(),
            sha256: sha256_hex(data),
        };
        let complete = TransferPartitionComplete {
            session_id: session.session_id,
            job_id: session.job_id,
            partition_index: descriptor.index,
            transfer_id: descriptor.transfer_id,
            partition_sha256: descriptor.sha256.clone(),
        };
        self.append(chunk).unwrap();
        self.complete(complete).unwrap();
    }
}

fn prepare(
    temporary: &TempDir,
    file_mode: bool,
    manifest_bytes: Option<i64>,
) -> (Receiver, StorageLayout, TransferSession) {
    prepare_dates(temporary, file_mode, manifest_bytes, &[DATE])
}

fn prepare_dates(
    temporary: &TempDir,
    file_mode: bool,
    manifest_bytes: Option<i64>,
    dates: &[&str],
) -> (Receiver, StorageLayout, TransferSession) {
    prepare_job(temporary, file_mode, manifest_bytes, dates, false)
}

fn prepare_job(
    temporary: &TempDir,
    file_mode: bool,
    manifest_bytes: Option<i64>,
    dates: &[&str],
    observed: bool,
) -> (Receiver, StorageLayout, TransferSession) {
    let fixture: Value = serde_json::from_str(include_str!(
        "../tests/fixtures/export-history-direct-job-v1.json"
    ))
    .unwrap();
    let mut request: ExportRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    let mut accepted: ExportAccepted = serde_json::from_value(fixture["accepted"].clone()).unwrap();
    request.created_at = Utc::now().with_nanosecond(0).unwrap();
    accepted.accepted_at = request.created_at;
    accepted.history_observation = None;
    accepted.resolved_date_identifiers = dates.iter().map(|&date| date.into()).collect();
    let layout = StorageLayout {
        root: temporary.path().join("state"),
    };
    let jobs = JobStore::new(layout.clone()).unwrap();
    if file_mode {
        let destination = temporary.path().join("vault");
        fs::create_dir(&destination).unwrap();
        request.response_mode = ResponseMode::WriteFiles;
        request.raw_profile = None;
        request.destination = Some(healthmd_protocol::models::ExportDestination {
            root_path: destination.to_str().unwrap().into(),
        });
    }
    jobs.save(&JobRecord::new(request.clone())).unwrap();
    let mut session: TransferSession = serde_json::from_value(fixture["session"].clone()).unwrap();
    session.created_at = request.created_at.with_nanosecond(54).unwrap();
    session.request_fingerprint = request_fingerprint(&request).unwrap();
    if observed {
        let mut history = fixture["accepted"]["historyObservation"].clone();
        history["request_binding_sha256"] = json!(session.request_fingerprint.sha256);
        history["requested_start"] =
            json!(format!("{}T04:00:00.000000000Z", dates.first().unwrap()));
        history["requested_end"] = json!(format!("{}T04:00:00.000000000Z", dates.last().unwrap()));
        accepted.history_observation = Some(serde_json::from_value(history).unwrap());
    }

    let receiver = if file_mode {
        let mut receiver = FileReceiver::new(layout.clone(), jobs);
        receiver
            .prepare(request, accepted, session.clone())
            .unwrap();
        if let Some(bytes) = manifest_bytes {
            receiver
                .store_manifest(FileManifest {
                    job_id: session.job_id,
                    file_id: SwiftUuid(Uuid::parse_str(ITEM).unwrap()),
                    relative_path: "synthetic.txt".into(),
                    byte_count: bytes,
                    sha256: sha256_hex(if bytes == 0 { b"" } else { b"abcdef" }),
                    write_mode: FileWriteMode::Overwrite,
                    scoped_note_policy: None,
                })
                .unwrap();
        }
        Receiver::File(receiver)
    } else {
        let mut receiver = RawReceiver::new(layout.clone(), jobs);
        receiver
            .prepare(request, accepted, session.clone())
            .unwrap();
        if let Some(bytes) = manifest_bytes {
            receiver
                .store_manifest(raw_manifest(
                    &session,
                    bytes,
                    (bytes != 0).then(|| sha256_hex(b"abcdef")),
                ))
                .unwrap();
        }
        Receiver::Raw(receiver)
    };
    (receiver, layout, session)
}

fn raw_manifest(session: &TransferSession, bytes: i64, digest: Option<String>) -> RawDayManifest {
    let status = if bytes == 0 {
        "complete_empty"
    } else {
        "complete"
    };
    RawDayManifest {
        job_id: session.job_id,
        date: DATE.into(),
        status: status.into(),
        capture_status: Some(status.into()),
        sample_count: 0,
        record_count: 0,
        query_status_counts: Default::default(),
        integrity_warning_count: 0,
        integrity_warning_codes: vec![],
        partial_failure_count: 0,
        partial_failure_types: vec![],
        failure_code: None,
        health_data_byte_count: bytes,
        health_data_sha256: digest,
    }
}

fn descriptor(item: &str, total: i64, bytes: i64) -> TransferPartition {
    TransferPartition {
        index: 0,
        transfer_id: SwiftUuid(Uuid::from_u128(1234)),
        source_dates: vec![item.into()],
        byte_count: bytes,
        chunk_count: (bytes + CHUNK - 1) / CHUNK,
        sha256: sha256_hex(b"abc"),
        previous_sha256: None,
        item_segment: Some(TransferItemSegment {
            item_id: item.into(),
            offset: 0,
            item_byte_count: total,
            is_final_segment: bytes == total,
        }),
    }
}

fn observe(
    file: bool,
    label: &str,
    manifest_bytes: Option<i64>,
    retained_state: &str,
    expected: Value,
    mutate: impl FnOnce(&mut TransferOpen),
) -> Value {
    let temporary = TempDir::new().unwrap();
    let (mut receiver, layout, session) = prepare(&temporary, file, manifest_bytes);
    let item = if file { ITEM } else { DATE };
    let bytes = manifest_bytes.unwrap_or(6);
    let initial_size = if bytes == 64 * 1024 * 1024 {
        bytes
    } else {
        3_i64.min(bytes)
    };
    let first = descriptor(item, bytes, initial_size);
    let job_dir = layout
        .corpus_sessions_dir()
        .join(session.job_id.0.to_string());
    let spool = |index| {
        let prefix = if file { "file-partition" } else { "partition" };
        job_dir.join(format!("{prefix}-{index:08}.bin"))
    };
    let stale = matches!(retained_state, "missing" | "bad_bytes" | "short_spool");
    let retained = if retained_state == "fresh" {
        Vec::new()
    } else {
        let mut second = first.clone();
        second.index = 1;
        second.transfer_id = SwiftUuid(Uuid::from_u128(2345));
        second.item_segment.as_mut().unwrap().offset = 3;
        second.item_segment.as_mut().unwrap().is_final_segment = true;
        second.previous_sha256 = Some(first.sha256.clone());
        second.sha256 = sha256_hex(b"def");
        receiver.persist(&session, &first, b"abc");
        receiver.persist(&session, &second, b"def");
        let path = spool(0);
        match retained_state {
            "missing" => fs::remove_file(path).unwrap(),
            "bad_bytes" => fs::write(path, b"ABC").unwrap(),
            "short_spool" => fs::write(path, b"a").unwrap(),
            "verified" => {}
            _ => panic!("unknown retained test case"),
        }
        vec![first.clone(), second]
    };
    let mut open = TransferOpen {
        session: session.clone(),
        partition: first,
    };
    mutate(&mut open);
    let before = retained.len();
    let outcome = receiver.disposition(open.clone());
    let journal = job_dir.join(if file {
        "file-journal.json"
    } else {
        "journal.json"
    });
    let after: Value = serde_json::from_slice(&fs::read(journal).unwrap()).unwrap();
    let after = after["committedPartitions"].as_array().unwrap().len();
    let observed = match outcome {
        Ok(value) if value.disposition == TransferDispositionKind::AlreadyCommitted => {
            assert_eq!(before, after, "{label}");
            assert_eq!(fs::read(spool(0)).unwrap(), b"abc");
            assert_eq!(fs::read(spool(1)).unwrap(), b"def");
            json!({"status":"already_committed"})
        }
        Ok(value) if value.disposition == TransferDispositionKind::Needed => {
            if after < before {
                assert!(!spool(0).exists());
                assert!(!spool(1).exists());
                json!({"status":"needed","rewindFrom":after})
            } else {
                json!({"status":"needed"})
            }
        }
        Err(ClientError::InvalidTransfer(_)) => {
            assert_eq!(before, after, "{label}");
            json!({"status":"invalid_transfer"})
        }
        other => panic!("unexpected native partition result {label}: {other:?}"),
    };
    assert_eq!(observed, expected, "{label}");
    json!({
        "name":format!("{}-{label}", if file { "file" } else { "raw" }),
        "mode":if file { "file" } else { "raw" },
        "open":{"session":session_projection(&open.session),"partition":partition_projection(&open.partition)},
        "journal":{"session":session_projection(&session),"committedCount":before,
            "previousSHA256":retained.last().map(|part| part.sha256.clone()),
            "manifests":manifest_bytes.map_or_else(|| json!({}), |bytes| json!({(item):{"byteCount":bytes.to_string(),"hasDigest":file || bytes != 0}})),
            "retained":retained.iter().map(partition_projection).collect::<Vec<_>>(),
            "integrity":if stale { "stale" } else { "verified" }},
        "expected":observed,
    })
}

#[test]
fn synthetic_direct_v1_partition_oracle() {
    let mut cases = Vec::new();
    for file in [false, true] {
        let mut add = |name: &str,
                       manifest: Option<i64>,
                       retained: &str,
                       expected: Value,
                       mutate: fn(&mut TransferOpen)| {
            cases.push(observe(file, name, manifest, retained, expected, mutate));
        };
        let needed = json!({"status":"needed"});
        let rejected = json!({"status":"invalid_transfer"});
        add("fresh", Some(6), "fresh", needed.clone(), |_| {});
        add(
            "max-partition",
            Some(LIMIT),
            "fresh",
            needed.clone(),
            |_| {},
        );
        add(
            "zero-byte-manifest",
            Some(0),
            "fresh",
            if file {
                needed.clone()
            } else {
                rejected.clone()
            },
            |_| {},
        );
        add("missing-manifest", None, "fresh", rejected.clone(), |_| {});
        add(
            "missing-segment",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.partition.item_segment = None,
        );
        add(
            "incorrect-chunk-count",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.partition.chunk_count = 2,
        );
        add(
            "negative-partition-index",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.partition.index = -1,
        );
        add(
            "partition-index-limit",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.partition.index = 16_384,
        );
        add(
            "out-of-order-index",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.partition.index = 2,
        );
        add(
            "negative-partition-size",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.partition.byte_count = -1,
        );
        add(
            "partition-over-limit",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.partition.byte_count = LIMIT + 1,
        );
        add(
            "crossed-epoch-nanosecond",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.session.created_at = open.session.created_at.with_nanosecond(55).unwrap(),
        );
        add(
            "crossed-session-uuid",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.session.session_id = SwiftUuid(Uuid::nil()),
        );
        add(
            "crossed-request-fingerprint",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.session.request_fingerprint.sha256 = "0".repeat(64),
        );
        add("crossed-peer", Some(6), "fresh", rejected.clone(), |open| {
            open.session.peer_binding.source_installation_id = SwiftUuid(Uuid::nil())
        });
        add(
            "uppercase-digest",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.partition.sha256.make_ascii_uppercase(),
        );
        add(
            "unexpected-previous",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.partition.previous_sha256 = Some("0".repeat(64)),
        );
        add(
            "wrong-item-total",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| {
                open.partition
                    .item_segment
                    .as_mut()
                    .unwrap()
                    .item_byte_count = 7
            },
        );
        add("overflow-end", Some(6), "fresh", rejected.clone(), |open| {
            open.partition.item_segment.as_mut().unwrap().offset = i64::MAX
        });
        add(
            "incorrect-finality",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| {
                open.partition
                    .item_segment
                    .as_mut()
                    .unwrap()
                    .is_final_segment = true
            },
        );
        add(
            "wrong-source-label",
            Some(6),
            "fresh",
            rejected.clone(),
            |open| open.partition.source_dates.push("unused".into()),
        );
        add(
            "exact-replay",
            Some(6),
            "verified",
            json!({"status":"already_committed"}),
            |_| {},
        );
        add(
            "changed-committed-descriptor",
            Some(6),
            "verified",
            rejected.clone(),
            |open| open.partition.transfer_id = SwiftUuid(Uuid::nil()),
        );
        add(
            "retained-missing-spool",
            Some(6),
            "missing",
            json!({"status":"needed","rewindFrom":0}),
            |_| {},
        );
        add(
            "retained-crossed-spool-digest",
            Some(6),
            "bad_bytes",
            json!({"status":"needed","rewindFrom":0}),
            |_| {},
        );
        add(
            "retained-short-spool",
            Some(6),
            "short_spool",
            json!({"status":"needed","rewindFrom":0}),
            |_| {},
        );
        add(
            "fresh-after-retained-frontier",
            Some(6),
            "verified",
            needed.clone(),
            |open| {
                open.partition.index = 2;
                open.partition.previous_sha256 = Some(sha256_hex(b"def"));
                open.partition.byte_count = 0;
                open.partition.chunk_count = 0;
                open.partition.sha256 = sha256_hex(b"");
                let segment = open.partition.item_segment.as_mut().unwrap();
                segment.offset = 6;
                segment.is_final_segment = true;
            },
        );
        add(
            "chain-crossed-after-retained-frontier",
            Some(6),
            "verified",
            rejected.clone(),
            |open| {
                open.partition.index = 2;
                open.partition.previous_sha256 = Some(sha256_hex(b"abc"));
            },
        );
        if file {
            for (name, item_id) in [
                ("hyphenated-uppercase", ITEM.to_uppercase()),
                ("simple", ITEM.replace('-', "")),
                ("braced", format!("{{{ITEM}}}")),
                ("urn", format!("urn:uuid:{ITEM}")),
                ("unrecognized-prefix", format!("URN:UUID:{ITEM}")),
            ] {
                let expected = if name == "unrecognized-prefix" {
                    rejected.clone()
                } else {
                    needed.clone()
                };
                cases.push(observe(file, name, Some(6), "fresh", expected, |open| {
                    open.partition.source_dates = vec![item_id.clone()];
                    open.partition.item_segment.as_mut().unwrap().item_id = item_id;
                }));
            }
        }
    }
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_PARTITION_ORACLE") {
        let output = fs::File::create_new(path).unwrap();
        serde_json::to_writer(output, &cases).unwrap();
    }
}

#[path = "direct_v1_partition_progress_tests.rs"]
mod progress;

#[path = "direct_v1_finalization_tests.rs"]
mod finalization;

#[path = "direct_v1_corpus_tests.rs"]
mod corpus;

#[path = "direct_v1_retained_result_tests.rs"]
mod retained_result;

#[path = "direct_v1_raw_response_tests.rs"]
mod raw_response;

#[path = "direct_v1_extraction_tests.rs"]
mod extraction;
