use super::{raw_response::Fixture, *};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::value::RawValue;

const SECOND_DATE: &str = "2026-01-02";

#[derive(Deserialize)]
struct ExtractParts {
    #[serde(default)]
    health_data: Vec<Box<RawValue>>,
    #[serde(default)]
    projections: Vec<Box<RawValue>>,
    receipt: Box<RawValue>,
}

fn doc(date: &str, version: i64, extra: &str) -> Vec<u8> {
    format!(
        " \n{{ \"schema\":\"healthmd.health_data\",\"schema_version\":{version},\"date\":\"{date}\",\"value\":1e+002,\"value\":-0.0,\"wide\":9007199254740993,\"metrics\":{{\"a/b\":null,\"~key\":[42]}},\"note\":\"📱é\"{extra} }}\n"
    ).into_bytes()
}

fn observe(
    fixture: Fixture,
    name: &str,
    pointers: &[String],
    versions: &[(&str, i64)],
    expected_status: &str,
) -> Value {
    fs::write(
        fixture.directory.join("journal.json"),
        serde_json::to_vec(&fixture.journal).unwrap(),
    )
    .unwrap();
    let mut input = crate::raw_receiver::synthetic_raw_response_projection(fixture.journal.clone());
    let object = input.as_object_mut().unwrap();
    for key in ["jobID", "createdAtMillis", "sourceDeviceName"] {
        object.remove(key);
    }
    input["sourceVersions"] = json!(versions);
    input["pointers"] = json!(pointers);
    let jobs = JobStore::new(fixture.layout.clone()).unwrap();
    let job = fixture.session.job_id.0;
    let original = jobs.load(job).unwrap();
    let receiver = RawReceiver::new(fixture.layout.clone(), jobs.clone());
    let json_result = receiver.extraction(job, pointers);
    let mut conversion = Value::Null;
    let expected = match json_result {
        Ok(artifact) => {
            let output = fs::read(&artifact.path).unwrap();
            assert_eq!(sha256_hex(&output), artifact.sha256);
            assert_eq!(i64::try_from(output.len()).unwrap(), artifact.byte_count);
            let parts: ExtractParts = serde_json::from_slice(&output).unwrap();
            let lines = receiver.extraction_jsonl(job, pointers).unwrap();
            assert_eq!(lines.status, artifact.status);
            let data = fs::read(&lines.path).unwrap();
            let sidecar = fs::read(&lines.receipt_path).unwrap();
            assert_eq!(
                sidecar.strip_suffix(b"\n").unwrap(),
                parts.receipt.get().as_bytes()
            );
            conversion = json!({
                "sourceByteCount":artifact.byte_count.to_string(),
                "entries":parts.health_data.into_iter().chain(parts.projections).map(|value| STANDARD.encode(value.get())).collect::<Vec<_>>(),
                "receipt":STANDARD.encode(parts.receipt.get()),
                "expected":{
                    "status":"written",
                    "dataByteCount":data.len().to_string(),"receiptByteCount":sidecar.len().to_string(),
                },
                "data":STANDARD.encode(data),"sidecar":STANDARD.encode(sidecar),
            });
            json!({"status":"written","responseStatus":artifact.status,"byteCount":artifact.byte_count.to_string(),
                "output":STANDARD.encode(output)})
        }
        Err(ClientError::InvalidTransfer(_)) => {
            assert!(matches!(
                receiver.extraction_jsonl(job, pointers),
                Err(ClientError::InvalidTransfer(_))
            ));
            json!({"status":"invalid_transfer"})
        }
        Err(ClientError::Storage(_)) => json!({"status":"storage_error"}),
        other => panic!("unexpected synthetic extraction {name}: {other:?}"),
    };
    assert_eq!(expected["status"], expected_status, "{name}");
    assert_eq!(jobs.load(job).unwrap(), original);
    json!({"name":name,"input":input,"streams":fixture.streams,"expected":expected,"conversion":conversion})
}

