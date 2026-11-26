use super::*;
use crate::file_receiver::FileReceiptPayload;
use healthmd_protocol::{encoding::canonical_json, models::TransferFinalize};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy)]
enum Edit {
    None,
    NoSavedArtifact,
    NoRawProfile,
    MissingArtifact,
    ChangedArtifactSize,
    ChangedArtifactDigest,
    MissingJournal,
    MalformedJournal,
    OtherRequest,
    OtherRequestFraction,
    ReboundHistory,
    CrossedSavedHistory,
    RawStatus(&'static str),
    MalformedReceipt,
    OtherReceiptJob,
    SkippedPaths,
    OtherReceiptHistory,
    MissingSidecarDescriptor,
    CrossedSidecarPath,
    CrossedSidecarCount,
    CrossedSidecarDigest,
    MissingSidecarBytes,
    ChangedSidecarBytes,
}

struct Fixture {
    _temp: TempDir,
    layout: StorageLayout,
    jobs: JobStore,
    id: SwiftUuid,
    file: bool,
    artifact: PathBuf,
    journal: PathBuf,
    sidecar: PathBuf,
}

impl Fixture {
    fn new(file: bool, observed: bool) -> Self {
        let temp = TempDir::new().unwrap();
        let (mut receiver, layout, session) = prepare_job(
            &temp,
            file,
            Some(if file { 6 } else { 0 }),
            &[DATE],
            observed,
        );
        let mut finalize = TransferFinalize {
            session_id: session.session_id,
            job_id: session.job_id,
            request_fingerprint: session.request_fingerprint.clone(),
            total_partitions: 0,
            total_bytes: 0,
            final_partition_sha256: None,
            outcome: None,
        };
        if file {
            let mut partition = descriptor(ITEM, 6, 6);
            partition.sha256 = sha256_hex(b"abcdef");
            receiver.persist(&session, &partition, b"abcdef");
            finalize.total_partitions = 1;
            finalize.total_bytes = 6;
            finalize.final_partition_sha256 = Some(partition.sha256);
        }
        let id = session.job_id;
        let directory = layout.corpus_sessions_dir().join(id.0.to_string());
        let (artifact, journal) = match &mut receiver {
            Receiver::Raw(raw) => {
                let artifact = raw.finalize(&finalize).unwrap();
                raw.acknowledge_peer_completion(id.0).unwrap();
                (artifact.path, directory.join("journal.json"))
            }
            Receiver::File(files) => {
                let receipt = files.finalize(&finalize).unwrap();
                files.acknowledge_peer_completion(id.0).unwrap();
                (receipt.response_path, directory.join("file-journal.json"))
            }
        };
        let sidecar = artifact.parent().unwrap().join("file-history-receipt.json");
        assert_eq!(sidecar.is_file(), file && observed);
        let jobs = JobStore::new(layout.clone()).unwrap();
        Self {
            _temp: temp,
            layout,
            jobs,
            id,
            file,
            artifact,
            journal,
            sidecar,
        }
    }

    fn edit_json(path: &Path, edit: impl FnOnce(&mut Value)) {
        let mut value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        edit(&mut value);
        fs::write(path, serde_json::to_vec(&value).unwrap()).unwrap();
    }

