use super::*;
use crate::{
    direct::v3_query_shadow::{Runner, Verdict, replay_with},
    durable_export_open::{Admission, witness::capture},
    job::JobExecutionGuard,
    v2_job::V2JobRecord,
};
use healthmd_protocol::models as ios;
use serde_json::Value;
use std::path::PathBuf;

const ROOT: &str = "/synthetic/Archive/é";
const OTHER_ROOT: &str = "/synthetic/Archive/e\u{301}";

#[derive(Clone, Copy, Debug, PartialEq)]
enum Case {
    Fresh,
    Missing,
    Fraction,
    DifferentSecond,
    ChangedDestination,
    CachedWhileBusy,
    ChangedWhileCompleted,
    Busy,
    CompleteBeforeLease,
    ChangeBeforeLease,
    ChangeDestinationBeforeLease,
    RemoveBeforeLease,
    CorruptBeforeLease,
    CreateThenChange,
}

const CASES: [Case; 14] = [
    Case::Fresh,
    Case::Missing,
    Case::Fraction,
    Case::DifferentSecond,
    Case::ChangedDestination,
    Case::CachedWhileBusy,
    Case::ChangedWhileCompleted,
    Case::Busy,
    Case::CompleteBeforeLease,
    Case::ChangeBeforeLease,
    Case::ChangeDestinationBeforeLease,
    Case::RemoveBeforeLease,
    Case::CorruptBeforeLease,
    Case::CreateThenChange,
];

#[derive(Debug, PartialEq)]
enum Outcome {
    Execute(JobState),
    Cached,
    Missing,
    Changed,
    Busy,
    Corrupt,
}

fn check<R>(
    case: Case,
    record_path: PathBuf,
    save: impl Fn(JobState, bool, bool) + Clone + 'static,
    acquire: impl FnOnce() -> Result<JobExecutionGuard, ClientError>,
    open: impl FnOnce(bool) -> Result<Admission<R>, ClientError>,
    state: impl FnOnce(&R) -> JobState,
) -> Vec<(Value, Value)> {
    use Case::*;
    let completed = matches!(case, CachedWhileBusy | ChangedWhileCompleted);
    if !matches!(case, Fresh | Missing | CreateThenChange) {
        save(
            if completed {
                JobState::Completed
            } else {
                JobState::Paused
            },
            false,
            false,
        );
    }
    let held = matches!(case, Busy | CachedWhileBusy).then(|| acquire().unwrap());
    let initial = fs::read(&record_path).ok();
    let path = record_path.clone();
    let replacement = save.clone();
    let before_lease: Option<Box<dyn FnOnce()>> = match case {
        CompleteBeforeLease => Some(Box::new(move || {
            replacement(JobState::Completed, false, false)
        })),
        ChangeBeforeLease | CreateThenChange => {
            Some(Box::new(move || replacement(JobState::Paused, true, false)))
        }
        ChangeDestinationBeforeLease => {
            Some(Box::new(move || replacement(JobState::Paused, false, true)))
        }
        RemoveBeforeLease => Some(Box::new(move || fs::remove_file(path).unwrap())),
        CorruptBeforeLease => Some(Box::new(move || fs::write(path, b"{}").unwrap())),
        _ => None,
    };

    let (result, reads) = capture(before_lease, || {
        open(matches!(case, Fresh | CreateThenChange | RemoveBeforeLease))
    });
    let outcome = match result {
        Ok(Admission::Completed) => Outcome::Cached,
        Ok(Admission::Execute(_, record)) => Outcome::Execute(state(&record)),
        Err(ClientError::JobNotFound) => Outcome::Missing,
        Err(ClientError::InvalidTransfer(_)) => Outcome::Changed,
        Err(ClientError::JobBusy(_)) => Outcome::Busy,
        Err(ClientError::InvalidJob) => Outcome::Corrupt,
        Err(error) => panic!("unexpected synthetic admission error: {error:?}"),
    };
    let (expected, actions): (Outcome, &[&str]) = match case {
        Fresh => (Outcome::Execute(JobState::Queued), &["create", "execute"]),
        Missing => (Outcome::Missing, &["missing"]),
        Fraction => (Outcome::Execute(JobState::Paused), &["lease", "execute"]),
        DifferentSecond | ChangedWhileCompleted | ChangedDestination => {
            (Outcome::Changed, &["changed"])
        }
        CachedWhileBusy => (Outcome::Cached, &["cached"]),
        Busy => (Outcome::Busy, &["lease"]),
        CompleteBeforeLease => (Outcome::Cached, &["lease", "cached"]),
        ChangeBeforeLease | ChangeDestinationBeforeLease => {
            (Outcome::Changed, &["lease", "changed"])
        }
        RemoveBeforeLease => (Outcome::Missing, &["lease", "missing"]),
        CorruptBeforeLease => (Outcome::Corrupt, &["lease", "read_failed"]),
        CreateThenChange => (Outcome::Changed, &["create", "changed"]),
    };
    assert_eq!(outcome, expected, "{case:?}");
    assert!(
        reads
            .iter()
            .map(|(_, action)| action.as_str().unwrap())
            .eq(actions.iter().copied()),
        "{case:?}"
    );
    let finished = fs::read(&record_path).ok();
    match case {
        Fresh
        | CompleteBeforeLease
        | ChangeBeforeLease
        | ChangeDestinationBeforeLease
        | CreateThenChange => {
            assert!(finished.is_some());
            assert!(finished != initial);
        }
        RemoveBeforeLease => assert!(finished.is_none()),
        CorruptBeforeLease => assert_eq!(finished.as_deref(), Some(b"{}".as_slice())),
        _ => assert!(finished == initial),
    }
    drop(held);
    reads
}

