use std::{
    cell::Cell,
    io::Write as _,
    path::{Path, PathBuf},
};

use healthmd_protocol::transfer::sha256_hex;
use serde_json::Value;
use tokio::net::TcpSocket;

use super::{installed_preview_rollback::PreviewRollback, *};
use crate::{
    direct::android_runner::{
        SYNTHETIC_ACCEPTED_GENERATED_COMPARISONS, SYNTHETIC_ACCEPTED_SCOPED_STAGES,
        SYNTHETIC_CROSSED_GENERATED_PRECOMMIT, SYNTHETIC_CROSSED_SCOPED_STAGE,
        SYNTHETIC_FINALIZATION_INVENTORY_READS, SYNTHETIC_GENERATED_COMMIT_COUNTS,
    },
    v2_receiver::SYNTHETIC_GENERATED_FILE_CUT,
};

const SOURCE: Uuid = Uuid::from_u128(0xf0000000_0000_4000_8000_000000000001);
const JOB: Uuid = Uuid::from_u128(0xf0000000_0000_4000_8000_000000000003);
const MARKDOWN: &str = "health/2026-03-15.md";
const SCOPED_NOTE: &str = "Daily/2026-03-15.md";
const ORIGINAL: &[u8] = b"existing synthetic note";
const SENTINEL: &[u8] = b"synthetic sibling sentinel";
const OWNER_EDIT: &[u8] = b"synthetic edit by destination owner";

enum RecoveryScenario {
    Native,
    OwnerEdit,
    PrivateTransfer,
    PrivateOwnerEdit,
    PrivateRollback(PreviewRollback),
    PrivatePrecommitRefusal,
    PrivateMissingParentRefusal,
    PrivateScopedStageRefusal(ScopedFixture),
}

#[derive(Clone, Copy)]
enum ScopedFixture {
    Frozen,
    Analytical,
    WakeDate,
}

struct ScopedNoteFixture {
    policy: healthmd_protocol::notes::ScopedDailyNotePolicy,
    path: &'static str,
    patch: String,
    companion: Option<(&'static str, &'static [u8])>,
}
#[tokio::test]
#[ignore = "requires the pinned signed synthetic Android sender and private desktop preview"]
async fn installed_android_generated_sender_resumes_after_install_before_journal_commit() {
    check_installed_generated_recovery(RecoveryScenario::Native).await;
}

#[tokio::test]
#[ignore = "requires the pinned signed synthetic Android sender and private desktop preview"]
async fn installed_android_generated_sender_preserves_owner_edit_and_remains_retryable() {
    check_installed_generated_recovery(RecoveryScenario::OwnerEdit).await;
}

#[tokio::test]
#[ignore = "requires the pinned signed synthetic Android sender and sealed live TypeScript receiver"]
async fn installed_android_generated_sender_recovers_through_live_typescript_receiver() {
    Box::pin(check_installed_generated_recovery(
        RecoveryScenario::PrivateTransfer,
    ))
    .await;
}

#[tokio::test]
#[ignore = "requires the pinned signed synthetic Android sender and sealed live TypeScript receiver"]
async fn installed_android_generated_sender_preserves_owner_edit_through_live_typescript_receiver()
{
    Box::pin(check_installed_generated_recovery(
        RecoveryScenario::PrivateOwnerEdit,
    ))
    .await;
}

#[tokio::test]
#[ignore = "requires the pinned signed synthetic Android sender and two installed preview slots"]
async fn installed_android_generated_sender_resumes_after_preview_rollback() {
    Box::pin(check_installed_generated_recovery(
        RecoveryScenario::PrivateRollback(PreviewRollback::read(
            "HEALTHMD_INSTALLED_ANDROID_GENERATED_ROLLBACK",
        )),
    ))
    .await;
}

#[tokio::test]
#[ignore = "requires the signed synthetic Android sender, compared candidate, and legacy preview slot"]
async fn installed_android_generated_sender_rolls_back_after_compared_install() {
    SYNTHETIC_ACCEPTED_GENERATED_COMPARISONS
        .scope(Cell::new(0), async {
            Box::pin(check_installed_generated_recovery(
                RecoveryScenario::PrivateRollback(PreviewRollback::read(
                    "HEALTHMD_INSTALLED_ANDROID_GENERATED_ROLLBACK",
                )),
            ))
            .await;
            assert_eq!(SYNTHETIC_ACCEPTED_GENERATED_COMPARISONS.with(Cell::get), 1);
        })
        .await;
}

