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

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed extraction bundle and authenticated synthetic peers"]
async fn sealed_native_v1_extraction_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_extractions(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_extractions(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and authenticated synthetic peers"]
async fn windows_native_v1_extraction_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_extractions(Some(runner), expected).await;
    }
}

async fn assert_extractions(runner: Option<v3_query_shadow::Runner>, expected: Verdict) {
    use super::super::v1_raw_response_shadow::{compare, compare_jsonl};
    use finalization::Control;

    let runner = runner.map(Arc::new);
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    for (control, pointers, response_status) in [
        (Control::RawProjection, vec![], "success"),
        (Control::ExtractionEmpty, vec!["/missing".into()], "success"),
        (
            Control::ExtractionWide,
            vec!["/synthetic_padding".into(), "/missing".into()],
            "success",
        ),
        (
            Control::ExtractionPartial,
            vec![
                "/synthetic_conformance/wide".into(),
                "/synthetic_conformance/a~1b/0".into(),
                "/missing".into(),
            ],
            "partial_success",
        ),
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
        let record = jobs.load(job).unwrap();
        let response = client
            .layout
            .response_spools_dir()
            .join(job.to_string())
            .join("response.json");
        let original = crate::raw_receiver::inspect_file(&response).unwrap();
        RAW_RESPONSE_SHADOW
            .scope(
                RawResponseShadow {
                    control: ControlShadow {
                        runner: runner.clone(),
                        verdicts: std::cell::RefCell::new(Vec::new()),
                    },
                    observation: std::cell::RefCell::new(None),
                },
                async {
                    let extraction = client.extraction(job, &pointers);
                    compare(&extraction).await;
                    let artifact = extraction.unwrap();
                    assert_eq!(artifact.status, response_status, "{control:?}");
                    let staged = fs::read(&artifact.path).unwrap();
                    let lines = client.extraction_jsonl(job, &pointers);
                    compare_jsonl(&lines).await;
                    let lines = lines.unwrap();
                    assert_eq!(lines.status, response_status, "{control:?}");
                    assert_eq!(fs::read(&artifact.path).unwrap(), staged);
                    let sidecar = fs::read(&lines.receipt_path).unwrap();
                    assert!(
                        staged
                            .windows(sidecar.len() - 1)
                            .any(|window| window == &sidecar[..sidecar.len() - 1])
                    );
                    assert_eq!(
                        fs::read(&lines.path)
                            .unwrap()
                            .split_inclusive(|byte| *byte == b'\n')
                            .count(),
                        usize::from(control != Control::ExtractionEmpty)
                    );
                    let mut count = 2;
                    if control == Control::RawProjection {
                        let invalid = ["/~2".into()];
                        let extraction = client.extraction(job, &invalid);
                        assert!(matches!(extraction, Err(ClientError::InvalidTransfer(_))));
                        compare(&extraction).await;
                        let lines = client.extraction_jsonl(job, &invalid);
                        assert!(matches!(lines, Err(ClientError::InvalidTransfer(_))));
                        compare_jsonl(&lines).await;
                        assert_eq!(fs::read(&artifact.path).unwrap(), staged);
                        count += 2;
                    }
                    RAW_RESPONSE_SHADOW.with(|shadow| {
                        assert!(shadow.observation.borrow().is_none());
                        assert_eq!(
                            shadow.control.verdicts.take(),
                            vec![expected; count],
                            "{control:?}"
                        );
                    });
                },
            )
            .await;
        assert_eq!(jobs.load(job).unwrap(), record);
        assert_eq!(
            crate::raw_receiver::inspect_file(&response).unwrap(),
            original
        );
    }
}
