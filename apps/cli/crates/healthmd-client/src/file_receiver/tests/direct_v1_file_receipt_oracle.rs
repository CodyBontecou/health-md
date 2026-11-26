use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::Value;

fn input(journal: &FileJournal) -> Value {
    let outcome = journal.outcome.as_ref().unwrap();
    let mut value = json!({
        "jobID": journal.request.job_id,
        "destination": journal.request.destination.as_ref().unwrap().root_path,
        "status": outcome.status,
        "successCount": outcome.success_count.to_string(),
        "totalCount": outcome.total_count.to_string(),
        "failedDates": outcome.failed_date_identifiers,
        // Reverse native iteration so the comparison also exercises renderer sorting.
        "files": journal.manifests.values().rev().map(|manifest| {
            let mut file = json!({
                "path": manifest.relative_path,
                "generatedByteCount": manifest.byte_count.to_string(),
                "generatedSHA256": manifest.sha256,
                "writeMode": manifest.write_mode,
                "skipped": journal.skipped_notes.contains(&manifest.file_id),
            });
            if let Some(plan) = journal.commit_plans.get(&manifest.file_id) {
                file["commit"] = json!({
                    "path": plan.destination_relative_path,
                    "committed": plan.committed,
                    "sha256": plan.after_sha256,
                });
            }
            file
        }).collect::<Vec<_>>(),
    });
    if let Some(history) = &journal.accepted.history_observation {
        value["historyObservationJSON"] = json!(serde_json::to_string(history).unwrap());
    }
    value
}

fn snapshot(name: &str, journal: &FileJournal, receipt: &FileExportReceipt) -> Value {
    let body = fs::read(&receipt.response_path).unwrap();
    assert_eq!(sha256_hex(&body), receipt.response_sha256);
    assert_eq!(
        i64::try_from(body.len()).unwrap(),
        receipt.response_byte_count
    );
    let mut expected = json!({"status":"written","byteCount":body.len().to_string()});
    let sidecar = receipt.payload.history_sidecar.as_ref().map(|descriptor| {
        let bytes = fs::read(receipt.response_path.with_file_name("file-history-receipt.json")).unwrap();
        assert_eq!(sha256_hex(&bytes), descriptor.sha256);
        assert_eq!(i64::try_from(bytes.len()).unwrap(), descriptor.byte_count);
        assert_eq!(
            fs::read(Path::new(&receipt.payload.destination_path).join(&descriptor.relative_path)).unwrap(),
            bytes
        );
        expected["sidecar"] = json!({
            "path":descriptor.relative_path,"byteCount":descriptor.byte_count.to_string(),"sha256":descriptor.sha256,
        });
        STANDARD.encode(bytes)
    });
    json!({"name":name,"input":input(journal),"expected":expected,"receipt":STANDARD.encode(body),"sidecar":sidecar})
}

#[test]
fn synthetic_direct_v1_file_receipt_oracle() {
    let mut cases = Vec::new();
    for (name, observed, scoped, note) in [
        ("legacy-append", false, false, NoteCase::Legacy),
        ("observed-append", true, false, NoteCase::Legacy),
        ("observed-legacy-merge", true, true, NoteCase::Legacy),
        ("observed-scoped-merge", true, true, NoteCase::Existing),
        (
            "observed-create-missing",
            true,
            true,
            NoteCase::CreateMissing,
        ),
        ("legacy-skipped", false, true, NoteCase::SkipMissing),
        ("observed-all-skipped", true, true, NoteCase::SkipMissing),
    ] {
        exercise_append_commit(observed, scoped, note, |layout, journal, receipt| {
            cases.push(snapshot(name, journal, receipt));
            if name != "observed-append" {
                return;
            }
            for error in [
                "missing-commit",
                "uncommitted",
                "crossed-path",
                "overwrite-digest",
            ] {
                let mut invalid_journal = journal.clone();
                let id = *invalid_journal.manifests.keys().next().unwrap();
                match error {
                    "missing-commit" => {
                        invalid_journal.commit_plans.remove(&id);
                    }
                    "uncommitted" => {
                        invalid_journal.commit_plans.get_mut(&id).unwrap().committed = false
                    }
                    "crossed-path" => {
                        invalid_journal
                            .commit_plans
                            .get_mut(&id)
                            .unwrap()
                            .destination_relative_path = "crossed.md".into()
                    }
                    "overwrite-digest" => {
                        invalid_journal.manifests.get_mut(&id).unwrap().write_mode =
                            FileWriteMode::Overwrite
                    }
                    _ => unreachable!(),
                }
                assert!(matches!(
                    make_receipt(layout, &invalid_journal),
                    Err(ClientError::InvalidTransfer(_))
                ));
                cases.push(json!({"name":error,"input":input(&invalid_journal),"expected":{"status":"invalid_transfer"}}));
            }
            assert_eq!(
                inspect_file(&receipt.response_path).unwrap().1,
                receipt.response_sha256
            );
            let mut partial = journal.clone();
            partial.outcome = Some(ExportOutcome {
                status: "partial_success".into(),
                success_count: 1,
                total_count: 2,
                failed_date_identifiers: vec!["2026-07-24".into()],
            });
            let updated = make_receipt(layout, &partial).unwrap();
            cases.push(snapshot(
                "partial-with-retained-history",
                &partial,
                &updated,
            ));
            // Keep the finalized job and its original native receipt aligned for later recovery cases.
            assert_eq!(make_receipt(layout, journal).unwrap(), *receipt);
        });
    }
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_FILE_RECEIPT_ORACLE") {
        fs::write(path, serde_json::to_vec(&cases).unwrap()).unwrap();
    }
}