#[test]
fn synthetic_direct_v1_extraction_oracle() {
    let mut cases = Vec::new();
    let none: &[String] = &[];
    cases.push(observe(
        Fixture::new(&[DATE, SECOND_DATE], false),
        "all-empty",
        none,
        &[],
        "written",
    ));
    for (version, observed) in [(7, false), (8, true)] {
        let mut fixture = Fixture::new(&[DATE, SECOND_DATE], observed);
        fixture.day(
            SECOND_DATE,
            "complete",
            Some((&doc(SECOND_DATE, version, ""), 1)),
        );
        cases.push(observe(
            fixture,
            &format!("full-v{version}"),
            none,
            &[(SECOND_DATE, version)],
            "written",
        ));
    }
    let pointers = [
        "/metrics/a~1b",
        "/metrics/~0key/0",
        "/metrics/~0key/00",
        "/value",
        "/wide",
        "/missing",
        "/value",
    ]
    .map(ToString::to_string);
    for status in ["complete_with_warnings", "partial"] {
        let mut fixture = Fixture::new(&[DATE, SECOND_DATE], true);
        fixture.day(
            DATE,
            status,
            Some((&doc(DATE, 8, ",\"raw_capture_status\":\"partial\""), 19)),
        );
        fixture.day(SECOND_DATE, "missing", None);
        fixture.journal["manifests"][DATE]["record_count"] = json!(9_007_199_254_740_993_i64);
        fixture.journal["manifests"][DATE]["query_status_counts"] = json!({"success":2});
        fixture.journal["manifests"][DATE]["integrity_warning_codes"] =
            json!(["synthetic_warning"]);
        fixture.journal["manifests"][DATE]["partial_failure_types"] = json!(["synthetic_failure"]);
        fixture.journal["manifests"][SECOND_DATE]["failure_code"] = json!("synthetic_missing");
        cases.push(observe(
            fixture,
            &format!("pointers-{status}"),
            &pointers,
            &[(DATE, 8)],
            "written",
        ));
    }
    cases.push(observe(
        Fixture::new(&[DATE], true),
        "empty-with-pointers",
        &pointers,
        &[],
        "written",
    ));
    for (name, pointers) in [
        ("empty-pointer", vec!["".into()]),
        ("relative-pointer", vec!["metrics/a".into()]),
        ("unknown-pointer-escape", vec!["/metrics/~2".into()]),
        ("del-in-pointer", vec!["/metrics/\u{7f}".into()]),
        (
            "oversized-utf8-pointer",
            vec![format!("/{}", "é".repeat(512))],
        ),
        ("too-many-pointers", vec!["/value".into(); 257]),
    ] {
        cases.push(observe(
            Fixture::new(&[DATE], false),
            name,
            &pointers,
            &[],
            "invalid_transfer",
        ));
    }
    let mut fixture = Fixture::new(&[DATE], false);
    fixture.journal["accepted"]
        .as_object_mut()
        .unwrap()
        .remove("resolvedCanonicalSelection");
    fixture.day(DATE, "complete", Some((&doc(DATE, 8, ""), 32)));
    cases.push(observe(
        fixture,
        "missing-selection",
        none,
        &[(DATE, 8)],
        "invalid_transfer",
    ));

    let mut fixture = Fixture::new(&[DATE, SECOND_DATE], false);
    fixture.journal["manifests"][DATE]["record_count"] = json!(i64::MAX);
    fixture.journal["manifests"][SECOND_DATE]["record_count"] = json!(1);
    cases.push(observe(
        fixture,
        "capture-summary-overflow",
        none,
        &[],
        "invalid_transfer",
    ));

    let mut fixture = Fixture::new(&[DATE], false);
    fixture.journal["manifests"][DATE]["health_data_byte_count"] = json!(64 * 1024 * 1024 + 1);
    fs::write(
        fixture.directory.join("journal.json"),
        serde_json::to_vec(&fixture.journal).unwrap(),
    )
    .unwrap();
    let receiver = RawReceiver::new(
        fixture.layout.clone(),
        JobStore::new(fixture.layout.clone()).unwrap(),
    );
    assert!(
        matches!(receiver.extraction_jsonl(fixture.session.job_id.0, none),
        Err(ClientError::InvalidTransfer(message)) if message.contains("JSONL item bound"))
    );

    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_EXTRACTION_ORACLE") {
        serde_json::to_writer(fs::File::create_new(path).unwrap(), &cases).unwrap();
    }
}
