use super::*;
use crate::direct::v1_terminal_control_shadow::TERMINAL_CONTROL_SHADOW;

async fn assert_standalone_cancel_guard(
    client: &DirectClient<MemoryCredentials>,
    trust: &FakeMobileTrust,
) {
    let job_id = Uuid::new_v4();
    let mut record = JobRecord::new(ios::ExportRequest {
        protocol_version: 1,
        job_id: SwiftUuid(job_id),
        created_at: Utc::now().with_nanosecond(0).unwrap(),
        date_selection: ios::DateSelection::AllAvailable(Empty {}),
        settings_policy: ios::SettingsPolicy::RequestedDatesOnly,
        profile_reference: None,
        response_mode: ios::ResponseMode::RawJson,
        raw_profile: Some(RawProfile::CanonicalSourceRecordsV1),
        canonical_selection: None,
        destination: None,
    });
    record.state = JobState::Paused;
    record.peer_binding = Some(PeerBinding {
        source_installation_id: trust.installation_id,
        destination_installation_id: client.identity.installation_id,
    });
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    jobs.save(&record).unwrap();
    let crossed =
        deliver_synthetic_legacy_cancellation(client, &jobs, trust, job_id, Some(Uuid::nil()))
            .await;
    assert!(matches!(crossed, Err(ClientError::CancellationPending(id)) if id == job_id));
    assert!(jobs.cancellation_requested(job_id));
    assert_eq!(
        jobs.load(job_id).unwrap().state,
        JobState::CancellationPending
    );
    deliver_synthetic_legacy_cancellation(client, &jobs, trust, job_id, Some(job_id))
        .await
        .unwrap();
    assert!(!jobs.cancellation_requested(job_id));
    assert_eq!(jobs.load(job_id).unwrap().state, JobState::Cancelled);
}

async fn assert_terminal_controls(runner: Option<v3_query_shadow::Runner>, expected: Verdict) {
    TERMINAL_CONTROL_SHADOW
        .scope(
            ControlShadow {
                runner: runner.map(Arc::new),
                verdicts: std::cell::RefCell::new(Vec::new()),
            },
            async {
                let temporary = TempDir::new().unwrap();
                let client = test_client(&temporary);
                let trust = pair_fake_ios(&client).await;
                let destination = temporary.path().join("vault");
                fs::create_dir(&destination).unwrap();
                for file in [false, true] {
                    for (control, count) in [
                        (Control::EarlyCompletion, 3),
                        (Control::CrossedCompletion, 1),
                        (Control::LateCancelAcknowledgement, 1),
                        (Control::LateBinary, 1),
                        (Control::RetryFinalization, 3),
                        (Control::ExportCancelAcknowledgements, 2),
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
                        TERMINAL_CONTROL_SHADOW.with(|shadow| {
                            assert_eq!(
                                shadow.verdicts.take(),
                                vec![expected; count],
                                "{file} {control:?}"
                            );
                        });
                    }
                }
                assert_standalone_cancel_guard(&client, &trust).await;
                TERMINAL_CONTROL_SHADOW
                    .with(|shadow| assert_eq!(shadow.verdicts.take(), vec![expected; 2]));
            },
        )
        .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed Direct v1 terminal-control bundle"]
async fn sealed_native_v1_terminal_control_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_terminal_controls(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_terminal_controls(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows x64 preview slot"]
async fn windows_native_v1_terminal_control_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_terminal_controls(Some(runner), expected).await;
    }
}
