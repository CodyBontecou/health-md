use super::*;
use crate::file_receiver::{RETAINED_COMMIT_OBSERVATION, SYNTHETIC_V1_FILE_COMMIT_CUT};
use std::cell::RefCell;

const DATE: &str = "2026-07-23";
const BEFORE: &[u8] = b"synthetic prior";
const CONTRIBUTION: &[u8] = b"synthetic append";
const INSTALLED: &[u8] = b"synthetic prior\n\nsynthetic append";
const OWNER_EDIT: &[u8] = b"synthetic owner edit";

#[derive(Clone, Copy, Debug)]
enum ResumeCase {
    Installed,
    Prior,
    OwnerEdit,
    CorruptStage,
}

impl ResumeCase {
    fn action(self) -> &'static str {
        match self {
            Self::Installed => "record_installed",
            Self::Prior => "install_stage",
            Self::OwnerEdit | Self::CorruptStage => "invalid_transfer",
        }
    }

    fn rejection(self) -> Option<&'static str> {
        match self {
            Self::Installed | Self::Prior => None,
            Self::OwnerEdit => Some("destination changed during file commit"),
            Self::CorruptStage => Some("durable file commit stage digest changed"),
        }
    }
}

struct Exchange {
    request: ios::ExportRequest,
    accepted: ios::ExportAccepted,
    session: ios::TransferSession,
    manifest: ios::FileManifest,
    finalize: ios::TransferFinalize,
}

impl Exchange {
    fn new(
        client: &DirectClient<MemoryCredentials>,
        trust: &FakeMobileTrust,
        destination: &std::path::Path,
    ) -> Self {
        let request = ios::ExportRequest {
            protocol_version: 1,
            job_id: SwiftUuid(Uuid::new_v4()),
            created_at: Utc::now().with_nanosecond(0).unwrap(),
            date_selection: ios::DateSelection::Exact(ios::ExactDateSelection {
                start: DATE.into(),
                end: DATE.into(),
            }),
            settings_policy: ios::SettingsPolicy::CurrentIphoneSettings,
            profile_reference: None,
            response_mode: ios::ResponseMode::WriteFiles,
            raw_profile: None,
            canonical_selection: None,
            destination: Some(ios::ExportDestination {
                root_path: destination.to_str().unwrap().into(),
            }),
        };
        let binding = PeerBinding {
            source_installation_id: trust.installation_id,
            destination_installation_id: client.identity.installation_id,
        };
        let accepted = ios::ExportAccepted {
            history_observation: None,
            job_id: request.job_id,
            accepted_at: request.created_at,
            peer_binding: binding.clone(),
            resolved_date_identifiers: vec![DATE.into()],
            source_device_name: "Synthetic iPhone".into(),
            source_time_zone_identifier: "UTC".into(),
            resolved_canonical_selection: None,
        };
        let fingerprint = request_fingerprint(&request).unwrap();
        let session = ios::TransferSession {
            protocol_version: 1,
            session_id: SwiftUuid(Uuid::new_v4()),
            job_id: request.job_id,
            request_fingerprint: fingerprint.clone(),
            peer_binding: binding,
            partition_target_bytes: 48 * 1024 * 1024,
            created_at: request.created_at,
        };
        let manifest = ios::FileManifest {
            job_id: request.job_id,
            file_id: SwiftUuid(Uuid::new_v4()),
            relative_path: "day.txt".into(),
            byte_count: i64::try_from(CONTRIBUTION.len()).unwrap(),
            sha256: sha256_hex(CONTRIBUTION),
            write_mode: ios::FileWriteMode::Append,
            scoped_note_policy: None,
        };
        let finalize = ios::TransferFinalize {
            session_id: session.session_id,
            job_id: request.job_id,
            request_fingerprint: fingerprint,
            total_partitions: 1,
            total_bytes: manifest.byte_count,
            final_partition_sha256: Some(manifest.sha256.clone()),
            outcome: None,
        };
        Self {
            request,
            accepted,
            session,
            manifest,
            finalize,
        }
    }

