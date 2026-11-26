use super::*;
use crate::v2_job::V2JobRecord;
use chrono::Timelike as _;
use session_binding::{admit_new, admit_reopen, witness::capture};
use tempfile::TempDir;
use tests::{
    GeneratedFileProjectionRunner, android_raw_snapshot_transfer_is_durable_and_validated,
    check_generated_file_transfer,
};

type Trace = Vec<(Value, Value)>;

fn seed() -> ReceiverJournal {
    let (_, mut saved) = manifest_admission_tests::seed();
    saved.request.created_at = saved.request.created_at.with_nanosecond(0).unwrap();
    saved.request.expires_at = saved.request.expires_at.with_nanosecond(0).unwrap();
    saved.accepted.accepted_at = saved.accepted.accepted_at.with_nanosecond(0).unwrap();
    saved.session.created_at = saved.session.created_at.with_nanosecond(0).unwrap();
    saved
}

fn initial_matrix() -> Trace {
    let (_, trace) = capture(|| {
        let mut saved = seed();
        let altered = Uuid::from_u128(0xab);
        for change in [
            "exact",
            "no_scope",
            "upper",
            "below",
            "above",
            "u64",
            "accepted_job",
            "session_job",
            "source",
            "peer_source",
            "peer_destination",
            "accepted_product",
            "accepted_hash",
            "session_hash",
            "changed_request",
            "raw_scoped",
            "raw",
        ] {
            let (mut request, mut accepted, mut session) = (
                saved.request.clone(),
                saved.accepted.clone(),
                saved.session.clone(),
            );
            let mut scope = Some(1);
            match change {
                "exact" => (),
                "no_scope" => scope = None,
                "upper" => session.partition_target_bytes = 64 * 1024 * 1024,
                "below" => session.partition_target_bytes -= 1,
                "above" => session.partition_target_bytes = 64 * 1024 * 1024 + 1,
                "u64" => session.partition_target_bytes = u64::MAX,
                "accepted_job" => accepted.job_id = altered,
                "session_job" => session.job_id = altered,
                "source" => request.source_installation_id = altered,
                "peer_source" => session.peer_binding.source_installation_id = altered,
                "peer_destination" => session.peer_binding.destination_installation_id = altered,
                "accepted_product" => accepted.product_id = ProductId::AndroidDailyRecordsV1,
                "accepted_hash" => accepted.request_fingerprint.clear(),
                "session_hash" => session.request_fingerprint = "0".repeat(64),
                "changed_request" => request.date_selection = v2::DateSelection::AllAvailable,
                "raw_scoped" | "raw" => {
                    request.product = v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
                        provider_id: "health_connect".into(),
                        format: v2::RawSnapshotFormat::Json,
                        scope: v2::RawSnapshotScope::AllAuthorizedSupportedData,
                        include_exercise_routes: false,
                    };
                    request.destination = None;
                    accepted.product_id = request.product.product_id();
                    accepted.request_fingerprint = v2::request_fingerprint(&request).unwrap();
                    session
                        .request_fingerprint
                        .clone_from(&accepted.request_fingerprint);
                    if change == "raw" {
                        scope = None;
                    }
                }
                _ => unreachable!(),
            }
            let result = admit_new(scope, &request, &accepted, &session);
            match change {
                "exact" | "no_scope" | "upper" | "raw" => {
                    assert!(result.is_ok(), "{change}: {result:?}")
                }
                "raw_scoped" => assert!(matches!(result, Err(ClientError::InvalidTransfer(reason))
                    if reason == "scoped note negotiation requires generated files")),
                _ => assert!(
                    matches!(result, Err(ClientError::InvalidTransfer(reason))
                    if reason == "v2 request, acceptance, and session do not agree"),
                    "{change}"
                ),
            }
        }
        // A fresh handshake does not turn a same-second fraction into a new request fingerprint.
        saved.request.created_at = saved
            .request
            .created_at
            .with_nanosecond(999_999_999)
            .unwrap();
        admit_new(Some(1), &saved.request, &saved.accepted, &saved.session).unwrap();
    });
    trace
}

