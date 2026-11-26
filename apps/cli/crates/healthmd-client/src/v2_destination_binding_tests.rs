use super::*;
use destination_binding::witness::capture;
use tempfile::TempDir;
use tests::{GeneratedFileProjectionRunner, check_generated_file_transfer};

type Trace = Vec<(Value, Value)>;

pub(super) struct Refusal {
    root: PathBuf,
    journal: PathBuf,
    job: PathBuf,
}

impl Refusal {
    pub(super) fn new(receiver: &V2ArtifactReceiver, root: &Path, job_id: Uuid) -> Self {
        Self {
            root: root.into(),
            journal: receiver
                .session_directory(job_id)
                .unwrap()
                .join("receiver-journal.json"),
            job: receiver
                .layout
                .v2_jobs_dir()
                .join(job_id.to_string())
                .join("record.json"),
        }
    }

    pub(super) fn check<T: std::fmt::Debug>(
        self,
        attempt: impl FnOnce() -> Result<T, ClientError>,
    ) {
        let old = self.root.with_extension("held");
        let journal = fs::read(&self.journal).unwrap();
        let job = fs::read(&self.job).unwrap();
        let original = fs::read(self.root.join("daily.md")).unwrap();
        fs::rename(&self.root, &old).unwrap();
        fs::create_dir(&self.root).unwrap();
        let foreign = self.root.join("daily.md");
        fs::write(&foreign, b"foreign synthetic directory").unwrap();

        let result = attempt();
        assert!(
            matches!(result, Err(ClientError::InvalidTransfer(ref reason))
            if reason == "generated-file destination binding changed"),
            "{result:?}"
        );
        assert_eq!(fs::read(&foreign).unwrap(), b"foreign synthetic directory");
        assert_eq!(fs::read(old.join("daily.md")).unwrap(), original);
        assert_eq!(fs::read(&self.journal).unwrap(), journal);
        assert_eq!(fs::read(&self.job).unwrap(), job);

        fs::remove_file(foreign).unwrap();
        fs::remove_dir(&self.root).unwrap();
        fs::rename(old, self.root).unwrap();
    }
}

fn native_trace() -> Trace {
    let trace = capture(|| {
        check_generated_file_transfer(false, crate::test_support::NoteCase::Legacy).unwrap();
    });
    let actions: Vec<_> = trace
        .iter()
        .map(|(_, output)| output["action"].as_str().unwrap())
        .collect();
    assert_eq!(
        actions,
        [
            "validate_stage",
            "changed",
            "validate_stage",
            "changed",
            "finalize",
            "changed",
            "reuse_stage",
            "changed",
            "finalize",
            "reuse_stage", // Existing trailing exact manifest retry.
        ]
    );
    for (input, output) in &trace {
        let fact = &input["observation"];
        assert_eq!(fact["kind"], "opened");
        assert_eq!(
            fact["expectedSha256"] == output["sha256"],
            output["action"] != "changed"
        );
    }
    trace
}

fn matrix() -> Trace {
    let temp = TempDir::new().unwrap();
    let text = temp.path().to_str().unwrap();
    let unavailable = temp.path().join("absent");
    let mut rows = capture(|| {
        for (root, outcome) in [
            (None, "generated-file destination is missing"),
            (Some(text), "generated-file destination binding is missing"),
        ] {
            assert!(
                matches!(open_bound(root, None, temp.path(), DestinationUse::FreshManifest),
                Err(ClientError::InvalidTransfer(reason)) if reason == outcome)
            );
        }
        assert!(
            open_bound(
                unavailable.to_str(),
                None,
                temp.path(),
                DestinationUse::Finalize
            )
            .is_err()
        );
    });
    assert_eq!(
        rows.iter()
            .map(|(_, output)| output["action"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["missing_root", "missing_binding", "root_unavailable"]
    );

    for (identity, native) in [
        (
            json!({"platform":"unix","canonicalPath":"/synthetic/é/quote\"","device":"9007199254740993","inode":"18446744073709551615"}),
            json!({"canonical_path":"/synthetic/é/quote\"","device":9007199254740993_u64,"inode":u64::MAX}),
        ),
        (
            json!({"platform":"windows","canonicalPath":r"\\?\C:\Synthetic\é","volumeSerialNumber":"4294967295","fileIndex":"18446744073709551615"}),
            json!({"canonical_path":r"\\?\C:\Synthetic\é","volume_serial_number":u32::MAX,"file_index":u64::MAX}),
        ),
        (
            json!({"platform":"unix","canonicalPath":"/synthetic/e\u{301}/日","device":"0","inode":"1"}),
            json!({"canonical_path":"/synthetic/e\u{301}/日","device":0_u64,"inode":1_u64}),
        ),
    ] {
        let sha = sha256_hex(&canonical_json(&native).unwrap());
        for (phase, action) in [
            ("fresh_manifest", "validate_stage"),
            ("retained_manifest", "reuse_stage"),
            ("finalize", "finalize"),
        ] {
            for bound in [true, false] {
                rows.push((
                    json!({"phase":phase,"observation":{
                        "kind":"opened","identity":identity,"expectedSha256":if bound {sha.clone()} else {"0".repeat(64)},
                    }}),
                    json!({"action":if bound {action} else {"changed"},"sha256":sha}),
                ));
            }
        }
    }
    rows
}

fn frame(trace: Trace) -> (Value, Value) {
    let (checks, actions): (Vec<_>, Vec<_>) = trace.into_iter().unzip();
    (
        json!({"version":1,"role":"direct_v2_destination_identity_compare","checks":checks}),
        json!({"actions":actions}),
    )
}

#[test]
fn native_v2_generated_destination_identity_rejects_root_replacement() {
    let rows = matrix();
    assert_eq!(rows.len(), 21);
    assert_eq!(native_trace().len(), 10);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V2_DESTINATION_IDENTITY_ORACLE") {
        let (frame, expected) = frame(rows);
        fs::write(
            path,
            serde_json::to_vec_pretty(&json!({"frame":frame,"expected":expected})).unwrap(),
        )
        .unwrap();
    }
}

async fn check(runner: &GeneratedFileProjectionRunner, matched: bool) {
    for trace in [matrix(), native_trace()] {
        let (input, output) = frame(trace);
        let response = runner
            .replay_synthetic_direct_control_frames(
                vec![input],
                tokio::time::Instant::now() + std::time::Duration::from_secs(30),
            )
            .await;
        if matched {
            assert_eq!(response.unwrap(), output);
        } else {
            assert!(response.is_err());
        }
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed synthetic destination identity witness"]
async fn sealed_native_v2_destination_identity_preserves_fallback() {
    let bundle = PathBuf::from(std::env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let pin = std::env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &pin).unwrap();
    check(&runner, true).await;
    assert!(matches!(
        GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &"0".repeat(64)),
        Err(ClientError::UnexpectedMessage),
    ));
    assert_eq!(native_trace().len(), 10);
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires an installed protected Windows destination identity witness"]
async fn windows_native_v2_destination_identity_preserves_fallback() {
    let slot = PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let pin = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, matched) in [(pin, true), ("0".repeat(64), false)] {
        let runner =
            GeneratedFileProjectionRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        check(&runner, matched).await;
    }
}