    async fn connect(&self, port: u16, trust: &FakeMobileTrust) -> SecureChannel {
        let (mut channel, _) =
            connect_fake_mobile(port, 1, &trust.display_name, None, Some(trust)).await;
        let mut hello = mobile_capabilities(trust, PeerPlatform::Ios, vec![1, 3], None);
        hello.transfer.preferred_partition_bytes = self.session.partition_target_bytes;
        if self.manifest.scoped_note_policy.is_some() {
            hello.scoped_daily_note_versions = Some(vec![1]);
        }
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(hello)))
            .await
            .unwrap();
        let _ = receive_cli_hello(&mut channel).await;
        assert_eq!(
            receive_message(&mut channel, Duration::from_secs(40))
                .await
                .unwrap(),
            DirectMessage::ExportRequest(Unlabeled::from(self.request.clone())),
        );
        for frame in [
            DirectMessage::ExportAccepted(Unlabeled::from(self.accepted.clone())),
            DirectMessage::TransferSession(Unlabeled::from(self.session.clone())),
            DirectMessage::FileManifest(Unlabeled::from(self.manifest.clone())),
        ] {
            channel.send(&frame).await.unwrap();
        }
        channel
    }

    async fn finalize(&self, channel: &mut SecureChannel) -> Result<DirectMessage, ClientError> {
        channel
            .send(&DirectMessage::TransferFinalize(Unlabeled::from(
                self.finalize.clone(),
            )))
            .await
            .unwrap();
        receive_message(channel, Duration::from_secs(40)).await
    }
}

async fn bound_listener() -> (TcpListener, u16) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    (listener, port)
}