#[tokio::test]
#[ignore = "requires the pinned signed synthetic Android sender and sealed live TypeScript receiver"]
async fn installed_android_generated_sender_retries_after_precommit_refusal() {
    Box::pin(check_installed_generated_recovery(
        RecoveryScenario::PrivatePrecommitRefusal,
    ))
    .await;
}

#[tokio::test]
#[ignore = "requires the signed synthetic Android sender and sealed live TypeScript receiver"]
async fn installed_android_generated_sender_leaves_missing_parent_absent_until_retry() {
    Box::pin(check_installed_generated_recovery(
        RecoveryScenario::PrivateMissingParentRefusal,
    ))
    .await;
}

#[tokio::test]
#[ignore = "requires the pinned signed synthetic Android scoped-note sender and sealed preview"]
async fn installed_android_scoped_sender_retries_after_stage_refusal() {
    Box::pin(check_installed_scoped_recovery(ScopedFixture::Frozen)).await;
}

#[tokio::test]
#[ignore = "requires the pinned signed synthetic Android analytical-v5 scoped-note sender and sealed preview"]
async fn installed_android_analytical_scoped_sender_retries_after_stage_refusal() {
    Box::pin(check_installed_scoped_recovery(ScopedFixture::Analytical)).await;
}

#[tokio::test]
#[ignore = "requires the pinned signed synthetic Android sleep-v6 sender and sealed preview"]
async fn installed_android_wake_date_scoped_sender_retries_after_stage_refusal() {
    Box::pin(check_installed_scoped_recovery(ScopedFixture::WakeDate)).await;
}

async fn check_installed_scoped_recovery(fixture: ScopedFixture) {
    SYNTHETIC_ACCEPTED_SCOPED_STAGES
        .scope(Cell::new(0), async {
            Box::pin(check_installed_generated_recovery(
                RecoveryScenario::PrivateScopedStageRefusal(fixture),
            ))
            .await;
            assert_eq!(SYNTHETIC_ACCEPTED_SCOPED_STAGES.with(Cell::get), 1);
        })
        .await;
}

