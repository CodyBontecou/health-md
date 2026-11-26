use super::*;
use crate::direct::{
    v1_job_admission_shadow::JOB_ADMISSION_SHADOW,
    v3_query_shadow::{ControlShadow, Runner, Verdict},
};
use std::{cell::RefCell, path::PathBuf};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Outcome {
    State,
    WrongDevice,
    Unbound,
    ExecutionWindow,
    Pending,
    Success,
}

async fn check_jobs(runner: Option<Runner>, expected: Verdict) {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let destination = temporary.path().join("vault");
    fs::create_dir(&destination).unwrap();
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    let crossed = Some(Uuid::nil());
    let source = Some(trust.installation_id.0);
    JOB_ADMISSION_SHADOW
        .scope(
            ControlShadow {
                runner: runner.map(Arc::new),
                verdicts: RefCell::new(Vec::new()),
            },
            async {
                for files in [false, true] {
                    let (request, _) =
                        rebound_history_acceptance_fixture(&client, &trust, files, &destination);
                    for (state, bound, marker, requested, cancel, outcome) in [
                        (JobState::Paused, true, false, None, false, Outcome::ExecutionWindow),
                        (JobState::AwaitingPeerAcknowledgement, true, false, source, false, Outcome::ExecutionWindow),
                        (JobState::Queued, false, false, None, false, Outcome::ExecutionWindow),
                        (JobState::Queued, false, false, source, false, Outcome::WrongDevice),
                        (JobState::Paused, true, false, crossed, false, Outcome::WrongDevice),
                        (JobState::Paused, true, true, crossed, false, Outcome::State),
                        (JobState::CancellationPending, true, false, source, false, Outcome::State),
                        (JobState::Failed, true, false, source, false, Outcome::State),
                        (JobState::Cancelled, false, false, crossed, false, Outcome::State),
                        (JobState::Completed, true, true, source, false, Outcome::State),
                        (JobState::Completed, true, false, crossed, false, Outcome::WrongDevice),
                        (JobState::Paused, false, false, crossed, true, Outcome::Unbound),
                        (JobState::Paused, true, false, crossed, true, Outcome::WrongDevice),
                        (JobState::Completed, false, false, crossed, true, Outcome::State),
                        (JobState::Failed, true, false, source, true, Outcome::State),
                        (JobState::Cancelled, false, false, crossed, true, Outcome::Success),
                        (JobState::Paused, true, false, None, true, Outcome::Pending),
                        (JobState::CancellationPending, true, true, source, true, Outcome::Pending),
                    ] {
                        let id = Uuid::new_v4();
                        let mut request = request.clone();
                        request.job_id = SwiftUuid(id);
                        let mut record = JobRecord::new(request);
                        record.state = state;
                        record.peer_binding = bound.then_some(PeerBinding {
                            source_installation_id: trust.installation_id,
                            destination_installation_id: client.identity.installation_id,
                        });
                        jobs.save(&record).unwrap();
                        if marker {
                            jobs.request_cancellation(id).unwrap();
                        }
                        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
                        let port = listener.local_addr().unwrap().port();
                        SYNTHETIC_RESUME_LISTENER
                            .scope(RefCell::new(Some(listener)), async {
                                let result = if cancel {
                                    client.cancel_job(id, requested, port, Duration::ZERO).await
                                } else if files {
                                    client.resume_files(id, requested, port, Duration::MAX).await.map(|_| ())
                                } else {
                                    client.resume_raw(id, requested, port, Duration::MAX).await.map(|_| ())
                                };
                                match outcome {
                                    Outcome::State => assert!(
                                        matches!(result, Err(ClientError::JobNotResumable(job, ref reason))
                                            if job == id && *reason == format!("{state:?}").to_lowercase()),
                                        "{state:?} {result:?}"
                                    ),
                                    Outcome::WrongDevice => assert!(
                                        matches!(result, Err(ClientError::DeviceNotPaired(device)) if Some(device) == requested),
                                        "{result:?}"
                                    ),
                                    Outcome::Unbound => assert!(
                                        matches!(result, Err(ClientError::JobNotResumable(job, ref reason)) if job == id && reason == "unbound"),
                                        "{result:?}"
                                    ),
                                    Outcome::ExecutionWindow => assert!(matches!(result, Err(ClientError::JobExpired)), "{result:?}"),
                                    Outcome::Pending => assert!(matches!(result, Err(ClientError::CancellationPending(job)) if job == id), "{result:?}"),
                                    Outcome::Success => result.unwrap(),
                                }
                                let pending = outcome == Outcome::Pending;
                                assert_eq!(SYNTHETIC_RESUME_LISTENER.with(|slot| slot.borrow().is_none()), pending);
                                assert_eq!(jobs.cancellation_requested(id), marker || pending);
                                let retained = jobs.load(id).unwrap();
                                if pending {
                                    assert_eq!(retained.state, JobState::CancellationPending);
                                    assert_eq!(retained.request, record.request);
                                    assert_eq!(retained.peer_binding, record.peer_binding);
                                } else {
                                    assert_eq!(retained, record);
                                }
                                JOB_ADMISSION_SHADOW.with(|shadow| assert_eq!(shadow.verdicts.take(), [expected]));
                            })
                            .await;
                    }
                    let id = Uuid::new_v4();
                    for error in [ClientError::JobNotFound, ClientError::InvalidJob] {
                        if matches!(error, ClientError::InvalidJob) {
                            let directory = client.layout.jobs_dir().join(id.to_string());
                            fs::create_dir(&directory).unwrap();
                            fs::write(directory.join("record.json"), b"{}").unwrap();
                        }
                        let timeout = Duration::ZERO;
                        let resume = if files {
                            client.resume_files(id, source, 0, timeout).await.map(|_| ())
                        } else {
                            client.resume_raw(id, source, 0, timeout).await.map(|_| ())
                        };
                        for result in [resume, client.cancel_job(id, source, 0, timeout).await] {
                            assert_eq!(
                                std::mem::discriminant(&result.unwrap_err()),
                                std::mem::discriminant(&error)
                            );
                        }
                        assert!(!jobs.cancellation_requested(id));
                        JOB_ADMISSION_SHADOW.with(|shadow| assert!(shadow.verdicts.borrow().is_empty()));
                    }
                }
            },
        )
        .await;
}

#[tokio::test]
async fn native_v1_job_admission_preserves_durable_guards() {
    check_jobs(None, Verdict::Unavailable).await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires the sealed synthetic job admission preview"]
async fn sealed_native_v1_job_admission_preserves_fallback() {
    let bundle = PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let pin = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &pin).unwrap();
    check_jobs(Some(runner), Verdict::Matched).await;
    let refused = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(refused, Err(ClientError::UnexpectedMessage)));
    check_jobs(None, Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and synthetic jobs"]
async fn windows_native_v1_job_admission_preserves_fallback() {
    let slot = PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let pin = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (pin, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        check_jobs(Some(runner), expected).await;
    }
}
