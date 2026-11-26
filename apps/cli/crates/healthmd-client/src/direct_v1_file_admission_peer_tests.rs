use super::*;
use crate::direct::v1_file_admission_shadow::{FILE_ADMISSION_SHADOW, FileAdmissionShadow};
use healthmd_protocol::notes::ScopedDailyNotePolicy;

#[allow(clippy::too_many_lines)]
async fn assert_frozen_skip_reconnect() {
    let temporary = TempDir::new().unwrap();
    let credentials = MemoryCredentials::default();
    let client = test_client_with_credentials(&temporary, credentials.clone());
    let trust = pair_fake_ios(&client).await;
    let destination = temporary.path().join("destination");
    fs::create_dir(&destination).unwrap();
    let mut exchange = Exchange::new(&client, &trust, &destination);
    let body = crate::test_support::scoped_note_patch(false).into_bytes();
    let digest = sha256_hex(&body);
    exchange.manifest.relative_path = "Daily/2026-07-23.md".into();
    exchange.manifest.write_mode = ios::FileWriteMode::MergeMarkdownPreservingPreamble;
    exchange.manifest.scoped_note_policy = Some(ScopedDailyNotePolicy {
        version: 1,
        record_profile: "apple-v11".into(),
        owner_date: DATE.into(),
        calendar_timezone: "UTC".into(),
        create_if_missing: false,
        inject_sections: true,
    });
    exchange.manifest.byte_count = i64::try_from(body.len()).unwrap();
    exchange.manifest.sha256.clone_from(&digest);
    exchange.finalize.total_bytes = exchange.manifest.byte_count;
    exchange.finalize.final_partition_sha256 = Some(digest.clone());
    let job = exchange.request.job_id.0;
    let timeout = Duration::from_secs(65);
    let (listener, port) = bound_listener().await;
    let export = SYNTHETIC_RESUME_LISTENER.scope(
        RefCell::new(Some(listener)),
        client.export_files(
            exchange.request.clone(),
            Some(trust.installation_id.0),
            port,
            timeout,
        ),
    );
    let peer = async {
        let mut channel = exchange.connect(port, &trust).await;
        let partition = stage_partition(
            &mut channel,
            &exchange.session,
            body.clone(),
            exchange.manifest.file_id.0.to_string(),
            &digest,
            0,
        )
        .await;
        let DirectMessage::TransferFinalAcknowledgement(Unlabeled { value: ack }) =
            exchange.finalize(&mut channel).await.unwrap()
        else {
            panic!("expected native acknowledgement of the frozen skip")
        };
        assert!(ack.accepted);
        drop(channel);
        (partition, ack)
    };
    let (initial, (partition, original_ack)) = tokio::join!(export, peer);
    assert!(matches!(initial, Err(ClientError::ExportPaused(id)) if id == job));
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    let retained = jobs.load(job).unwrap();
    assert_eq!(retained.state, JobState::AwaitingPeerAcknowledgement);
    let spool = client.layout.corpus_sessions_dir().join(job.to_string());
    let journal_path = spool.join("file-journal.json");
    let journal = fs::read(&journal_path).unwrap();
    let snapshot: serde_json::Value = serde_json::from_slice(&journal).unwrap();
    assert_eq!(snapshot["skippedNotes"], json!([exchange.manifest.file_id]));
    assert_eq!(snapshot["commitPlans"], json!({}));
    assert!(!destination.join("Daily").exists());
    let receipt_path = client
        .layout
        .response_spools_dir()
        .join(job.to_string())
        .join("file-receipt.json");
    let receipt = fs::read(&receipt_path).unwrap();
    assert_eq!(
        original_ack.response_sha256.as_deref(),
        Some(sha256_hex(&receipt).as_str())
    );
    let partition_path = spool.join("file-partition-00000000.bin");
    let partition_before = fs::symlink_metadata(&partition_path).unwrap();

    let target = destination.join(&exchange.manifest.relative_path);
    fs::create_dir(destination.join("Daily")).unwrap();
    fs::write(&target, OWNER_EDIT).unwrap();
    let metadata = fs::symlink_metadata(&target).unwrap();

    drop(client);
    let client = test_client_with_credentials(&temporary, credentials);
    let (listener, port) = bound_listener().await;
    let resume = SYNTHETIC_RESUME_LISTENER.scope(
        RefCell::new(Some(listener)),
        client.resume_files(job, Some(trust.installation_id.0), port, timeout),
    );
    let peer = async {
        let mut channel = exchange.connect(port, &trust).await;
        request_partition_disposition(
            &mut channel,
            ios::TransferOpen {
                session: exchange.session.clone(),
                partition,
            },
            ios::TransferDispositionKind::AlreadyCommitted,
        )
        .await;
        assert_eq!(fs::read(&journal_path).unwrap(), journal);
        assert_eq!(
            exchange.finalize(&mut channel).await.unwrap(),
            DirectMessage::TransferFinalAcknowledgement(Unlabeled::from(original_ack)),
        );
        channel
            .send(&DirectMessage::CompletionConfirmed(ios::JobIdPayload {
                job_id: exchange.session.job_id,
            }))
            .await
            .unwrap();
    };
    let (resumed, ()) = tokio::join!(resume, peer);
    let result = resumed.unwrap();
    assert_eq!(
        result.receipt.payload.skipped_relative_paths,
        [exchange.manifest.relative_path]
    );
    assert_eq!(result.receipt.payload.files_written, 0);
    assert_eq!(jobs.load(job).unwrap().state, JobState::Completed);
    assert_eq!(fs::read(receipt_path).unwrap(), receipt);
    assert_unchanged_android_resume_artifact(&target, OWNER_EDIT, &metadata);
    assert_unchanged_android_resume_artifact(&partition_path, &body, &partition_before);
}

