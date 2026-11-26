use super::*;
use crate::direct::v1_raw_admission_shadow::{RAW_ADMISSION_SHADOW, RawAdmissionShadow};

async fn assert_raw_admission(runner: Option<v3_query_shadow::Runner>, expected: Verdict) {
    RAW_ADMISSION_SHADOW
        .scope(
            RawAdmissionShadow {
                control: ControlShadow {
                    runner: runner.map(Arc::new),
                    verdicts: std::cell::RefCell::new(Vec::new()),
                },
                frame: std::cell::RefCell::new(None),
            },
            async {
                let temporary = TempDir::new().unwrap();
                let client = test_client(&temporary);
                let trust = pair_fake_ios(&client).await;
                for (control, admissions) in [
                    (Control::Full, 1),
                    (Control::Empty, 1),
                    (Control::RawPartial, 1),
                    (Control::RawManifestDuplicate, 2),
                    (Control::RawManifestChanged, 2),
                    (Control::RawManifestMissingDigest, 1),
                    (Control::RawManifestCaptureCode, 1),
                    (Control::RawManifestUnexpectedDate, 1),
                ] {
                    let job = check_session(
                        &client,
                        &trust,
                        temporary.path(),
                        false,
                        TransferCapabilities::default(),
                        Some(48 * 1024 * 1024),
                        true,
                        SessionControl::Finalization(control),
                    )
                    .await
                    .0;
                    RAW_ADMISSION_SHADOW.with(|shadow| {
                        assert!(shadow.frame.borrow().is_none());
                        assert_eq!(
                            shadow.control.verdicts.take(),
                            vec![expected; admissions],
                            "{control:?}"
                        );
                    });
                    if !control.has_durable_result(false) {
                        let path = client
                            .layout
                            .corpus_sessions_dir()
                            .join(job.to_string())
                            .join("journal.json");
                        let snapshot: serde_json::Value =
                            serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
                        assert_eq!(snapshot["committedPartitions"], json!([]));
                        if control == Control::RawManifestChanged {
                            let manifests = snapshot["manifests"].as_object().unwrap();
                            assert_eq!(manifests.len(), 1);
                            assert_eq!(manifests.values().next().unwrap()["record_count"], 0);
                        } else {
                            assert_eq!(snapshot["manifests"], json!({}));
                        }
                    }
                }
            },
        )
        .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed Direct v1 raw manifest bundle"]
async fn sealed_native_v1_raw_admission_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_raw_admission(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_raw_admission(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows x64 preview slot"]
async fn windows_native_v1_raw_admission_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_raw_admission(Some(runner), expected).await;
    }
}