fn check_v1(case: Case, layout: &StorageLayout, files: bool) -> Vec<(Value, Value)> {
    let store = JobStore::new(layout.clone()).unwrap();
    let id = Uuid::from_u128(0x11);
    let created_at = Utc::now().with_nanosecond(0).unwrap();
    let make = move |second: bool, changed_root: bool| ios::ExportRequest {
        protocol_version: 1,
        job_id: SwiftUuid(id),
        created_at: created_at + chrono::Duration::seconds(i64::from(second)),
        date_selection: ios::DateSelection::AllAvailable(Empty {}),
        settings_policy: ios::SettingsPolicy::RequestedDatesOnly,
        profile_reference: None,
        response_mode: if files {
            ios::ResponseMode::WriteFiles
        } else {
            ios::ResponseMode::RawJson
        },
        raw_profile: (!files).then_some(RawProfile::CanonicalSourceRecordsV1),
        canonical_selection: None,
        destination: files.then(|| ios::ExportDestination {
            root_path: if changed_root { OTHER_ROOT } else { ROOT }.into(),
        }),
    };
    let writer = store.clone();
    let save = move |state, second, changed_root| {
        let mut record = JobRecord::new(make(second, changed_root));
        record.state = state;
        writer.save(&record).unwrap();
    };
    let mut request = make(
        matches!(case, Case::DifferentSecond | Case::ChangedWhileCompleted),
        case == Case::ChangedDestination,
    );
    request.created_at = request.created_at.with_nanosecond(123_456_789).unwrap();
    check(
        case,
        layout.jobs_dir().join(id.to_string()).join("record.json"),
        save,
        || store.acquire_execution(id),
        |create| store.open_for_export(&request, create),
        |record| record.state,
    )
}

