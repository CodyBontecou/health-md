use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use healthmd_protocol::{foundation::android_v2_request_fingerprint, v2};
use serde::Deserialize;

use super::encode_v2_plaintext;

#[derive(Deserialize)]
struct Vector {
    request_json_base64: String,
    request_fingerprint: String,
    envelope_json_base64: Option<String>,
    request_unnamed_reference_json_base64: Option<String>,
}

#[derive(Deserialize)]
struct Candidate {
    envelope_base64: String,
    fingerprint: String,
}

fn candidate(node: &Path, payload: &[u8]) -> Output {
    let package = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/healthmd-typescript")
        .canonicalize()
        .expect("TypeScript preview package is available");
    let runner = package.join("tests/helpers/direct-v2-export-request-native.mjs");
    let mut child = Command::new(node)
        .env_clear()
        .arg("--permission")
        .arg(format!("--allow-fs-read={}", runner.display()))
        .arg(format!(
            "--allow-fs-read={}/*",
            package.join("dist").display()
        ))
        .arg(runner)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("pinned Node process starts");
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
    let output = candidate(node, payload);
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
        let rejected = candidate(&node, &request);
        assert_eq!(rejected.status.code(), Some(2));
        assert!(rejected.stdout.is_empty());
        assert!(rejected.stderr == b"Direct v2 export request unavailable.\n");
    }
}