    fn edit(&self, edit: Edit) {
        let mut job = self.jobs.load(self.id.0).unwrap();
        match edit {
            Edit::None => {}
            Edit::NoSavedArtifact => job.response_artifact = None,
            Edit::NoRawProfile => job.request.raw_profile = None,
            Edit::CrossedSavedHistory => {
                job.response_artifact
                    .as_mut()
                    .unwrap()
                    .history_observation_sha256 = Some("0".repeat(64))
            }
            Edit::MissingArtifact => fs::remove_file(&self.artifact).unwrap(),
            Edit::ChangedArtifactSize => fs::write(&self.artifact, b"shorter").unwrap(),
            Edit::ChangedArtifactDigest => {
                let mut bytes = fs::read(&self.artifact).unwrap();
                bytes[0] ^= 1;
                fs::write(&self.artifact, bytes).unwrap();
            }
            Edit::MissingJournal => fs::remove_file(&self.journal).unwrap(),
            Edit::MalformedJournal => fs::write(&self.journal, b"{").unwrap(),
            Edit::OtherRequest => Self::edit_json(&self.journal, |value| {
                value["request"]["createdAt"] = json!("2026-01-06T12:00:00Z");
            }),
            Edit::OtherRequestFraction => Self::edit_json(&self.journal, |value| {
                let instant = value["request"]["createdAt"].as_str().unwrap();
                value["request"]["createdAt"] =
                    json!(format!("{}.000000054Z", instant.strip_suffix('Z').unwrap()));
            }),
            Edit::ReboundHistory => Self::edit_json(&self.journal, |value| {
                value["accepted"]["historyObservation"]["observation_id"] =
                    json!(Uuid::nil().to_string());
            }),
            Edit::RawStatus(status) => Self::edit_json(&self.journal, |value| {
                value["manifests"][DATE]["status"] = json!(status)
            }),
            Edit::MissingSidecarBytes => fs::remove_file(&self.sidecar).unwrap(),
            Edit::ChangedSidecarBytes => {
                fs::write(&self.sidecar, b"crossed synthetic sidecar").unwrap()
            }
            receipt => {
                if matches!(receipt, Edit::MalformedReceipt) {
                    fs::write(&self.artifact, b"{").unwrap();
                } else {
                    Self::edit_json(&self.artifact, |value| match receipt {
                        Edit::OtherReceiptJob => value["job_id"] = json!(SwiftUuid(Uuid::nil())),
                        Edit::SkippedPaths => {
                            value["skipped_relative_paths"] = json!(["different.txt"])
                        }
                        Edit::OtherReceiptHistory => {
                            value["history_observation"]["observation_id"] =
                                json!(Uuid::nil().to_string())
                        }
                        Edit::MissingSidecarDescriptor => {
                            value.as_object_mut().unwrap().remove("history_sidecar");
                        }
                        Edit::CrossedSidecarPath => {
                            value["history_sidecar"]["relative_path"] = json!("different.json")
                        }
                        Edit::CrossedSidecarCount => {
                            value["history_sidecar"]["byte_count"] = json!(0)
                        }
                        Edit::CrossedSidecarDigest => {
                            value["history_sidecar"]["sha256"] = json!("0".repeat(64))
                        }
                        _ => unreachable!(),
                    });
                }
                let bytes = fs::read(&self.artifact).unwrap();
                let saved = job.response_artifact.as_mut().unwrap();
                saved.byte_count = i64::try_from(bytes.len()).unwrap();
                saved.sha256 = sha256_hex(&bytes);
            }
        };
        self.jobs.save(&job).unwrap();
    }

    fn journal_facts(&self) -> Result<Value, ClientError> {
        let mut journal = if self.file {
            crate::file_receiver::synthetic_retained_journal(&self.journal)?
        } else {
            crate::raw_receiver::synthetic_retained_journal(&self.journal)?
        };
        if journal["historySHA256"].is_null() {
            journal.as_object_mut().unwrap().remove("historySHA256");
        }
        Ok(journal)
    }

    fn receipt_facts(&self) -> Result<Value, ClientError> {
        let data = fs::read(&self.artifact).map_err(|e| ClientError::Storage(e.to_string()))?;
        let receipt: FileReceiptPayload = serde_json::from_slice(&data).map_err(|_| {
            ClientError::InvalidTransfer("synthetic receipt could not decode".into())
        })?;
        let mut value = json!({
            "jobID":receipt.job_id,
            "skippedPathTags":receipt.skipped_relative_paths.iter().map(|path| sha256_hex(path.as_bytes())).collect::<Vec<_>>(),
        });
        if let Some(history) = &receipt.history_observation {
            value["historySHA256"] = json!(sha256_hex(&canonical_json(history).unwrap()));
        }
        if let Some(sidecar) = &receipt.history_sidecar {
            value["sidecar"] = json!({"pathTag":sha256_hex(sidecar.relative_path.as_bytes()),
                "byteCount":sidecar.byte_count.to_string(),"sha256":sidecar.sha256});
        }
        Ok(value)
    }

