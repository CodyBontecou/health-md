use super::super::v1_retained_result_shadow::{RETAINED_SHADOW, RetainedShadow};
use super::*;

use healthmd_protocol::transfer::sha256_hex;
use std::path::{Path, PathBuf};

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed retained-result bundle and synthetic peers"]
async fn sealed_native_v1_retained_result_preserves_fallback() {
    let bundle = PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_cached_results(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_cached_results(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and synthetic peers"]
async fn windows_native_v1_retained_result_preserves_fallback() {
    let slot = PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_cached_results(Some(runner), expected).await;
    }
}

#[derive(Clone, Copy, Debug)]
enum Case {
    Cached,
    MissingArtifact,
    ChangedArtifact,
    CrossedRequestFraction,
    MissingJournal,
    PartialRaw,
    MalformedReceipt,
    CrossedReceiptJob,
    CrossedSidecarPath,
    MissingSidecar,
    ChangedSidecar,
}

struct CachedResult<'a> {
    client: &'a DirectClient<MemoryCredentials>,
    trust: &'a FakeMobileTrust,
    jobs: JobStore,
    id: Uuid,
    file: bool,
    port: u16,
    artifact: PathBuf,
    journal: PathBuf,
    sidecar: PathBuf,
}

impl CachedResult<'_> {
    async fn check(&self, case: Case, shadow_verdict: Verdict) {
        let original = self.jobs.load(self.id).unwrap();
        assert_eq!(original.state, JobState::Completed);
        let mut updated = original.clone();
        let response_bytes = fs::read(&self.artifact).unwrap();
        let journal_bytes = fs::read(&self.journal).unwrap();
        let sidecar_bytes = self.file.then(|| fs::read(&self.sidecar).unwrap());
        match case {
            Case::Cached => {}
            Case::MissingArtifact => fs::remove_file(&self.artifact).unwrap(),
            Case::ChangedArtifact => {
                let mut bytes = response_bytes.clone();
                bytes[0] ^= 1;
                fs::write(&self.artifact, bytes).unwrap();
            }
            Case::CrossedRequestFraction => change_json(&self.journal, |value| {
                let instant = value["request"]["createdAt"].as_str().unwrap();
                value["request"]["createdAt"] =
                    json!(format!("{}.000000054Z", instant.strip_suffix('Z').unwrap()));
            }),
            Case::MissingJournal => fs::remove_file(&self.journal).unwrap(),
            Case::PartialRaw => change_json(&self.journal, |value| {
                value["manifests"]["2026-07-23"]["status"] = json!("partial");
            }),
            Case::MissingSidecar => fs::remove_file(&self.sidecar).unwrap(),
            Case::ChangedSidecar => fs::write(&self.sidecar, b"changed synthetic sidecar").unwrap(),
            Case::MalformedReceipt | Case::CrossedReceiptJob | Case::CrossedSidecarPath => {
                if matches!(case, Case::MalformedReceipt) {
                    fs::write(&self.artifact, b"{").unwrap();
                } else {
                    change_json(&self.artifact, |value| match case {
                        Case::CrossedReceiptJob => value["job_id"] = json!(SwiftUuid(Uuid::nil())),
                        Case::CrossedSidecarPath => {
                            value["history_sidecar"]["relative_path"] =
                                json!("other-synthetic.json")
                        }
                        _ => unreachable!(),
                    });
                }
                let bytes = fs::read(&self.artifact).unwrap();
                let saved = updated.response_artifact.as_mut().unwrap();
                saved.byte_count = i64::try_from(bytes.len()).unwrap();
                saved.sha256 = sha256_hex(&bytes);
                self.jobs.save(&updated).unwrap();
            }
        }

        let selected = Some(self.trust.installation_id.0);
        let timeout = Duration::from_secs(40);
        let result = if self.file {
            self.client
                .resume_files(self.id, selected, self.port, timeout)
                .await
                .map(|value| {
                    (
                        value.port,
                        value.receipt.response_byte_count,
                        value.receipt.response_sha256,
                        value.receipt.payload.status,
                    )
                })
        } else {
            self.client
                .resume_raw(self.id, selected, self.port, timeout)
                .await
                .map(|value| {
                    (
                        value.port,
                        value.artifact.byte_count,
                        value.artifact.sha256,
                        value.artifact.status,
                    )
                })
        };
        match case {
            Case::Cached | Case::PartialRaw => {
                let (port, bytes, sha, status) = result.unwrap();
                assert_eq!(port, self.port);
                assert_eq!(bytes, i64::try_from(response_bytes.len()).unwrap());
                assert_eq!(sha, sha256_hex(&response_bytes));
                assert_eq!(
                    status,
                    if matches!(case, Case::PartialRaw) {
                        "partial_success"
                    } else {
                        "success"
                    }
                );
            }
            Case::MissingArtifact | Case::MissingJournal | Case::MissingSidecar => {
                assert!(
                    matches!(result, Err(ClientError::Storage(_))),
                    "{case:?} {result:?}"
                );
            }
            _ => assert!(
                matches!(result, Err(ClientError::InvalidTransfer(_))),
                "{case:?} {result:?}"
            ),
        }
        assert_eq!(self.jobs.load(self.id).unwrap(), updated);
        RETAINED_SHADOW.with(|shadow| {
            assert!(shadow.observation.borrow().is_none());
            assert_eq!(
                shadow.control.verdicts.take(),
                [shadow_verdict],
                "{case:?} file={}",
                self.file
            );
        });
        fs::write(&self.artifact, response_bytes).unwrap();
        fs::write(&self.journal, journal_bytes).unwrap();
        if let Some(bytes) = sidecar_bytes {
            fs::write(&self.sidecar, bytes).unwrap();
        }
        if original != updated {
            self.jobs.save(&original).unwrap();
        }
    }
}