#[allow(clippy::too_many_lines)]
async fn check_installed_generated_recovery(scenario: RecoveryScenario) {
    let root =
        PathBuf::from(std::env::var_os("HEALTHMD_INSTALLED_ANDROID_GENERATED_ROOT").unwrap());
    assert!(root.is_absolute() && root.canonicalize().unwrap() == root);
    assert!(fs::read_dir(&root).unwrap().next().is_none());
    let code = std::env::var("HEALTHMD_INSTALLED_ANDROID_GENERATED_CODE").unwrap();
    assert!(code.len() == 20 && code.bytes().all(|byte| byte.is_ascii_digit()));
    let scoped_fixture = match scenario {
        RecoveryScenario::PrivateScopedStageRefusal(fixture) => Some(fixture),
        _ => None,
    };
    let scoped = scoped_fixture.is_some();
    let missing_parent =
        scoped || matches!(scenario, RecoveryScenario::PrivateMissingParentRefusal);
    let original_note = (!missing_parent).then_some(ORIGINAL);
    let scoped_patch = scoped_fixture.map(scoped_note_fixture);
    let expected = if let Some(fixture) = &scoped_patch {
        let rendered =
            crate::markdown::merge_personal_note_for_policy("", &fixture.patch, &fixture.policy)
                .unwrap();
        let mut files =
            std::collections::BTreeMap::from([(fixture.path.into(), rendered.into_bytes())]);
        if let Some((path, bytes)) = fixture.companion {
            files.insert(path.into(), bytes.to_vec());
        }
        files
    } else {
        generated_files(original_note)
    };
    let bytes = scoped_patch.as_ref().map_or(378, |fixture| {
        (fixture.patch.len() + fixture.companion.map_or(0, |(_, bytes)| bytes.len())) as u64
    });
    let day = scoped_patch
        .as_ref()
        .map_or("2026-03-15", |fixture| fixture.policy.owner_date.as_str());
    let rollback = match &scenario {
        RecoveryScenario::PrivateRollback(rollback) => Some(rollback),
        _ => None,
    };
    let candidate_runner = || {
        rollback.map_or_else(private_direct_test_runner, |rollback| {
            rollback.runner(&rollback.candidate)
        })
    };
    let runner = candidate_runner();
    let precommit_refusal =
        missing_parent || matches!(scenario, RecoveryScenario::PrivatePrecommitRefusal);
    let drive_transfer = matches!(
        scenario,
        RecoveryScenario::PrivateTransfer
            | RecoveryScenario::PrivateOwnerEdit
            | RecoveryScenario::PrivateRollback(_)
            | RecoveryScenario::PrivatePrecommitRefusal
            | RecoveryScenario::PrivateMissingParentRefusal
            | RecoveryScenario::PrivateScopedStageRefusal(_)
    );
    let temporary = TempDir::new_in(&root).unwrap();
    let credentials = MemoryCredentials::default();
    let client = test_client_with_credentials(&temporary, credentials.clone());
    let vault = temporary.path().join("vault");
    fs::create_dir(&vault).unwrap();
    if let Some(original_note) = original_note {
        fs::create_dir(vault.join("health")).unwrap();
        fs::write(vault.join(MARKDOWN), original_note).unwrap();
    }
    fs::write(vault.join("untouched.txt"), SENTINEL).unwrap();
    let destination = GeneratedDestination::open(&vault).unwrap();
    let vault = destination.root();
    let identity = fs::read(client.layout.identity_path()).unwrap();
    let now = Utc::now().with_nanosecond(0).unwrap();
    let request = v2::ExportRequest {
        job_id: JOB,
        created_at: now,
        expires_at: now + chrono::Duration::days(7),
        source_installation_id: SOURCE,
        date_selection: v2::DateSelection::Exact {
            start_date: day.into(),
            end_date: day.into(),
        },
        product: v2::ExportProduct::GeneratedFilesV1 {
            settings_policy: v2::SettingsPolicy::SavedDeviceSettings,
            profile_reference: None,
        },
        destination: Some(v2::DestinationBinding {
            binding_sha256: destination.binding_sha256().unwrap(),
            display_name: "Synthetic private vault".into(),
        }),
    };

    let listener = listen(0);
    let port = listener.local_addr().unwrap().port();
    let paired = SYNTHETIC_RESUME_LISTENER
        .scope(
            std::cell::RefCell::new(Some(listener)),
            client.pair("123456", &code, port, Duration::from_secs(90), |actual| {
                assert_eq!(actual, port);
                mark(&root, "port", &actual.to_string());
            }),
        )
        .await
        .unwrap();
    assert_eq!(paired.device.installation_id.0, SOURCE);
    assert_eq!(paired.device.platform, Some(PeerPlatform::Android));

    let client = if drive_transfer {
        client.with_private_android_runner(candidate_runner())
    } else {
        client
    };
    let export = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listen(port))),
        client.export_android(
            request.clone(),
            Some(vault.to_owned()),
            Some(SOURCE),
            port,
            Duration::from_secs(60),
        ),
    );
    let paused = SYNTHETIC_FINALIZATION_INVENTORY_READS
        .scope(Cell::new(0), async {
            let result = if scoped {
                SYNTHETIC_CROSSED_SCOPED_STAGE
                    .scope(Cell::new(true), async {
                        let result = export.await;
                        assert!(!SYNTHETIC_CROSSED_SCOPED_STAGE.with(Cell::get));
                        result
                    })
                    .await
            } else if precommit_refusal {
                SYNTHETIC_CROSSED_GENERATED_PRECOMMIT
                    .scope(Cell::new(true), async {
                        let result = export.await;
                        assert!(!SYNTHETIC_CROSSED_GENERATED_PRECOMMIT.with(Cell::get));
                        result
                    })
                    .await
            } else {
                SYNTHETIC_GENERATED_FILE_CUT.scope(JOB, export).await
            };
            assert_eq!(
                SYNTHETIC_FINALIZATION_INVENTORY_READS.with(Cell::get),
                usize::from(drive_transfer)
            );
            result
        })
        .await;
    assert!(matches!(paused, Err(ClientError::ExportPaused(id)) if id == JOB));
    let paused = client.v2_job_record(JOB).unwrap();
    assert_eq!(paused.state, JobState::Paused);
    assert_eq!(paused.request, request);
    assert_eq!(
        (paused.committed_partitions, paused.committed_bytes),
        (expected.len() as u64, bytes)
    );
    assert!(paused.response_artifact.is_none());
    assert!(
        !client
            .layout
            .v2_response_spools_dir()
            .join(JOB.to_string())
            .exists()
    );

    let spool = client.layout.v2_artifact_spools_dir().join(JOB.to_string());
    let journal_path = spool.join("receiver-journal.json");
    let journal_bytes = fs::read(&journal_path).unwrap();
    let journal: Value = serde_json::from_slice(&journal_bytes).unwrap();
    let plans = journal["commit_plans"].as_object().unwrap();
    let companion = scoped_patch.as_ref().and_then(|fixture| fixture.companion);
    let mut retained_companion = None;
    let (artifact_id, plan) = if let Some((path, bytes)) = companion {
        let note = scoped_patch.as_ref().unwrap().path;
        let pending = plans
            .iter()
            .find(|(_, plan)| plan["relative_path"] == note)
            .unwrap();
        if let Some(committed) = plans.values().find(|plan| plan["relative_path"] == path) {
            assert_eq!(plans.len(), 2);
            assert_eq!(committed["committed"], true);
            assert_eq!(committed["after_sha256"], sha256_hex(bytes));
            let companion_path = vault.join(path);
            assert_eq!(fs::read(&companion_path).unwrap(), bytes);
            retained_companion = Some(fs::symlink_metadata(&companion_path).unwrap());
        } else {
            assert_eq!(plans.len(), 1);
            assert!(!vault.join(path).exists());
        }
        pending
    } else {
        assert_eq!(plans.len(), 1);
        plans.iter().next().unwrap()
    };
    let installed_path = plan["relative_path"].as_str().unwrap();
    let installed = vault.join(installed_path);
    let stage = spool.join(format!("commit-{artifact_id}.stage"));
    assert_eq!(plan["stage_path"], json!(stage));
    let installed_bytes = fs::read(&stage).unwrap();
    assert_eq!(installed_bytes, expected[installed_path]);
    if let Some(fixture) = &scoped_patch {
        assert_eq!(SYNTHETIC_ACCEPTED_SCOPED_STAGES.with(Cell::get), 0);
        assert_eq!(installed_path, fixture.path);
        let source = spool.join(format!("artifact-{artifact_id}.bin"));
        assert_eq!(fs::read(source).unwrap(), fixture.patch.as_bytes());
    }
    assert_eq!(plan["committed"], false);
    assert_eq!(plan["after_sha256"], sha256_hex(&installed_bytes));
    let mut metadata = if companion.is_some() {
        assert!(!installed.exists());
        assert_eq!(fs::read(vault.join("untouched.txt")).unwrap(), SENTINEL);
        None
    } else if precommit_refusal {
        assert_other_destinations_unmodified(vault, &expected, "", original_note);
        None
    } else {
        assert_eq!(fs::read(&installed).unwrap(), installed_bytes);
        Some(fs::symlink_metadata(&installed).unwrap())
    };
    if companion.is_none() {
        assert_other_destinations_unmodified(vault, &expected, installed_path, original_note);
    }

    let current = if precommit_refusal {
        plan["before_sha256"].clone()
    } else {
        json!(sha256_hex(&installed_bytes))
    };
    let action = project(
        &runner,
        json!({"version": 1, "generatedFileCommit": {
            "beforeSha256": plan["before_sha256"], "afterSha256": plan["after_sha256"],
            "currentSha256": current,
        }}),
    )
    .await;
    assert_eq!(
        action,
        json!({"action": if precommit_refusal { "install_stage" } else { "already_installed" }})
    );
    assert_eq!(fs::read(&journal_path).unwrap(), journal_bytes);
    if let Some(metadata) = &metadata {
        assert_unchanged_android_resume_artifact(&installed, &installed_bytes, metadata);
    }
    if missing_parent {
        let parent = if scoped { "Daily" } else { "health" };
        assert_eq!(
            fs::symlink_metadata(vault.join(parent)).unwrap_err().kind(),
            std::io::ErrorKind::NotFound
        );
        assert!(plan["before_sha256"].is_null());
        mark(&root, "missing-parent-preserved", "true");
    }
    if companion.is_some() {
        mark(
            &root,
            "companion-installed-before-refusal",
            if retained_companion.is_some() {
                "true"
            } else {
                "false"
            },
        );
    }

    if let Some(rollback) = rollback {
        if let Ok(count) = SYNTHETIC_ACCEPTED_GENERATED_COMPARISONS.try_with(Cell::get) {
            assert_eq!(count, 1);
            mark(&root, "candidate-comparisons", &count.to_string());
        }
        mark(&root, "preview-before", &rollback.candidate.archive_sha256);
    }
    drop(runner);
    mark(&root, "paused", &bytes.to_string());
    drop(client);
    wait_for_marker(&root, "continue").await;
    let predecessor_runner = || {
        rollback.map_or_else(private_direct_test_runner, |rollback| {
            rollback.runner(&rollback.predecessor)
        })
    };
    let runner = predecessor_runner();
    if let Some(rollback) = rollback {
        mark(&root, "preview-after", &rollback.predecessor.archive_sha256);
    }
    let reopen = |credentials| {
        let client = test_client_with_credentials(&temporary, credentials);
        if drive_transfer {
            client.with_private_android_runner(predecessor_runner())
        } else {
            client
        }
    };
    let mut reopened = reopen(credentials.clone());
    assert_eq!(fs::read(reopened.layout.identity_path()).unwrap(), identity);
    assert_eq!(reopened.v2_job_record(JOB).unwrap(), paused);
    if matches!(
        scenario,
        RecoveryScenario::OwnerEdit | RecoveryScenario::PrivateOwnerEdit
    ) {
        fs::write(&installed, OWNER_EDIT).unwrap();
        let edited_metadata = fs::symlink_metadata(&installed).unwrap();
        let conflict = project(
            &runner,
            json!({"version": 1, "generatedFileCommit": {
                "beforeSha256": plan["before_sha256"], "afterSha256": plan["after_sha256"],
                "currentSha256": sha256_hex(fs::read(&installed).unwrap().as_slice()),
            }}),
        )
        .await;
        assert_eq!(conflict, json!({"action": "destination_changed"}));
        assert_eq!(fs::read(&journal_path).unwrap(), journal_bytes);
        let result = resume_generated(
            &reopened,
            &runner,
            &root,
            "conflict-ready",
            port,
            drive_transfer.then_some((0, 0)),
        )
        .await;
        assert!(matches!(
            result,
            Err(ClientError::InvalidTransfer(reason)) if reason == "generated destination changed before commit"
        ));
        assert_unchanged_android_resume_artifact(&installed, OWNER_EDIT, &edited_metadata);
        assert_other_destinations_unmodified(vault, &expected, installed_path, original_note);
        let retained: Value = serde_json::from_slice(&fs::read(&journal_path).unwrap()).unwrap();
        assert_eq!(retained["commit_plans"], journal["commit_plans"]);
        assert_eq!(
            retained["committed_partitions"],
            journal["committed_partitions"]
        );
        assert_eq!(fs::read(&stage).unwrap(), installed_bytes);
        let retry = reopened.v2_job_record(JOB).unwrap();
        assert_eq!(retry.state, JobState::Paused);
        assert_eq!(
            (retry.committed_partitions, retry.committed_bytes),
            (4, 378)
        );
        assert!(retry.response_artifact.is_none());
        assert!(
            !reopened
                .layout
                .v2_response_spools_dir()
                .join(JOB.to_string())
                .exists()
        );
        mark(&root, "conflict-preserved", "378");
        drop(reopened);
        wait_for_marker(&root, "retry").await;

        // Only the synthetic destination owner removes the conflict.
        assert_unchanged_android_resume_artifact(&installed, OWNER_EDIT, &edited_metadata);
        fs::write(&installed, &installed_bytes).unwrap();
        metadata = Some(fs::symlink_metadata(&installed).unwrap());
        reopened = reopen(credentials);
        assert_eq!(fs::read(reopened.layout.identity_path()).unwrap(), identity);
        assert_eq!(reopened.v2_job_record(JOB).unwrap(), retry);
    }
    let outcome = resume_generated(
        &reopened,
        &runner,
        &root,
        "resume-ready",
        port,
        drive_transfer.then_some(if precommit_refusal {
            let retained = usize::from(retained_companion.is_some());
            (expected.len() - retained, retained)
        } else {
            (3, 1)
        }),
    )
    .await
    .unwrap();
    assert_eq!(
        reopened.v2_job_record(JOB).unwrap().state,
        JobState::Completed
    );
    assert_eq!(outcome.receipt.status, "success");
    assert!(!spool.exists());
    if let Some(metadata) = &metadata {
        assert_unchanged_android_resume_artifact(&installed, &installed_bytes, metadata);
    }
    if let (Some((path, bytes)), Some(metadata)) = (companion, retained_companion) {
        assert_unchanged_android_resume_artifact(&vault.join(path), bytes, &metadata);
    }
    for (path, bytes) in &expected {
        assert_eq!(&fs::read(vault.join(path)).unwrap(), bytes);
    }
    assert_eq!(fs::read(vault.join("untouched.txt")).unwrap(), SENTINEL);

    let receipt = project(
        &runner,
        json!({"version": 1, "generatedFileReceipt": {
            "jobId": JOB, "destinationPath": vault,
            "writtenPaths": expected.keys().collect::<Vec<_>>(), "skippedPaths": [],
        }}),
    )
    .await;
    let receipt = receipt["receipt"].as_str().unwrap().as_bytes();
    assert_eq!(fs::read(&outcome.receipt.path).unwrap(), receipt);
    assert_eq!(sha256_hex(receipt), outcome.receipt.sha256);
    mark(&root, "qualified", &outcome.receipt.sha256);
}

