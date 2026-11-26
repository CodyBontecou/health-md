use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};

const SECOND_DATE: &str = "2026-01-02";
const THIRD_DATE: &str = "2026-01-03";

pub(super) struct Fixture {
    _temp: TempDir,
    pub(super) layout: StorageLayout,
    pub(super) session: TransferSession,
    pub(super) directory: std::path::PathBuf,
    pub(super) journal: Value,
    pub(super) streams: serde_json::Map<String, Value>,
}

impl Fixture {
    pub(super) fn new(dates: &[&str], observed: bool) -> Self {
        let temp = TempDir::new().unwrap();
        let (_, layout, session) = prepare_job(&temp, false, None, dates, observed);
        let directory = layout
            .corpus_sessions_dir()
            .join(session.job_id.0.to_string());
        let journal =
            serde_json::from_slice(&fs::read(directory.join("journal.json")).unwrap()).unwrap();
        let mut fixture = Self {
            _temp: temp,
            layout,
            session,
            directory,
            journal,
            streams: Default::default(),
        };
        for date in dates {
            fixture.day(date, "complete_empty", None);
        }
        fixture
    }

    pub(super) fn day(&mut self, date: &str, status: &str, document: Option<(&[u8], usize)>) {
        let body = document.map_or(&[][..], |(body, _)| body);
        let bytes = i64::try_from(body.len()).unwrap();
        let mut manifest = raw_manifest(
            &self.session,
            bytes,
            (!body.is_empty()).then(|| sha256_hex(body)),
        );
        manifest.date = date.into();
        manifest.status = status.into();
        manifest.capture_status = Some(status.into());
        self.journal["manifests"][date] = json!(manifest);
        if let Some((body, split)) = document {
            let mut chunks = Vec::new();
            let mut offset = 0_i64;
            for data in body.chunks(split) {
                let parts = self.journal["committedPartitions"].as_array_mut().unwrap();
                let index = i64::try_from(parts.len()).unwrap();
                let count = i64::try_from(data.len()).unwrap();
                let mut partition = descriptor(date, bytes, count);
                partition.index = index;
                partition.sha256 = sha256_hex(data);
                let segment = partition.item_segment.as_mut().unwrap();
                segment.offset = offset;
                segment.is_final_segment = offset + count == bytes;
                offset += count;
                parts.push(json!(partition));
                fs::write(
                    self.directory.join(format!("partition-{index:08}.bin")),
                    data,
                )
                .unwrap();
                chunks.push(STANDARD.encode(data));
            }
            self.streams.insert(date.into(), json!(chunks));
        }
    }

    fn observe(self, name: &str, expected: &str) -> Value {
        let (input, result) =
            crate::raw_receiver::assemble_synthetic_raw_response(&self.layout, self.journal);
        let value = match result {
            Ok(artifact) => {
                let output = fs::read(&artifact.path).unwrap();
                assert_eq!(artifact.sha256, sha256_hex(&output));
                assert_eq!(artifact.byte_count, i64::try_from(output.len()).unwrap());
                assert_eq!(
                    artifact.total_days.to_string(),
                    input["days"].as_array().unwrap().len().to_string()
                );
                json!({"status":"written","responseStatus":artifact.status,"byteCount":artifact.byte_count.to_string(),
                    "output":STANDARD.encode(output)})
            }
            Err(ClientError::InvalidTransfer(_)) => json!({"status":"invalid_transfer"}),
            Err(ClientError::Storage(_)) => json!({"status":"storage_error"}),
            other => panic!("unexpected synthetic raw response {name}: {other:?}"),
        };
        assert_eq!(value["status"], expected, "{name}");
        json!({"name":name,"input":input,"streams":self.streams,"expected":value})
    }
}

fn synthetic_document(date: &str) -> Vec<u8> {
    format!(" \n{{ \"schema\":\"healthmd.health_data\",\"schema_version\":8,\"date\":\"{date}\",\"note\":\"井😀é\",\"lexeme\":1e+002,\"lexeme\":-0.0 }}\n")
        .into_bytes()
}

