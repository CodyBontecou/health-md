use super::*;
use crate::direct::v1_export_control_shadow::{EXPORT_CONTROL_SHADOW, ExportControlShadow};

async fn assert_export_controls(runner: Option<v3_query_shadow::Runner>, expected: Verdict) {
    EXPORT_CONTROL_SHADOW
        .scope(
            ExportControlShadow {
                control: ControlShadow {
                    runner: runner.map(Arc::new),
                    verdicts: std::cell::RefCell::new(Vec::new()),
                },
                observation: std::cell::RefCell::new(None),
            },
            async {
                let temporary = TempDir::new().unwrap();
                let client = test_client(&temporary);
                let trust = pair_fake_ios(&client).await;
                let destination = temporary.path().join("vault");
                fs::create_dir(&destination).unwrap();
                for file in [false, true] {
                    for control in [
                        Control::ExportProgress,
                        Control::ExportProgressChangedTotal,
                        Control::ExportProgressBadMessage,
                        Control::ExportRejected,
                        Control::ExportCancelled,
                        Control::ExportRejectionBadMessage,
                    ] {
                        check_session(
                            &client,
                            &trust,
                            &destination,
                            file,
                            TransferCapabilities::default(),
                            Some(48 * 1024 * 1024),
                            true,
                            SessionControl::Finalization(control),
                        )
                        .await;
                        EXPORT_CONTROL_SHADOW.with(|shadow| {
                            assert!(shadow.observation.borrow().is_none());
                            assert_eq!(
                                shadow.control.verdicts.take(),
                                vec![expected],
                                "{file} {control:?}"
                            );
                        });
                    }
                }
            },
        )
        .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed Direct v1 export-control bundle"]
async fn sealed_native_v1_export_control_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_export_controls(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_export_controls(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows x64 preview slot"]
async fn windows_native_v1_export_control_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_export_controls(Some(runner), expected).await;
    }
}
