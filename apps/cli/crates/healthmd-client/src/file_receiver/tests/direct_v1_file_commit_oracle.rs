use super::*;
use serde_json::Value;
use std::cell::RefCell;

fn observed_call(
    layout: &StorageLayout,
    manifest: &FileManifest,
    journal: &mut FileJournal,
) -> (Value, Result<(), ClientError>) {
    RETAINED_COMMIT_OBSERVATION.sync_scope(RefCell::new(None), || {
        let native = commit_file(layout, manifest, journal);
        let input = RETAINED_COMMIT_OBSERVATION.with(|entry| entry.take().unwrap());
        (input, native)
    })
}

pub(crate) fn rows() -> Vec<Value> {
    let mut results = Vec::new();
    exercise_append_commit(false, false, NoteCase::Legacy, |layout, journal, _| {
        let (id, manifest) = journal.manifests.first_key_value().unwrap();
        let plan = &journal.commit_plans[id];
        let destination = Path::new(&journal.request.destination.as_ref().unwrap().root_path)
            .join(&manifest.relative_path);
        let session = session_directory(layout, journal.request.job_id.0).unwrap();
        let journal_path = session.join("file-journal.json");
        let stage_path = session.join(&plan.staged_relative_path);
        let stage = fs::read(&stage_path).unwrap();
        let output = fs::read(&destination).unwrap();
        let old = b"old".as_slice();
        let owner_edit = b"owner edit".as_slice();
        let corruption = b"corrupt stage".as_slice();
        for (name, committed, current, staged, action, reason) in [
            (
                "installed",
                true,
                Some(output.as_slice()),
                Some(stage.as_slice()),
                "already_committed",
                "",
            ),
            (
                "record-after-install-cut",
                false,
                Some(output.as_slice()),
                Some(stage.as_slice()),
                "record_installed",
                "",
            ),
            (
                "reinstall-prior",
                false,
                Some(old),
                Some(stage.as_slice()),
                "install_stage",
                "",
            ),
            (
                "replay-committed-at-prior",
                true,
                Some(old),
                Some(stage.as_slice()),
                "install_stage",
                "",
            ),
            (
                "owner-edit",
                false,
                Some(owner_edit),
                Some(stage.as_slice()),
                "invalid_transfer",
                "destination changed during file commit",
            ),
            (
                "missing-owner-file",
                false,
                None,
                Some(stage.as_slice()),
                "invalid_transfer",
                "destination changed during file commit",
            ),
            (
                "corrupt-stage-before-installed",
                true,
                Some(output.as_slice()),
                Some(corruption),
                "invalid_transfer",
                "durable file commit stage digest changed",
            ),
            (
                "corrupt-stage-before-owner-check",
                false,
                Some(owner_edit),
                Some(corruption),
                "invalid_transfer",
                "durable file commit stage digest changed",
            ),
            (
                "missing-stage-before-installed",
                true,
                Some(output.as_slice()),
                None,
                "storage_error",
                "",
            ),
        ] {
            let mut pending = journal.clone();
            pending.commit_plans.get_mut(id).unwrap().committed = committed;
            save_journal(layout, &pending).unwrap();
            for (path, bytes) in [(&destination, current), (&stage_path, staged)] {
                if let Some(bytes) = bytes {
                    fs::write(path, bytes).unwrap();
                } else {
                    remove_if_present(path).unwrap();
                }
            }
            let mut reopened = load_journal(&journal_path).unwrap();
            let (input, native) = observed_call(layout, manifest, &mut reopened);
            match action {
                "invalid_transfer" => assert!(
                    matches!(native, Err(ClientError::InvalidTransfer(message)) if message == reason)
                ),
                "storage_error" => assert!(matches!(native, Err(ClientError::Storage(_)))),
                _ => native.unwrap(),
            }
            let expected_output = if action == "install_stage" {
                Some(stage.as_slice())
            } else {
                current
            };
            assert_eq!(
                fs::read(&destination).ok().as_deref(),
                expected_output,
                "{name}"
            );
            assert_eq!(fs::read(&stage_path).ok().as_deref(), staged, "{name}");
            let persisted = load_journal(&journal_path).unwrap();
            assert_eq!(
                persisted.commit_plans[id].committed,
                committed || matches!(action, "install_stage" | "record_installed"),
                "{name}"
            );
            assert_eq!(reopened, persisted);
            results.push(json!({"name":name,"input":input,"expected":{"action":action}}));
        }
        fs::write(&destination, output).unwrap();
        fs::write(&stage_path, stage).unwrap();
        save_journal(layout, journal).unwrap();

        for (name, bytes, action) in [
            (
                "exact-job-byte-limit",
                i64::try_from(crate::limits::MAXIMUM_JOB_BYTES).unwrap(),
                "already_committed",
            ),
            (
                "over-job-byte-limit",
                i64::try_from(crate::limits::MAXIMUM_JOB_BYTES + 1).unwrap(),
                "invalid_transfer",
            ),
            ("negative-stage-size", -1, "invalid_transfer"),
        ] {
            let result = retained_commit_action(
                plan,
                Some(&plan.after_sha256),
                Ok((bytes, plan.after_sha256.clone())),
            );
            if action == "already_committed" {
                assert_eq!(result.unwrap(), RetainedCommitAction::AlreadyCommitted);
            } else {
                assert!(matches!(result, Err(ClientError::InvalidTransfer(_))));
            }
            let input = json!({"disposition":"retained","beforeSha256":plan.before_sha256,
                "afterSha256":plan.after_sha256,"currentSha256":plan.after_sha256,"committed":true,
                "stage":{"status":"verified","byteCount":bytes.to_string(),"sha256":plan.after_sha256}});
            results.push(json!({"name":name,"input":input,"expected":{"action":action}}));
        }
    });
    exercise_append_commit(true, true, NoteCase::SkipMissing, |layout, journal, _| {
        let manifest = journal.manifests.values().next().unwrap();
        let output = Path::new(&journal.request.destination.as_ref().unwrap().root_path)
            .join(&manifest.relative_path);
        let before = fs::read(&output).unwrap();
        let mut reopened = journal.clone();
        let (input, native) = observed_call(layout, manifest, &mut reopened);
        native.unwrap();
        assert_eq!(&reopened, journal);
        assert_eq!(fs::read(output).unwrap(), before);
        results.push(json!({"name":"frozen-skip-with-owner-file", "input":input,"expected":{"action":"skip"}}));
    });
    results
}

#[test]
fn synthetic_direct_v1_file_commit_oracle() {
    let cases = rows();
    assert_eq!(cases.len(), 13);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_FILE_COMMIT_ORACLE") {
        fs::write(path, serde_json::to_vec(&cases).unwrap()).unwrap();
    }
}