fn reopen_matrix() -> Trace {
    let (_, trace) = capture(|| {
        for change in [
            "scoped_exact",
            "unscoped_exact",
            "no_upgrade_scope",
            "upgrade_legacy",
            "upgrade_scoped",
            "downgrade_pin",
            "request_nanos",
            "expires_nanos",
            "acceptance_nanos",
            "session_nanos",
            "destination_binding",
            "acceptance_range",
            "session_id",
        ] {
            let mut saved = seed();
            let mut scope = Some(1);
            let (mut request, mut accepted, mut session) = (
                saved.request.clone(),
                saved.accepted.clone(),
                saved.session.clone(),
            );
            saved.version = JOURNAL_VERSION + 1;
            match change {
                "scoped_exact" => (),
                "unscoped_exact" => {
                    saved.scoped_daily_note_version = None;
                    saved.version = JOURNAL_VERSION;
                    scope = None;
                }
                "no_upgrade_scope" => {
                    saved.scoped_daily_note_version = None;
                    saved.version = JOURNAL_VERSION;
                }
                "upgrade_legacy" => {
                    saved.scoped_daily_note_version = None;
                    saved.version = LEGACY_JOURNAL_VERSION;
                }
                "upgrade_scoped" => saved.version = JOURNAL_VERSION,
                "downgrade_pin" => scope = None,
                "request_nanos" => {
                    request.created_at = request.created_at.with_nanosecond(37).unwrap()
                }
                "expires_nanos" => {
                    request.expires_at = request.expires_at.with_nanosecond(39).unwrap()
                }
                "acceptance_nanos" => {
                    accepted.accepted_at = accepted.accepted_at.with_nanosecond(41).unwrap()
                }
                "session_nanos" => {
                    session.created_at = session.created_at.with_nanosecond(43).unwrap()
                }
                "destination_binding" => {
                    request.destination.as_mut().unwrap().binding_sha256 = "f".repeat(64)
                }
                "acceptance_range" => accepted.resolved_range.end_date = "2028-03-02".into(),
                "session_id" => session.session_id = Uuid::from_u128(0xb1),
                _ => unreachable!(),
            }
            let result = admit_reopen(scope, &request, &accepted, &session, &saved);
            match change {
                "scoped_exact" | "upgrade_scoped" => assert_eq!(result.unwrap(), 4),
                "unscoped_exact" | "no_upgrade_scope" | "upgrade_legacy" => {
                    assert_eq!(result.unwrap(), 3)
                }
                _ => assert!(
                    matches!(result, Err(ClientError::InvalidTransfer(reason))
                    if reason == "durable v2 transfer session changed"),
                    "{change}"
                ),
            }
        }
    });
    trace
}

fn retained_controls() {
    let temp = TempDir::new().unwrap();
    let layout = StorageLayout {
        root: temp.path().join("state"),
    };
    let jobs = V2JobStore::new(layout.clone()).unwrap();
    for scope in [None, Some(1)] {
        let mut saved = seed();
        let id = Uuid::new_v4();
        saved.request.job_id = id;
        let fingerprint = v2::request_fingerprint(&saved.request).unwrap();
        saved.accepted.job_id = id;
        saved.accepted.request_fingerprint.clone_from(&fingerprint);
        saved.session.job_id = id;
        saved.session.request_fingerprint = fingerprint;
        let (request, accepted, session) = (saved.request, saved.accepted, saved.session);
        let destination = temp.path().join("vault");
        let mut record =
            V2JobRecord::new(request.clone(), Some(destination.to_string_lossy().into()));
        record.state = JobState::AwaitingPeerAcknowledgement;
        jobs.save(&record).unwrap();
        let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        receiver.configure_scoped_daily_notes(scope).unwrap();
        let fresh = receiver
            .session_admission_facts(&request, &accepted, &session)
            .unwrap();
        assert!(fresh["retained"].is_null());
        assert!(
            !layout
                .v2_artifact_spools_dir()
                .join(id.to_string())
                .exists()
        );
        receiver
            .prepare(request.clone(), accepted.clone(), session.clone())
            .unwrap();
        let directory = receiver.session_directory(id).unwrap();
        let journal_path = directory.join("receiver-journal.json");
        let pending = directory.join("pending.partition");
        fs::write(&pending, b"synthetic").unwrap();
        let journal_before = fs::read(&journal_path).unwrap();
        let job_before = jobs.load(id).unwrap();
        let facts = receiver
            .session_admission_facts(&request, &accepted, &session)
            .unwrap();
        assert_eq!(
            facts["retained"]["candidate"],
            facts["retained"]["saved"]["exact"]
        );
        assert_eq!(
            facts["retained"]["candidate"]["request"],
            session.request_fingerprint
        );
        #[cfg(unix)]
        {
            let held = directory.join("synthetic-retained.json");
            fs::rename(&journal_path, &held).unwrap();
            std::os::unix::fs::symlink(&held, &journal_path).unwrap();
            assert!(matches!(
                receiver.session_admission_facts(&request, &accepted, &session),
                Err(ClientError::InvalidTransfer(reason)) if reason == "v2 session comparison path is unsafe"
            ));
            fs::remove_file(&journal_path).unwrap();
            fs::rename(held, &journal_path).unwrap();
        }
        let mut crossed = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        crossed.configure_scoped_daily_notes(scope).unwrap();
        let mut changed = session.clone();
        changed.created_at = changed.created_at.with_nanosecond(13).unwrap();
        assert!(
            matches!(crossed.prepare(request.clone(), accepted.clone(), changed),
            Err(ClientError::InvalidTransfer(reason)) if reason == "durable v2 transfer session changed")
        );
        assert_eq!(fs::read(&journal_path).unwrap(), journal_before);
        assert_eq!(fs::read(&pending).unwrap(), b"synthetic");
        assert_eq!(jobs.load(id).unwrap(), job_before);

        if scope.is_some() {
            let mut downgraded = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
            assert!(
                matches!(downgraded.prepare(request.clone(), accepted.clone(), session.clone()),
                Err(ClientError::InvalidTransfer(reason)) if reason == "durable v2 transfer session changed")
            );
            assert_eq!(fs::read(&journal_path).unwrap(), journal_before);
            assert!(pending.exists());
        } else {
            let mut legacy = load_journal(&journal_path).unwrap();
            legacy.version = LEGACY_JOURNAL_VERSION;
            save_journal(&layout, &legacy).unwrap();
        }
        let mut reopened = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        reopened.configure_scoped_daily_notes(Some(1)).unwrap();
        reopened.prepare(request, accepted, session).unwrap();
        let persisted = load_journal(&journal_path).unwrap();
        assert_eq!(persisted.scoped_daily_note_version, scope);
        assert_eq!(persisted.version, session_binding::journal_version(scope));
        assert_eq!(jobs.load(id).unwrap(), job_before);
        assert!(!pending.exists());
    }
}