fn assert_other_destinations_unmodified(
    vault: &Path,
    expected: &std::collections::BTreeMap<String, Vec<u8>>,
    installed: &str,
    original_note: Option<&[u8]>,
) {
    for path in expected.keys().filter(|path| path.as_str() != installed) {
        if let Some(before) = original_note.filter(|_| path == MARKDOWN) {
            assert_eq!(fs::read(vault.join(path)).unwrap(), before);
        } else {
            assert!(!vault.join(path).exists());
        }
    }
    assert_eq!(fs::read(vault.join("untouched.txt")).unwrap(), SENTINEL);
}

async fn resume_generated(
    client: &DirectClient<MemoryCredentials>,
    runner: &PrivateAndroidRunner,
    root: &Path,
    marker: &str,
    port: u16,
    live_commits: Option<(usize, usize)>,
) -> Result<AndroidExportResult, ClientError> {
    let listener = listen(port);
    mark(root, marker, &port.to_string());
    let resume = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.resume_android_with_private_recovery(
            runner,
            JOB,
            Some(SOURCE),
            port,
            Duration::from_secs(75),
        ),
    );
    SYNTHETIC_FINALIZATION_INVENTORY_READS
        .scope(Cell::new(0), async {
            SYNTHETIC_GENERATED_COMMIT_COUNTS
                .scope(Cell::new((0, 0)), async {
                    let result = resume.await;
                    assert_eq!(
                        SYNTHETIC_FINALIZATION_INVENTORY_READS.with(Cell::get),
                        usize::from(live_commits.is_some())
                    );
                    assert_eq!(
                        SYNTHETIC_GENERATED_COMMIT_COUNTS.with(Cell::get),
                        live_commits.unwrap_or_default()
                    );
                    result
                })
                .await
        })
        .await
}