async fn assert_manifest_refused(case: &str) {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let destination = temporary.path().join("destination");
    fs::create_dir(&destination).unwrap();
    let mut exchange = Exchange::new(&client, &trust, &destination);
    let reason = match case {
        "invalid-path" => {
            exchange.manifest.relative_path = "malformed<name>.md".into();
            "generated relative path is invalid"
        }
        "amplification" => {
            fs::write(destination.join("day.txt"), [b'a'; 64]).unwrap();
            "existing destination exceeds bounded stage amplification"
        }
        "nonfile-leaf" => {
            fs::create_dir(destination.join("day.txt")).unwrap();
            "destination path is not a regular file"
        }
        _ => unreachable!(),
    };
    let job = exchange.request.job_id.0;
    let (listener, port) = bound_listener().await;
    let timeout = Duration::from_secs(65);
    let export = SYNTHETIC_RESUME_LISTENER.scope(
        RefCell::new(Some(listener)),
        client.export_files(
            exchange.request.clone(),
            Some(trust.installation_id.0),
            port,
            timeout,
        ),
    );
    let peer = async {
        let mut channel = exchange.connect(port, &trust).await;
        assert!(matches!(
            receive_message(&mut channel, timeout).await,
            Err(ClientError::Connection(_))
        ));
    };
    let (result, ()) = tokio::join!(export, peer);
    assert!(
        matches!(result, Err(ClientError::InvalidTransfer(message)) if message == reason),
        "{case}"
    );
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    let state = jobs.load(job).unwrap();
    assert_eq!(state.state, JobState::Paused);
    assert_eq!(state.committed_partitions, 0);
    assert!(state.response_artifact.is_none());
    let journal = client
        .layout
        .corpus_sessions_dir()
        .join(job.to_string())
        .join("file-journal.json");
    let journal: serde_json::Value = serde_json::from_slice(&fs::read(journal).unwrap()).unwrap();
    assert_eq!(journal["manifests"], json!({}));
    assert_eq!(journal["commitPlans"], json!({}));
    assert_eq!(journal["committedPartitions"], json!([]));
}

async fn assert_admission_matrix(runner: Option<v3_query_shadow::Runner>, verdict: Verdict) {
    FILE_ADMISSION_SHADOW
        .scope(
            FileAdmissionShadow {
                runner: runner.map(Arc::new),
                verdicts: RefCell::new(Vec::new()),
                observation: RefCell::new(None),
            },
            async {
                replay_matrix(None, Verdict::Unavailable).await;
                assert_actions(
                    &[
                        "store", "replay", "store", "replay", "store", "replay", "store", "replay",
                    ],
                    verdict,
                );
                assert_frozen_skip_reconnect().await;
                assert_actions(&["store", "replay"], verdict);
                for case in ["invalid-path", "amplification", "nonfile-leaf"] {
                    assert_manifest_refused(case).await;
                    assert_actions(&["invalid_transfer"], verdict);
                }
            },
        )
        .await;
}

fn assert_actions(actions: &[&'static str], verdict: Verdict) {
    FILE_ADMISSION_SHADOW.with(|shadow| {
        assert!(shadow.observation.borrow().is_none());
        assert_eq!(
            shadow.verdicts.take(),
            actions
                .iter()
                .map(|action| (*action, verdict))
                .collect::<Vec<_>>()
        );
    });
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed Direct v1 file admission bundle"]
async fn sealed_native_v1_file_admission_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_admission_matrix(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_admission_matrix(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows x64 preview slot"]
async fn windows_native_v1_file_admission_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_admission_matrix(Some(runner), expected).await;
    }
}