fn check_v2(case: Case, layout: &StorageLayout, files: bool) -> Vec<(Value, Value)> {
    let store = V2JobStore::new(layout.clone()).unwrap();
    let id = Uuid::from_u128(0x22);
    let created_at = Utc::now().with_nanosecond(0).unwrap();
    let make = move |second: bool| {
        let created_at = created_at + chrono::Duration::seconds(i64::from(second));
        v2::ExportRequest {
            job_id: id,
            created_at,
            expires_at: created_at
                + chrono::Duration::seconds(healthmd_protocol::JOB_LIFETIME_SECONDS),
            source_installation_id: Uuid::from_u128(0x33),
            date_selection: v2::DateSelection::AllAvailable,
            product: if files {
                v2::ExportProduct::GeneratedFilesV1 {
                    settings_policy: v2::SettingsPolicy::RequestedScope,
                    profile_reference: None,
                }
            } else {
                v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
                    provider_id: "health_connect".into(),
                    format: v2::RawSnapshotFormat::Json,
                    scope: v2::RawSnapshotScope::AllAuthorizedSupportedData,
                    include_exercise_routes: false,
                }
            },
            destination: files.then(|| v2::DestinationBinding {
                binding_sha256: "a".repeat(64),
                display_name: "Archive".into(),
            }),
        }
    };
    let writer = store.clone();
    let save = move |state, second, changed_root| {
        let mut record = V2JobRecord::new(
            make(second),
            files.then(|| if changed_root { OTHER_ROOT } else { ROOT }.into()),
        );
        record.state = state;
        writer.save(&record).unwrap();
    };
    let mut request = make(matches!(
        case,
        Case::DifferentSecond | Case::ChangedWhileCompleted
    ));
    request.created_at = request.created_at.with_nanosecond(987_654_321).unwrap();
    request.expires_at = request.expires_at.with_nanosecond(987_654_321).unwrap();
    let destination = files.then_some(if case == Case::ChangedDestination {
        OTHER_ROOT
    } else {
        ROOT
    });
    check(
        case,
        layout
            .v2_jobs_dir()
            .join(id.to_string())
            .join("record.json"),
        save,
        || store.acquire_execution(id),
        |create| store.open_for_export(&request, destination, create),
        |record| record.state,
    )
}

fn traces() -> Vec<(String, Vec<Value>, Vec<Value>)> {
    let mut groups = Vec::new();
    for version in [1, 2] {
        for files in [false, true] {
            let mut reads = Vec::new();
            let mut actions = Vec::new();
            for case in CASES {
                if !files
                    && matches!(
                        case,
                        Case::ChangedDestination | Case::ChangeDestinationBeforeLease
                    )
                {
                    continue;
                }
                let temporary = TempDir::new().unwrap();
                let layout = StorageLayout {
                    root: temporary.path().join("state"),
                };
                let events = if version == 1 {
                    check_v1(case, &layout, files)
                } else {
                    check_v2(case, &layout, files)
                };
                for (read, action) in events {
                    reads.push(read);
                    actions.push(action);
                }
            }
            groups.push((
                format!("v{version}/{}", if files { "files" } else { "raw" }),
                reads,
                actions,
            ));
        }
    }
    groups
}

#[test]
fn native_durable_export_reopens_validate_after_the_lease() {
    let rows = traces();
    assert_eq!(
        rows.iter().map(|(_, reads, _)| reads.len()).sum::<usize>(),
        82
    );
    if let Some(path) = env::var_os("HEALTHMD_TEST_DURABLE_EXPORT_OPEN_ORACLE") {
        let corpus: Vec<_> = rows
            .into_iter()
            .map(|(name, reads, actions)| json!({"name":name,"reads":reads,"actions":actions}))
            .collect();
        fs::write(path, serde_json::to_vec_pretty(&corpus).unwrap()).unwrap();
    }
}

async fn compare(runner: Option<Runner>, expected: Verdict) {
    let runner = runner.map(Arc::new);
    for (name, reads, actions) in traces() {
        let frame = json!({"version":1,"role":"direct_durable_export_open_compare","reads":reads});
        let verdict = replay_with(runner.clone(), vec![frame], json!({"actions":actions})).await;
        assert_eq!(verdict, expected, "{name}");
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires the sealed synthetic durable export reopen preview"]
async fn sealed_native_durable_export_reopen_preserves_fallback() {
    let bundle = PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let pin = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &pin).unwrap();
    compare(Some(runner), Verdict::Matched).await;
    let refused = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(refused, Err(ClientError::UnexpectedMessage)));
    compare(None, Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and synthetic durable export jobs"]
async fn windows_native_durable_export_reopen_preserves_fallback() {
    let slot = PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let pin = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (pin, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        compare(Some(runner), expected).await;
    }
}