fn change_json(path: &Path, change: impl FnOnce(&mut serde_json::Value)) {
    let mut value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    change(&mut value);
    fs::write(path, serde_json::to_vec(&value).unwrap()).unwrap();
}

async fn assert_cached_results(runner: Option<v3_query_shadow::Runner>, expected: Verdict) {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let destination = temporary.path().join("vault");
    fs::create_dir(&destination).unwrap();
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    let occupied = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = occupied.local_addr().unwrap().port();
    let runner = runner.map(Arc::new);
    for file in [false, true] {
        let id = check_session(
            &client,
            &trust,
            &destination,
            file,
            TransferCapabilities::default(),
            Some(48 * 1024 * 1024),
            true,
            SessionControl::Finalization(finalization::Control::Observed),
        )
        .await
        .0;
        let record = jobs.load(id).unwrap();
        let saved = record.response_artifact.unwrap();
        assert!(saved.history_observation_sha256.is_some());
        let response = client.layout.response_spools_dir().join(id.to_string());
        let journal = client
            .layout
            .corpus_sessions_dir()
            .join(id.to_string())
            .join(if file {
                "file-journal.json"
            } else {
                "journal.json"
            });
        let cached = CachedResult {
            client: &client,
            trust: &trust,
            jobs: jobs.clone(),
            id,
            file,
            port,
            artifact: response.join(saved.relative_path),
            journal,
            sidecar: response.join("file-history-receipt.json"),
        };
        assert_eq!(cached.sidecar.is_file(), file);
        RETAINED_SHADOW
            .scope(
                RetainedShadow {
                    control: ControlShadow {
                        runner: runner.clone(),
                        verdicts: std::cell::RefCell::new(Vec::new()),
                    },
                    observation: std::cell::RefCell::new(None),
                },
                async {
                    for case in [
                        Case::Cached,
                        Case::MissingArtifact,
                        Case::ChangedArtifact,
                        Case::CrossedRequestFraction,
                        Case::MissingJournal,
                    ] {
                        cached.check(case, expected).await;
                    }
                    let extras = if file {
                        &[
                            Case::MalformedReceipt,
                            Case::CrossedReceiptJob,
                            Case::CrossedSidecarPath,
                            Case::MissingSidecar,
                            Case::ChangedSidecar,
                        ][..]
                    } else {
                        &[Case::PartialRaw][..]
                    };
                    for &case in extras {
                        cached.check(case, expected).await;
                    }
                },
            )
            .await;
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(30), occupied.accept())
            .await
            .is_err()
    );
}