fn live() -> Trace {
    let (_, trace) = capture(|| {
        retained_controls();
        check_generated_file_transfer(false, crate::test_support::NoteCase::Legacy).unwrap();
        android_raw_snapshot_transfer_is_durable_and_validated();
    });
    trace
}

fn frame(trace: Trace) -> (Value, Value) {
    let (checks, actions): (Vec<_>, Vec<_>) = trace.into_iter().unzip();
    (
        json!({"version":1,"role":"direct_v2_session_binding_compare","checks":checks}),
        json!({"actions":actions}),
    )
}

#[test]
fn native_v2_session_binding_preserves_exact_reopen_policy() {
    let rows = [
        ("initial", initial_matrix()),
        ("reopen", reopen_matrix()),
        ("receiver", live()),
    ];
    assert_eq!(rows[0].1.len(), 18);
    assert_eq!(rows[1].1.len(), 13);
    assert!(rows[2].1.len() >= 16 && rows[2].1.len() <= 64);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V2_SESSION_BINDING_ORACLE") {
        let rows: Vec<_> = rows
            .into_iter()
            .map(|(name, trace)| {
                let (frame, expected) = frame(trace);
                json!({"name":name,"frame":frame,"expected":expected})
            })
            .collect();
        fs::write(path, serde_json::to_vec_pretty(&rows).unwrap()).unwrap();
    }
}

async fn compare(runner: &GeneratedFileProjectionRunner, matched: bool) {
    for trace in [initial_matrix(), reopen_matrix(), live()] {
        let (input, expected) = frame(trace);
        let response = runner
            .replay_synthetic_direct_control_frames(
                vec![input],
                tokio::time::Instant::now() + std::time::Duration::from_secs(30),
            )
            .await;
        if matched {
            assert_eq!(response.unwrap(), expected);
        } else {
            assert!(response.is_err());
        }
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed synthetic v2 session witness"]
async fn sealed_native_v2_session_binding_preserves_fallback() {
    let bundle = PathBuf::from(std::env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let pin = std::env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &pin).unwrap();
    compare(&runner, true).await;
    assert!(matches!(
        GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &"0".repeat(64)),
        Err(ClientError::UnexpectedMessage),
    ));
    assert!(live().len() >= 16);
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires an installed protected Windows v2 session witness"]
async fn windows_native_v2_session_binding_preserves_fallback() {
    let slot = PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let pin = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, matched) in [(pin, true), ("0".repeat(64), false)] {
        let runner =
            GeneratedFileProjectionRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        compare(&runner, matched).await;
    }
}
