use super::*;
use serde_json::Value;

fn probe(
    layout: &StorageLayout,
    journal: Option<RawJournal>,
    manifest: RawDayManifest,
    name: &str,
    expected: &str,
) -> Value {
    let mut receiver = RawReceiver::new(layout.clone(), JobStore::new(layout.clone()).unwrap());
    receiver.journal = journal.clone();
    let target = receiver
        .session_directory(manifest.job_id.0)
        .unwrap()
        .join("journal.json");
    let previous = fs::read(&target).ok();
    let actual = match receiver.store_manifest(manifest.clone()) {
        Ok(()) => "store",
        Err(ClientError::InvalidTransfer(_)) => "invalid_transfer",
        other => panic!("unexpected native raw admission for {name}: {other:?}"),
    };
    assert_eq!(actual, expected, "{name}");
    if actual == "store" {
        assert_eq!(
            load_journal(&target).unwrap().manifests.get(&manifest.date),
            Some(&manifest)
        );
        fs::write(&target, previous.unwrap()).unwrap();
    } else {
        assert_eq!(fs::read(&target).ok(), previous, "{name}");
        assert_eq!(receiver.journal, journal, "{name}");
    }
    json!({"name":name,"manifest":raw_admission_manifest_projection(&manifest),
        "journal":journal.as_ref().map(raw_admission_journal_projection),"expected":actual})
}

