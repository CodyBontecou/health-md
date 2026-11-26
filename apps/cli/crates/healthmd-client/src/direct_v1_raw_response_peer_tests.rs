use super::super::v1_raw_response_shadow::{RAW_RESPONSE_SHADOW, RawResponseShadow};
use super::*;

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed raw-response bundle and authenticated synthetic peers"]
async fn sealed_native_v1_raw_response_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_raw_responses(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_raw_responses(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and authenticated synthetic peers"]
async fn windows_native_v1_raw_response_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_raw_responses(Some(runner), expected).await;
    }
}

async fn assert_raw_responses(runner: Option<v3_query_shadow::Runner>, expected: Verdict) {
    use finalization::Control;
    RAW_RESPONSE_SHADOW
        .scope(
            RawResponseShadow {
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
                for control in [
                    Control::Full,
                    Control::Empty,
                    Control::Observed,
                    Control::RawProjection,
                    Control::RawWide,
                    Control::RawPartial,
                    Control::Unconfirmed,
                    Control::CrossedFrontier,
                    Control::ChangedSpool,
                ] {
                    check_session(
                        &client,
                        &trust,
                        temporary.path(),
                        false,
                        TransferCapabilities::default(),
                        Some(48 * 1024 * 1024),
                        true,
                        SessionControl::Finalization(control),
                    )
                    .await;
                    RAW_RESPONSE_SHADOW.with(|shadow| {
                        let count = usize::from(!matches!(
                            control,
                            Control::CrossedFrontier | Control::ChangedSpool
                        ));
                        assert!(shadow.observation.borrow().is_none());
                        assert_eq!(
                            shadow.control.verdicts.take(),
                            vec![expected; count],
                            "{control:?}"
                        );
                    });
                }
            },
        )
        .await;
}