    fn observe(self, name: &str, expected_status: &str, trace: &[&str]) -> Value {
        let before = self.jobs.load(self.id.0).unwrap();
        let mode = if self.file { "file" } else { "raw" };
        let mut job = json!({"mode":mode,"jobID":self.id,"requestSHA256":retained_request_digest(&before.request)});
        if let Some(profile) = before.request.raw_profile {
            job["rawProfile"] = json!(profile);
        }
        if let Some(saved) = &before.response_artifact {
            job["artifact"] =
                json!({"byteCount":saved.byte_count.to_string(),"sha256":saved.sha256});
            if let Some(history) = &saved.history_observation_sha256 {
                job["artifact"]["historySHA256"] = json!(history);
            }
        }

        let verdict = if self.file {
            FileReceiver::new(self.layout.clone(), self.jobs.clone())
                .receipt(self.id.0)
                .map(|_| json!({"status":"verified","mode":"file"}))
        } else {
            RawReceiver::new(self.layout.clone(), self.jobs.clone()).artifact(self.id.0)
                .map(|artifact| json!({"status":"verified","mode":"raw","responseStatus":artifact.status}))
        };
        assert_eq!(self.jobs.load(self.id.0).unwrap(), before);
        let expected = match verdict {
            Ok(value) => value,
            Err(ClientError::InvalidTransfer(_)) => json!({"status":"invalid_transfer"}),
            Err(ClientError::Storage(_)) => json!({"status":"storage_error"}),
            other => panic!("unexpected synthetic retained result {mode} {name}: {other:?}"),
        };
        assert_eq!(expected["status"], expected_status, "{mode} {name}");
        if name.starts_with("status-") {
            let status = name.strip_prefix("status-").unwrap();
            assert_eq!(
                expected["responseStatus"],
                if matches!(status, "partial" | "failed" | "cancelled" | "missing") {
                    "partial_success"
                } else {
                    "success"
                }
            );
        }
        let facts = trace
            .iter()
            .map(|op| {
                let observed = match *op {
                    "inspectArtifact" => integrity(&self.artifact),
                    "readReceipt" => self.receipt_facts(),
                    "readJournal" => self.journal_facts(),
                    "inspectSidecar" => integrity(&self.sidecar),
                    _ => unreachable!(),
                };
                let result = match observed {
                    Ok(value) => json!({"status":"read","value":value}),
                    Err(ClientError::InvalidTransfer(_)) => json!({"status":"invalid_transfer"}),
                    Err(ClientError::Storage(_)) => json!({"status":"storage_error"}),
                    other => panic!("unexpected synthetic fact {op}: {other:?}"),
                };
                json!({"op":op,"result":result})
            })
            .collect::<Vec<_>>();
        json!({"name":format!("{mode}-{name}"),"job":job,"facts":facts,"expected":expected})
    }
}

fn integrity(path: &Path) -> Result<Value, ClientError> {
    let bytes = fs::read(path).map_err(|e| ClientError::Storage(e.to_string()))?;
    Ok(json!({"byteCount":bytes.len().to_string(),"sha256":sha256_hex(&bytes)}))
}

#[test]
fn synthetic_direct_v1_retained_result_oracle() {
    const INVALID: &str = "invalid_transfer";
    const STORAGE: &str = "storage_error";
    const VERIFIED: &str = "verified";
    const INSPECT: &str = "inspectArtifact";
    const RECEIPT: &str = "readReceipt";
    const JOURNAL: &str = "readJournal";
    const SIDECAR: &str = "inspectSidecar";
    use Edit::*;
    let mut cases = Vec::new();
    for file in [false, true] {
        let prefix = if file {
            &[INSPECT, RECEIPT, JOURNAL][..]
        } else {
            &[INSPECT, JOURNAL][..]
        };
        let observed_trace = if file {
            &[INSPECT, RECEIPT, JOURNAL, SIDECAR][..]
        } else {
            prefix
        };
        for (name, edit, observed, expected, trace) in [
            ("legacy", None, false, VERIFIED, prefix),
            ("observed", None, true, VERIFIED, observed_trace),
            ("no-saved-artifact", NoSavedArtifact, true, INVALID, &[]),
            (
                "missing-artifact",
                MissingArtifact,
                false,
                STORAGE,
                &[INSPECT],
            ),
            (
                "changed-size",
                ChangedArtifactSize,
                true,
                INVALID,
                &[INSPECT],
            ),
            (
                "changed-digest",
                ChangedArtifactDigest,
                false,
                INVALID,
                &[INSPECT],
            ),
            ("missing-journal", MissingJournal, false, STORAGE, prefix),
            (
                "malformed-journal",
                MalformedJournal,
                false,
                INVALID,
                prefix,
            ),
            ("other-request", OtherRequest, true, INVALID, prefix),
            (
                "other-request-fraction",
                OtherRequestFraction,
                true,
                INVALID,
                prefix,
            ),
            ("rebound-history", ReboundHistory, true, INVALID, prefix),
            (
                "crossed-saved-history",
                CrossedSavedHistory,
                true,
                INVALID,
                prefix,
            ),
        ] {
            let fixture = Fixture::new(file, observed);
            fixture.edit(edit);
            cases.push(fixture.observe(name, expected, trace));
        }
    }

    let fixture = Fixture::new(false, false);
    fixture.edit(NoRawProfile);
    cases.push(fixture.observe("no-raw-profile", INVALID, &[]));
    for status in [
        "partial",
        "failed",
        "cancelled",
        "missing",
        "complete_empty",
    ] {
        let fixture = Fixture::new(false, true);
        fixture.edit(RawStatus(status));
        cases.push(fixture.observe(&format!("status-{status}"), VERIFIED, &[INSPECT, JOURNAL]));
    }

    let prefix = &[INSPECT, RECEIPT, JOURNAL];
    for (name, edit, expected, trace) in [
        (
            "malformed-receipt",
            MalformedReceipt,
            INVALID,
            &[INSPECT, RECEIPT][..],
        ),
        ("different-receipt-job", OtherReceiptJob, INVALID, prefix),
        ("different-skipped-paths", SkippedPaths, INVALID, prefix),
        (
            "different-receipt-history",
            OtherReceiptHistory,
            INVALID,
            prefix,
        ),
        (
            "missing-sidecar-descriptor",
            MissingSidecarDescriptor,
            INVALID,
            prefix,
        ),
        (
            "different-sidecar-path",
            CrossedSidecarPath,
            INVALID,
            prefix,
        ),
        (
            "different-sidecar-count",
            CrossedSidecarCount,
            INVALID,
            prefix,
        ),
        (
            "different-sidecar-digest",
            CrossedSidecarDigest,
            INVALID,
            prefix,
        ),
        (
            "missing-sidecar-bytes",
            MissingSidecarBytes,
            STORAGE,
            &[INSPECT, RECEIPT, JOURNAL, SIDECAR],
        ),
        (
            "different-sidecar-bytes",
            ChangedSidecarBytes,
            INVALID,
            &[INSPECT, RECEIPT, JOURNAL, SIDECAR],
        ),
    ] {
        let fixture = Fixture::new(true, true);
        fixture.edit(edit);
        cases.push(fixture.observe(name, expected, trace));
    }
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_RETAINED_RESULT_ORACLE") {
        serde_json::to_writer(fs::File::create_new(path).unwrap(), &cases).unwrap();
    }
}