#[allow(clippy::too_many_lines)]
async fn assert_reconnect(
    runner: Option<Arc<v3_query_shadow::Runner>>,
    verdict: Verdict,
    case: ResumeCase,
) {
    let temporary = TempDir::new().unwrap();
    let credentials = MemoryCredentials::default();
    let client = test_client_with_credentials(&temporary, credentials.clone());
    let trust = pair_fake_ios(&client).await;
    let destination = temporary.path().join("destination");
    fs::create_dir(&destination).unwrap();
    let target = destination.join("day.txt");
    fs::write(&target, BEFORE).unwrap();
    let sibling = destination.join("unrelated.txt");
    fs::write(&sibling, b"synthetic sibling").unwrap();

    let exchange = Exchange::new(&client, &trust, &destination);
    let job = exchange.request.job_id.0;
    let timeout = Duration::from_secs(65);
    let (listener, port) = bound_listener().await;
    let export = SYNTHETIC_V1_FILE_COMMIT_CUT.scope(
        job,
        SYNTHETIC_RESUME_LISTENER.scope(
            RefCell::new(Some(listener)),
            client.export_files(
                exchange.request.clone(),
                Some(trust.installation_id.0),
                port,
                timeout,
            ),
        ),
    );
    let peer = async {
        let mut channel = exchange.connect(port, &trust).await;
        let partition = stage_partition(
            &mut channel,
            &exchange.session,
            CONTRIBUTION.to_vec(),
            exchange.manifest.file_id.0.to_string(),
            &exchange.manifest.sha256,
            0,
        )
        .await;
        assert_eq!(fs::read(&target).unwrap(), BEFORE);
        assert!(matches!(
            exchange.finalize(&mut channel).await,
            Err(ClientError::Connection(_))
        ));
        partition
    };
    let (first, partition) = tokio::join!(export, peer);
    assert!(
        matches!(first, Err(ClientError::ExportPaused(id)) if id == job),
        "{case:?}"
    );
    assert_eq!(fs::read(&target).unwrap(), INSTALLED);
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    let paused = jobs.load(job).unwrap();
    assert_eq!(paused.state, JobState::Paused);
    assert_eq!(paused.session_id, Some(exchange.session.session_id));
    assert_eq!(paused.committed_partitions, 1);
    assert_eq!(paused.committed_bytes, exchange.manifest.byte_count);
    assert!(paused.response_artifact.is_none());
    let spool = client.layout.corpus_sessions_dir().join(job.to_string());
    let file_id = exchange.manifest.file_id.0.to_string();
    let stage = spool.join(format!("file-output-{file_id}.stage"));
    let source = spool.join(format!("file-source-{file_id}.bin"));
    let partition_file = spool.join("file-partition-00000000.bin");
    let journal_path = spool.join("file-journal.json");
    let journal_bytes = fs::read(&journal_path).unwrap();
    let journal: serde_json::Value = serde_json::from_slice(&journal_bytes).unwrap();
    let plan_key = exchange.manifest.file_id.to_string();
    assert_eq!(journal["commitPlans"][&plan_key]["committed"], false);
    assert_eq!(
        journal["commitPlans"][&plan_key]["beforeSHA256"],
        sha256_hex(BEFORE)
    );
    assert_eq!(
        journal["commitPlans"][&plan_key]["afterSHA256"],
        sha256_hex(INSTALLED)
    );
    assert_eq!(fs::read(&stage).unwrap(), INSTALLED);
    let receipt_path = client
        .layout
        .response_spools_dir()
        .join(job.to_string())
        .join("file-receipt.json");
    assert!(!receipt_path.exists());

    match case {
        ResumeCase::Installed => (),
        ResumeCase::Prior => fs::write(&target, BEFORE).unwrap(),
        ResumeCase::OwnerEdit => fs::write(&target, OWNER_EDIT).unwrap(),
        ResumeCase::CorruptStage => fs::write(&stage, b"synthetic corrupt stage").unwrap(),
    }
    let target_before = fs::symlink_metadata(&target).unwrap();
    let stage_before = fs::symlink_metadata(&stage).unwrap();
    let source_before = fs::symlink_metadata(&source).unwrap();
    let partition_before = fs::symlink_metadata(&partition_file).unwrap();
    let stage_bytes = fs::read(&stage).unwrap();
    let target_bytes = fs::read(&target).unwrap();

    drop(client);
    let client = test_client_with_credentials(&temporary, credentials);
    assert_eq!(jobs.load(job).unwrap(), paused);
    let (listener, port) = bound_listener().await;
    let resume = RETAINED_COMMIT_OBSERVATION.scope(RefCell::new(None), async {
        let result = SYNTHETIC_RESUME_LISTENER
            .scope(
                RefCell::new(Some(listener)),
                client.resume_files(job, Some(trust.installation_id.0), port, timeout),
            )
            .await;
        let observation = RETAINED_COMMIT_OBSERVATION.with(|event| event.take())
            .unwrap_or_else(|| panic!("authenticated replay did not reach the retained commit for {case:?}: {result:?}"));
        (result, observation)
    });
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
        assert_eq!(fs::read(&journal_path).unwrap(), journal_bytes);
        let reply = exchange.finalize(&mut channel).await;
        if case.rejection().is_some() {
            assert!(matches!(reply, Err(ClientError::Connection(_))));
            return None;
        }
        let DirectMessage::TransferFinalAcknowledgement(Unlabeled { value: ack }) = reply.unwrap()
        else {
            panic!("expected native final acknowledgement after reconnect")
        };
        assert!(ack.accepted);
        assert_eq!(ack.job_id, exchange.session.job_id);
        assert_eq!(ack.session_id, exchange.session.session_id);
        assert_eq!(ack.total_bytes, exchange.manifest.byte_count);
        assert_eq!(ack.total_partitions, 1);
        assert_eq!(
            ack.final_partition_sha256,
            exchange.finalize.final_partition_sha256
        );
        let persisted = fs::read(&receipt_path).unwrap();
        assert_eq!(
            ack.response_byte_count,
            Some(i64::try_from(persisted.len()).unwrap())
        );
        assert_eq!(
            ack.response_sha256.as_deref(),
            Some(sha256_hex(&persisted).as_str())
        );
        assert_eq!(
            jobs.load(job).unwrap().state,
            JobState::AwaitingPeerAcknowledgement
        );
        channel
            .send(&DirectMessage::CompletionConfirmed(ios::JobIdPayload {
                job_id: exchange.session.job_id,
            }))
            .await
            .unwrap();
        Some(ack)
    };
    let ((result, input), acknowledgement) = tokio::join!(resume, peer);
    assert_eq!(
        input,
        json!({
            "disposition": "retained",
            "beforeSha256": sha256_hex(BEFORE),
            "afterSha256": sha256_hex(INSTALLED),
            "currentSha256": sha256_hex(&target_bytes),
            "committed": false,
            "stage": {"status":"verified","byteCount":stage_bytes.len().to_string(),"sha256":sha256_hex(&stage_bytes)},
        })
    );
    let frame = json!({"version":1,"role":"direct_v1_file_commit_compare","input":input});
    assert_eq!(
        v3_query_shadow::replay_with(runner, vec![frame], json!({"action":case.action()})).await,
        verdict,
        "{case:?}",
    );
    match case.rejection() {
        Some(reason) => {
            assert!(
                matches!(result, Err(ClientError::InvalidTransfer(message)) if message == reason),
                "{case:?}"
            );
            assert!(acknowledgement.is_none() && !receipt_path.exists());
            assert_eq!(jobs.load(job).unwrap().state, JobState::Paused);
            assert_eq!(fs::read(&journal_path).unwrap(), journal_bytes);
        }
        None => {
            assert_eq!(result.unwrap().receipt.response_path, receipt_path);
            assert_eq!(fs::read(&target).unwrap(), INSTALLED);
            let retained = jobs.load(job).unwrap();
            assert_eq!(retained.state, JobState::Completed);
            assert_eq!(
                retained.response_artifact.unwrap().sha256,
                acknowledgement.unwrap().response_sha256.unwrap()
            );
            let mut committed: serde_json::Value =
                serde_json::from_slice(&fs::read(&journal_path).unwrap()).unwrap();
            assert_eq!(committed["commitPlans"][&plan_key]["committed"], true);
            committed["commitPlans"][&plan_key]["committed"] = json!(false);
            committed["updatedAt"] = journal["updatedAt"].clone();
            assert_eq!(committed, journal);
        }
    }
    if !matches!(case, ResumeCase::Prior) {
        assert_unchanged_android_resume_artifact(&target, &target_bytes, &target_before);
    }
    assert_unchanged_android_resume_artifact(&stage, &stage_bytes, &stage_before);
    assert_unchanged_android_resume_artifact(&source, CONTRIBUTION, &source_before);
    assert_unchanged_android_resume_artifact(&partition_file, CONTRIBUTION, &partition_before);
    assert_eq!(fs::read(sibling).unwrap(), b"synthetic sibling");
}

async fn replay_matrix(runner: Option<v3_query_shadow::Runner>, verdict: Verdict) {
    let runner = runner.map(Arc::new);
    for case in [
        ResumeCase::Installed,
        ResumeCase::Prior,
        ResumeCase::OwnerEdit,
        ResumeCase::CorruptStage,
    ] {
        assert_reconnect(runner.clone(), verdict, case).await;
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed Direct v1 generated-file replay bundle"]
async fn sealed_native_v1_encrypted_file_commit_reconnect() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    replay_matrix(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    replay_matrix(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows x64 preview slot"]
async fn windows_native_v1_encrypted_file_commit_reconnect() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        replay_matrix(Some(runner), expected).await;
    }
}

#[path = "direct_v1_file_admission_peer_tests.rs"]
mod file_admission;