async fn wait_for_marker(root: &Path, marker: &str) {
    tokio::time::timeout(Duration::from_secs(100), async {
        while !root.join(marker).is_file() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
}

fn generated_files(original_note: Option<&[u8]>) -> std::collections::BTreeMap<String, Vec<u8>> {
    let path =
        PathBuf::from(std::env::var_os("HEALTHMD_INSTALLED_ANDROID_GENERATED_FIXTURE").unwrap());
    let fixture = fs::read(path).unwrap();
    assert_eq!(
        sha256_hex(&fixture),
        "e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f"
    );
    let corpus: Value = serde_json::from_slice(&fixture).unwrap();
    let case = corpus["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == "steps-only")
        .unwrap();
    let plan: Value = serde_json::from_str(case["artifact_plan_utf8"].as_str().unwrap()).unwrap();
    let rows = plan["items"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    rows.iter()
        .map(|row| {
            let path = row["relative_path"].as_str().unwrap();
            let body = base64::engine::general_purpose::STANDARD
                .decode(row["content_base64"].as_str().unwrap())
                .unwrap();
            assert_eq!(row["sha256"], sha256_hex(&body));
            let expected = if let Some(before) = original_note.filter(|_| path == MARKDOWN) {
                [before, b"\n", &body].concat()
            } else {
                body
            };
            (path.to_owned(), expected)
        })
        .collect()
}

fn scoped_note_fixture(fixture: ScopedFixture) -> ScopedNoteFixture {
    let (profile, patch) = match fixture {
        ScopedFixture::Frozen => ("android-frozen-v4", frozen_scoped_note_patch()),
        ScopedFixture::Analytical => {
            let bytes = include_bytes!("../tests/fixtures/android-analytical-v5-scoped-note.md");
            assert_eq!(
                sha256_hex(bytes),
                "ad1c9ff5dcec9b4840a2ecb4ad7c7bfcc32c13c3a20aa1b492f6f677fc4ae78a"
            );
            (
                "android-analytical-v5",
                std::str::from_utf8(bytes).unwrap().into(),
            )
        }
        ScopedFixture::WakeDate => {
            let bytes = include_bytes!("../tests/fixtures/android-sleep-v6-scoped-note.md");
            assert_eq!(
                sha256_hex(bytes),
                "7277ca6d4815a05069e2799f38a38e3820bc3c79aafa54bdfe8d54ecb974bc69"
            );
            (
                "android-sleep-v6",
                std::str::from_utf8(bytes).unwrap().into(),
            )
        }
    };
    let wake_date = matches!(fixture, ScopedFixture::WakeDate);
    let companion = wake_date.then(|| {
        let bytes = include_bytes!("../tests/fixtures/android-sleep-v6-scoped-aggregate.json");
        assert_eq!(
            sha256_hex(bytes),
            "6b88a5b07f80052f5996897403f7b6298892f39f007e726215d6cf366e33d480"
        );
        ("health/2026-03-08.json", bytes.as_slice())
    });
    ScopedNoteFixture {
        policy: healthmd_protocol::notes::ScopedDailyNotePolicy {
            version: 1,
            record_profile: profile.into(),
            owner_date: if wake_date {
                "2026-03-08"
            } else {
                "2026-03-15"
            }
            .into(),
            calendar_timezone: if wake_date { "America/New_York" } else { "UTC" }.into(),
            create_if_missing: true,
            inject_sections: true,
        },
        path: if wake_date {
            "Daily/2026-03-08.md"
        } else {
            SCOPED_NOTE
        },
        patch,
        companion,
    }
}

fn frozen_scoped_note_patch() -> String {
    let fixture = include_bytes!(
        "../../../../../packages/healthmd-typescript/tests/fixtures/scoped-night-note-native-inputs-v1.json"
    );
    assert_eq!(
        sha256_hex(fixture),
        "eb59a7d056c928faad080a158cb5148a0104dac57d87014b309a3c421b7d68e5"
    );
    let fixture: Value = serde_json::from_slice(fixture).unwrap();
    let case = fixture["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|case| case["case_id"] == "steps-only-sections-true-create-true")
        .unwrap();
    let patch = case["actual_patch_utf8"].as_str().unwrap();
    assert_eq!(patch.len(), 570);
    assert_eq!(case["actual_patch_sha256"], sha256_hex(patch.as_bytes()));
    patch.into()
}

async fn project(runner: &PrivateAndroidRunner, request: Value) -> Value {
    let deadline = Instant::now() + Duration::from_secs(15);
    tokio::time::timeout_at(
        deadline,
        runner.replay_synthetic_generated_file_projection(request, deadline),
    )
    .await
    .unwrap()
    .unwrap()
}

fn listen(port: u16) -> TcpListener {
    let socket = TcpSocket::new_v4().unwrap();
    socket.set_reuseaddr(true).unwrap();
    socket
        .bind(SocketAddr::from(([127, 0, 0, 1], port)))
        .unwrap();
    socket.listen(8).unwrap()
}

fn mark(root: &Path, name: &str, value: &str) {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(root.join(name))
        .unwrap()
        .write_all(value.as_bytes())
        .unwrap();
}