fn normal_cases(cases: &mut Vec<Value>) {
    const OK: &str = "written";
    cases.push(Fixture::new(&[DATE], false).observe("empty-day", OK));
    cases.push(Fixture::new(&[DATE, SECOND_DATE], true).observe("observed-empty-days", OK));

    let mut fixture = Fixture::new(&[DATE, SECOND_DATE, THIRD_DATE], true);
    let body = synthetic_document(DATE);
    fixture.day(DATE, "complete_with_warnings", Some((&body, 1)));
    fixture.day(
        SECOND_DATE,
        "partial",
        Some((&synthetic_document(SECOND_DATE), 11)),
    );
    fixture.day(THIRD_DATE, "missing", None);
    fixture.journal["accepted"]["sourceDeviceName"] = json!("Synthetic 📱 / \"daily\"\n");
    fixture.journal["manifests"][DATE]["record_count"] = json!(9_007_199_254_740_993_i64);
    fixture.journal["manifests"][DATE]["integrity_warning_count"] = json!(2);
    fixture.journal["manifests"][DATE]["integrity_warning_codes"] = json!(["synthetic_warning"]);
    fixture.journal["manifests"][SECOND_DATE]["partial_failure_count"] = json!(1);
    fixture.journal["manifests"][SECOND_DATE]["partial_failure_types"] =
        json!(["synthetic_partial"]);
    fixture.journal["manifests"][SECOND_DATE]["query_status_counts"] =
        json!({"success":4,"skipped":1});
    fixture.journal["manifests"][THIRD_DATE]["failure_code"] = json!("synthetic_missing");
    cases.push(fixture.observe("observed-split-unicode-opaque-lexemes", OK));

    let mut fixture = Fixture::new(&[DATE, SECOND_DATE], false);
    fixture.day(DATE, "failed", None);
    fixture.day(SECOND_DATE, "cancelled", None);
    fixture.journal["manifests"][DATE]
        .as_object_mut()
        .unwrap()
        .remove("capture_status");
    cases.push(fixture.observe("failed-and-cancelled", OK));

    let mut fixture = Fixture::new(&[DATE], false);
    fixture.journal["request"]["rawProfile"] = json!("canonical_source_records_v1");
    fixture.day(DATE, "complete", Some((&synthetic_document(DATE), 43)));
    cases.push(fixture.observe("canonical-profile-omits-selection", OK));

    let mut fixture = Fixture::new(&[DATE], false);
    fixture.journal["request"]["createdAt"] = json!("2026-01-01T12:45:15.123456789-04:00");
    fixture.journal["accepted"]["resolvedCanonicalSelection"]["detailLevel"] = json!("lossless");
    fixture.journal["accepted"]["resolvedCanonicalSelection"]["objectPaths"] =
        json!(["Synthetic.📌"]);
    fixture.journal["accepted"]["resolvedCanonicalSelection"]["fieldPointers"] =
        json!(["/synthetic/a~1b"]);
    cases.push(fixture.observe("fractional-utc-and-lossless-selection", OK));

    let mut fixture = Fixture::new(&[DATE], false);
    fixture.journal["manifests"][DATE]["query_status_counts"] = json!({"é":1,"😀":2});
    cases.push(fixture.observe("legacy-summary-byte-widening", OK));

    let mut fixture = Fixture::new(&[DATE], false);
    fixture.journal["accepted"]["resolvedDateIdentifiers"] = json!([]);
    fixture.journal["manifests"] = json!({});
    fixture.journal["accepted"]
        .as_object_mut()
        .unwrap()
        .remove("resolvedCanonicalSelection");
    cases.push(fixture.observe("empty-range-without-selection", OK));
}

fn failure_cases(cases: &mut Vec<Value>) {
    const INVALID: &str = "invalid_transfer";
    for (name, key) in [
        ("sample-overflow", "sample_count"),
        ("record-overflow", "record_count"),
        ("warning-overflow", "integrity_warning_count"),
        ("partial-failure-overflow", "partial_failure_count"),
    ] {
        let mut fixture = Fixture::new(&[DATE, SECOND_DATE], false);
        fixture.journal["manifests"][DATE][key] = json!(i64::MAX);
        fixture.journal["manifests"][SECOND_DATE][key] = json!(1);
        cases.push(fixture.observe(name, INVALID));
    }
    let mut fixture = Fixture::new(&[DATE, SECOND_DATE], false);
    fixture.journal["manifests"][DATE]["query_status_counts"] = json!({"success":i64::MAX});
    fixture.journal["manifests"][SECOND_DATE]["query_status_counts"] = json!({"success":1});
    cases.push(fixture.observe("query-overflow", INVALID));

    for (name, count) in [
        ("negative-document-count", -1_i64),
        (
            "budget-overflow",
            64 * 1024 * 1024 * 1024 - 64 * 1024 * 1024 + 1,
        ),
    ] {
        let mut fixture = Fixture::new(&[DATE], false);
        fixture.journal["manifests"][DATE]["health_data_byte_count"] = json!(count);
        cases.push(fixture.observe(name, INVALID));
    }

    let mut fixture = Fixture::new(&[DATE, SECOND_DATE], false);
    fixture.day(DATE, "complete", Some((&synthetic_document(DATE), 17)));
    fs::remove_file(fixture.directory.join("partition-00000002.bin")).unwrap();
    fixture.streams.get_mut(DATE).unwrap()[2] = Value::Null;
    fixture.journal["manifests"][DATE]["sample_count"] = json!(i64::MAX);
    fixture.journal["manifests"][SECOND_DATE]["sample_count"] = json!(1);
    cases.push(fixture.observe("missing-spool-precedes-summary-overflow", "storage_error"));
}

#[test]
fn synthetic_direct_v1_raw_response_oracle() {
    let mut cases = Vec::new();
    normal_cases(&mut cases);
    failure_cases(&mut cases);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_RAW_RESPONSE_ORACLE") {
        serde_json::to_writer(fs::File::create_new(path).unwrap(), &cases).unwrap();
    }
}