#[test]
fn synthetic_direct_v1_raw_admission_oracle() {
    let corpus = test_corpus(&[None, None]);
    let layout = &corpus.receiver.layout;
    let mut fresh = corpus.receiver.journal.clone().unwrap();
    let date = fresh.accepted.resolved_date_identifiers[0].clone();
    let other_date = fresh.accepted.resolved_date_identifiers[1].clone();
    let mut rich = fresh.manifests[&date].clone();
    fresh.manifests.clear();
    rich.status = "partial".into();
    rich.capture_status = Some("captured_with_warnings".into());
    rich.sample_count = 9_007_199_254_740_993;
    rich.record_count = i64::MAX;
    rich.query_status_counts =
        BTreeMap::from([("failure".into(), 1), ("success".into(), i64::MAX)]);
    rich.integrity_warning_count = 2;
    rich.integrity_warning_codes = vec!["clock_normalized".into(), "calendar_gap".into()];
    rich.partial_failure_count = 2;
    rich.partial_failure_types = vec!["read_interrupted".into(), "provider_limit".into()];
    rich.failure_code = Some("provider_error-1".into());
    rich.health_data_byte_count = 5;
    rich.health_data_sha256 = Some(sha256_hex(b"abcde"));

    let mut rows = Vec::new();
    for status in [
        "complete",
        "complete_empty",
        "complete_with_warnings",
        "partial",
        "failed",
        "cancelled",
        "missing",
    ] {
        let mut candidate = rich.clone();
        candidate.status = status.into();
        rows.push(probe(
            layout,
            Some(fresh.clone()),
            candidate,
            status,
            "store",
        ));
    }
    rows.push(probe(
        layout,
        None,
        rich.clone(),
        "unprepared-receiver",
        "invalid_transfer",
    ));
    for name in [
        "invalid-calendar",
        "unexpected-date",
        "invalid-status",
        "negative-samples",
        "negative-records",
        "negative-warning-count",
        "negative-failure-count",
        "negative-byte-count",
        "negative-query-count",
        "unknown-query-status",
        "missing-positive-digest",
        "mismatched-empty-digest",
        "upper-digest",
        "invalid-capture-code",
        "nonascii-failure-code",
        "too-many-warnings",
        "too-many-failures",
        "oversized-warning-code",
        "empty-failure-type",
        "crossed-job",
    ] {
        let mut candidate = rich.clone();
        match name {
            "invalid-calendar" => candidate.date = "2026-02-30".into(),
            "unexpected-date" => candidate.date = "2026-07-25".into(),
            "invalid-status" => candidate.status = "ok".into(),
            "negative-samples" => candidate.sample_count = -1,
            "negative-records" => candidate.record_count = -1,
            "negative-warning-count" => candidate.integrity_warning_count = -1,
            "negative-failure-count" => candidate.partial_failure_count = -1,
            "negative-byte-count" => candidate.health_data_byte_count = -1,
            "negative-query-count" => {
                candidate.query_status_counts.insert("success".into(), -1);
            }
            "unknown-query-status" => {
                candidate.query_status_counts.insert("other".into(), 0);
            }
            "missing-positive-digest" => candidate.health_data_sha256 = None,
            "mismatched-empty-digest" => candidate.health_data_byte_count = 0,
            "upper-digest" => candidate
                .health_data_sha256
                .as_mut()
                .unwrap()
                .make_ascii_uppercase(),
            "invalid-capture-code" => candidate.capture_status = Some("Bad Code".into()),
            "nonascii-failure-code" => candidate.failure_code = Some("é".into()),
            "too-many-warnings" => candidate.integrity_warning_codes = vec!["a".into(); 257],
            "too-many-failures" => candidate.partial_failure_types = vec!["a".into(); 257],
            "oversized-warning-code" => candidate.integrity_warning_codes = vec!["a".repeat(129)],
            "empty-failure-type" => candidate.partial_failure_types = vec![String::new()],
            "crossed-job" => candidate.job_id = SwiftUuid(Uuid::nil()),
            _ => unreachable!(),
        }
        rows.push(probe(
            layout,
            Some(fresh.clone()),
            candidate,
            name,
            "invalid_transfer",
        ));
    }
    let mut legacy = fresh.clone();
    legacy.accepted.resolved_date_identifiers[0] = " 2026-7-23".into();
    let mut legacy_manifest = rich.clone();
    legacy_manifest.date = " 2026-7-23".into();
    rows.push(probe(
        layout,
        Some(legacy.clone()),
        legacy_manifest,
        "legacy-date-spelling",
        "store",
    ));
    rows.push(probe(
        layout,
        Some(legacy),
        rich.clone(),
        "exact-approved-date-spelling",
        "invalid_transfer",
    ));

    let mut empty = rich.clone();
    empty.health_data_byte_count = 0;
    empty.health_data_sha256 = None;
    empty.capture_status = None;
    empty.failure_code = None;
    empty.integrity_warning_codes = vec!["a".repeat(128); 256];
    empty.partial_failure_types = vec!["-".repeat(128); 256];
    rows.push(probe(
        layout,
        Some(fresh.clone()),
        empty,
        "empty-without-digest-at-list-and-code-limit",
        "store",
    ));

    let mut retained = fresh.clone();
    retained.manifests.insert(date.clone(), rich.clone());
    rows.push(probe(
        layout,
        Some(retained.clone()),
        rich.clone(),
        "exact-retained-duplicate",
        "store",
    ));
    for name in [
        "changed-status",
        "changed-capture",
        "changed-samples",
        "changed-records",
        "changed-query-count",
        "changed-query-key",
        "changed-warning-count",
        "changed-warning-order",
        "changed-failure-count",
        "changed-failure-order",
        "changed-failure-code",
        "changed-count",
        "changed-digest",
    ] {
        let mut candidate = rich.clone();
        match name {
            "changed-status" => candidate.status = "complete".into(),
            "changed-capture" => candidate.capture_status = None,
            "changed-samples" => candidate.sample_count += 1,
            "changed-records" => candidate.record_count -= 1,
            "changed-query-count" => {
                candidate
                    .query_status_counts
                    .insert("success".into(), i64::MAX - 1);
            }
            "changed-query-key" => {
                candidate.query_status_counts.remove("failure");
                candidate.query_status_counts.insert("skipped".into(), 1);
            }
            "changed-warning-count" => candidate.integrity_warning_count += 1,
            "changed-warning-order" => candidate.integrity_warning_codes.reverse(),
            "changed-failure-count" => candidate.partial_failure_count += 1,
            "changed-failure-order" => candidate.partial_failure_types.reverse(),
            "changed-failure-code" => candidate.failure_code = None,
            "changed-count" => candidate.health_data_byte_count += 1,
            "changed-digest" => candidate.health_data_sha256 = Some("a".repeat(64)),
            _ => unreachable!(),
        }
        rows.push(probe(
            layout,
            Some(retained.clone()),
            candidate,
            name,
            "invalid_transfer",
        ));
    }
    let maximum = i64::try_from(crate::limits::MAXIMUM_JOB_BYTES).unwrap();
    let mut second = rich.clone();
    second.date = other_date;
    for (name, size, expected) in [
        ("corpus-exact-job-limit", maximum - 5, "store"),
        ("corpus-over-job-limit", maximum - 4, "invalid_transfer"),
        ("corpus-i64-max-other-day", i64::MAX, "invalid_transfer"),
    ] {
        let mut saved = fresh.clone();
        second.health_data_byte_count = size;
        saved.manifests.insert(second.date.clone(), second.clone());
        rows.push(probe(layout, Some(saved), rich.clone(), name, expected));
    }
    let mut single = rich.clone();
    single.health_data_byte_count = maximum + 1;
    rows.push(probe(
        layout,
        Some(fresh),
        single,
        "single-day-over-job-limit",
        "invalid_transfer",
    ));
    assert_eq!(rows.len(), 49);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_RAW_ADMISSION_ORACLE") {
        fs::write(path, serde_json::to_vec(&rows).unwrap()).unwrap();
    }
}
