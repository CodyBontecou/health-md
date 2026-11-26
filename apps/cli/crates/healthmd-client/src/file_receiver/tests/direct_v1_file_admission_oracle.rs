use super::*;
use serde_json::Value;

fn manifest_value(manifest: &FileManifest) -> Value {
    let mut value = json!(manifest);
    value["byteCount"] = json!(manifest.byte_count.to_string());
    value
}

fn journal_value(journal: &FileJournal, id: SwiftUuid) -> Value {
    let mut value = json!({
        "jobID":journal.request.job_id, "history":journal.accepted.history_observation.is_some(),
        "acceptedDates":journal.accepted.resolved_date_identifiers, "timeZone":journal.accepted.source_time_zone_identifier,
        "manifests":journal.manifests.values().map(manifest_value).collect::<Vec<_>>(),
    });
    if let DateSelection::Exact(range) = &journal.request.date_selection {
        value["exactDates"] = json!(range);
    }
    if let Some(version) = journal.scoped_daily_note_version {
        value["scopedNoteVersion"] = json!(version);
    }
    if journal.commit_plans.contains_key(&id) {
        value["retainedDisposition"] = json!("commit_plan");
    } else if journal.skipped_notes.contains(&id) {
        value["retainedDisposition"] = json!("frozen_skip");
    }
    value
}

fn opened(matches: bool, stage: Value) -> Value {
    let mut result = json!({"status":"opened","matchesJournal":matches});
    if !stage.is_null() {
        result["stage"] = stage;
    }
    result
}

fn inspected(existing: u64) -> Value {
    opened(
        true,
        json!({"status":"inspected","existingBytes":existing.to_string()}),
    )
}

fn probe(
    layout: &StorageLayout,
    journal: Option<FileJournal>,
    manifest: FileManifest,
    destination: Value,
    name: &str,
    expected: &str,
) -> Value {
    let journal_path = session_directory(layout, manifest.job_id.0)
        .unwrap()
        .join("file-journal.json");
    let durable = fs::read(&journal_path).ok();
    let mut receiver = FileReceiver::new(layout.clone(), JobStore::new(layout.clone()).unwrap());
    receiver.journal = journal.clone();
    let result = receiver.store_manifest(manifest.clone());
    let actual = match result {
        Ok(()) if fs::read(&journal_path).ok() == durable => "replay",
        Ok(()) => "store",
        Err(ClientError::InvalidTransfer(_)) => "invalid_transfer",
        Err(ClientError::Storage(_)) => "storage_error",
        other => panic!("unexpected native file admission for {name}: {other:?}"),
    };
    assert_eq!(actual, expected, "{name}");
    if actual == "store" {
        assert_eq!(
            load_journal(&journal_path)
                .unwrap()
                .manifests
                .get(&manifest.file_id),
            Some(&manifest)
        );
        if let Some(durable) = durable {
            fs::write(&journal_path, durable).unwrap();
        }
    } else {
        assert_eq!(fs::read(&journal_path).ok(), durable, "{name}");
        assert_eq!(receiver.journal, journal, "{name}");
    }
    json!({
        "name":name,"manifest":manifest_value(&manifest),
        "journal":journal.as_ref().map(|saved| journal_value(saved, manifest.file_id)),
        "destination":destination,"expected":actual,
    })
}

#[test]
fn synthetic_direct_v1_file_admission_oracle() {
    let mut rows = Vec::new();
    let max = i64::try_from(crate::limits::MAXIMUM_JOB_BYTES).unwrap();
    exercise_append_commit(false, false, NoteCase::Legacy, |layout, journal, _| {
        let (id, manifest) = journal.manifests.first_key_value().unwrap();
        let root = Path::new(&journal.request.destination.as_ref().unwrap().root_path);
        let current = root.join(&manifest.relative_path);
        let installed = fs::read(&current).unwrap();
        let existing = fs::metadata(&current).unwrap().len();
        assert!(existing > u64::try_from(manifest.byte_count).unwrap());
        rows.push(probe(
            layout,
            Some(journal.clone()),
            manifest.clone(),
            opened(true, Value::Null),
            "retained-append",
            "replay",
        ));
        rows.push(probe(
            layout,
            None,
            manifest.clone(),
            opened(true, Value::Null),
            "receiver-unprepared",
            "invalid_transfer",
        ));
        for name in [
            "changed-digest",
            "changed-mode",
            "changed-count",
            "invalid-digest",
            "negative-count",
            "crossed-job",
            "unsafe-path",
        ] {
            let mut candidate = manifest.clone();
            if matches!(
                name,
                "invalid-digest" | "negative-count" | "crossed-job" | "unsafe-path"
            ) {
                candidate.file_id = SwiftUuid(Uuid::new_v4());
                candidate.relative_path = "unclaimed.md".into();
            }
            match name {
                "changed-digest" => candidate.sha256 = "f".repeat(64),
                "changed-mode" => candidate.write_mode = FileWriteMode::Overwrite,
                "changed-count" => candidate.byte_count += 1,
                "invalid-digest" => candidate.sha256.make_ascii_uppercase(),
                "negative-count" => candidate.byte_count = -1,
                "crossed-job" => candidate.job_id = SwiftUuid(Uuid::nil()),
                "unsafe-path" => candidate.relative_path = "../outside".into(),
                _ => unreachable!(),
            }
            rows.push(probe(
                layout,
                Some(journal.clone()),
                candidate,
                json!({"status":"storage_error"}),
                name,
                "invalid_transfer",
            ));
        }
        let mut wrong_root = journal.clone();
        wrong_root.destination_identity =
            destination_identity(TempDir::new().unwrap().path()).unwrap();
        rows.push(probe(
            layout,
            Some(wrong_root),
            manifest.clone(),
            opened(false, Value::Null),
            "retained-root-replaced",
            "invalid_transfer",
        ));

        let mut unplanned = journal.clone();
        unplanned.commit_plans.clear();
        rows.push(probe(
            layout,
            Some(unplanned.clone()),
            manifest.clone(),
            inspected(existing),
            "unplanned-append-amplification",
            "invalid_transfer",
        ));
        fs::write(&current, b"old").unwrap();
        rows.push(probe(
            layout,
            Some(unplanned),
            manifest.clone(),
            inspected(3),
            "unplanned-exact-append",
            "store",
        ));
        fs::write(&current, &installed).unwrap();

        let mut fresh = journal.clone();
        fresh.manifests.clear();
        fresh.commit_plans.clear();
        let mut overwrite = manifest.clone();
        overwrite.write_mode = FileWriteMode::Overwrite;
        rows.push(probe(
            layout,
            Some(fresh.clone()),
            overwrite,
            inspected(existing),
            "fresh-overwrite-large-existing",
            "store",
        ));
        let mut nested = manifest.clone();
        nested.relative_path = "missing-child/day.md".into();
        rows.push(probe(
            layout,
            Some(fresh.clone()),
            nested.clone(),
            opened(true, json!({"status":"no_parent"})),
            "fresh-parent-absent",
            "store",
        ));
        nested.relative_path = "directory.md".into();
        fs::create_dir(root.join(&nested.relative_path)).unwrap();
        rows.push(probe(
            layout,
            Some(fresh.clone()),
            nested.clone(),
            opened(true, json!({"status":"invalid_transfer"})),
            "directory-at-leaf",
            "invalid_transfer",
        ));
        let mut too_large = nested.clone();
        too_large.byte_count = max + 1;
        rows.push(probe(
            layout,
            Some(fresh),
            too_large,
            json!({"status":"storage_error"}),
            "contribution-over-job-limit",
            "invalid_transfer",
        ));
        for (name, path) in [
            ("casefold-alias", "STRASSE.MD"),
            ("descendant-collision", "DAILY.MD/sub.md"),
            ("retained-total-too-large", "other.md"),
        ] {
            let mut candidate = manifest.clone();
            candidate.file_id = SwiftUuid(Uuid::new_v4());
            candidate.relative_path = path.into();
            let mut inventory = journal.clone();
            let saved = inventory.manifests.get_mut(id).unwrap();
            if name == "casefold-alias" {
                saved.relative_path = "Straße.md".into();
            } else if name == "retained-total-too-large" {
                saved.byte_count = max;
            }
            rows.push(probe(
                layout,
                Some(inventory),
                candidate,
                json!({"status":"storage_error"}),
                name,
                "invalid_transfer",
            ));
        }

        // Run the native stage arithmetic directly for sizes unsuitable for real files.
        let empty = FileJournal {
            manifests: BTreeMap::new(),
            commit_plans: BTreeMap::new(),
            ..journal.clone()
        };
        for (name, mode, source, existing, expected) in [
            (
                "append-just-fits",
                FileWriteMode::Append,
                max - 7,
                5,
                "store",
            ),
            (
                "append-separator-overflows-bound",
                FileWriteMode::Append,
                max - 6,
                5,
                "invalid_transfer",
            ),
            (
                "preamble-overhead-overflows-bound",
                FileWriteMode::MergeMarkdownPreservingPreamble,
                max - 1023,
                0,
                "invalid_transfer",
            ),
            (
                "preamble-existing-note-limit",
                FileWriteMode::MergeMarkdownPreservingPreamble,
                1,
                64 * 1024 * 1024,
                "store",
            ),
            (
                "preamble-existing-note-over-limit",
                FileWriteMode::MergeMarkdownPreservingPreamble,
                1,
                64 * 1024 * 1024 + 1,
                "invalid_transfer",
            ),
        ] {
            let mut candidate = manifest.clone();
            candidate.byte_count = source;
            candidate.write_mode = mode;
            let actual =
                if validate_fresh_stage_bytes(u64::try_from(source).unwrap(), existing, mode, 2)
                    .is_ok()
                {
                    "store"
                } else {
                    "invalid_transfer"
                };
            assert_eq!(actual, expected, "{name}");
            rows.push(json!({"name":name,"manifest":manifest_value(&candidate),"journal":journal_value(&empty,*id),
                "destination":inspected(existing),"expected":actual}));
        }
    });
    exercise_append_commit(true, true, NoteCase::SkipMissing, |layout, journal, _| {
        let manifest = journal.manifests.values().next().unwrap();
        rows.push(probe(
            layout,
            Some(journal.clone()),
            manifest.clone(),
            opened(true, Value::Null),
            "frozen-scoped-skip",
            "replay",
        ));
        let mut fresh = manifest.clone();
        fresh.file_id = SwiftUuid(Uuid::new_v4());
        fresh.relative_path = "unclaimed.md".into();
        fresh.scoped_note_policy.as_mut().unwrap().record_profile = "apple-v8".into();
        rows.push(probe(
            layout,
            Some(journal.clone()),
            fresh,
            inspected(0),
            "fresh-scoped-note",
            "store",
        ));
        for name in [
            "changed-create",
            "changed-inject",
            "wrong-platform-profile",
            "wrong-zone",
            "bad-date",
            "wrong-version",
            "no-policy",
            "note-too-large",
            "history-root-collision",
            "outside-exact",
        ] {
            let mut candidate = manifest.clone();
            let mut saved = journal.clone();
            if !matches!(name, "changed-create" | "changed-inject") {
                candidate.file_id = SwiftUuid(Uuid::new_v4());
                candidate.relative_path = "unclaimed.md".into();
            }
            let policy = candidate.scoped_note_policy.as_mut().unwrap();
            match name {
                "changed-create" => policy.create_if_missing = !policy.create_if_missing,
                "changed-inject" => policy.inject_sections = !policy.inject_sections,
                "wrong-platform-profile" => policy.record_profile = "android-frozen-v4".into(),
                "wrong-zone" => policy.calendar_timezone = "America/Puerto_Rico".into(),
                "bad-date" => policy.owner_date = "2026-02-30".into(),
                "wrong-version" => policy.version = 2,
                "no-policy" => candidate.scoped_note_policy = None,
                "note-too-large" => {
                    candidate.byte_count = i64::try_from(MAXIMUM_SCOPED_NOTE_BYTES + 1).unwrap()
                }
                "history-root-collision" => {
                    candidate.relative_path = ".HEALTHMD/history-observations/note.md".into()
                }
                "outside-exact" => {
                    saved.request.date_selection = DateSelection::Exact(ExactDateSelection {
                        start: "2026-07-24".into(),
                        end: "2026-07-24".into(),
                    })
                }
                _ => unreachable!(),
            }
            rows.push(probe(
                layout,
                Some(saved),
                candidate,
                json!({"status":"storage_error"}),
                name,
                "invalid_transfer",
            ));
        }
    });
    assert_eq!(rows.len(), 36);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_FILE_ADMISSION_ORACLE") {
        fs::write(path, serde_json::to_vec(&rows).unwrap()).unwrap();
    }
}
