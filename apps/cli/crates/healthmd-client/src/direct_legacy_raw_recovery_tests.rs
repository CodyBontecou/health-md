use super::*;
use healthmd_protocol::{
    models as ios,
    transfer::{request_fingerprint, sha256_hex},
};
use tokio::sync::Notify;

const DATE: &str = "2026-07-23";

fn raw_request() -> ExportRequest {
    ExportRequest {
        protocol_version: 1,
        job_id: SwiftUuid(Uuid::new_v4()),
        created_at: Utc::now().with_nanosecond(0).unwrap(),
        date_selection: ios::DateSelection::Exact(ios::ExactDateSelection {
            start: DATE.into(),
            end: DATE.into(),
        }),
        settings_policy: SettingsPolicy::RequestedDatesOnly,
        profile_reference: None,
        response_mode: ResponseMode::RawJson,
        raw_profile: Some(RawProfile::HealthDataProjection),
        canonical_selection: Some(ios::CanonicalSelection {
            metric_ids: vec!["sleep_total".into()],
            categories: vec!["Sleep".into()],
            source_ids: vec!["apple_health".into()],
            object_paths: vec![],
            field_pointers: vec![],
            all_metrics: false,
            detail_level: ios::DetailLevel::Summary,
        }),
        destination: None,
    }
}

#[tokio::test]
#[ignore = "requires the pinned TypeScript runner and a synthetic localhost peer"]
async fn synthetic_private_v1_raw_reconciles_the_complete_native_artifact() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary).with_private_legacy_recovery(private_direct_test_runner());
    let trust = pair_fake_ios(&client).await;
    let request = raw_request();
    let id = request.job_id.0;
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    jobs.save(&JobRecord::new(request.clone())).unwrap();
    let binding = PeerBinding {
        source_installation_id: trust.installation_id,
        destination_installation_id: client.identity.installation_id,
    };
    let accepted = ios::ExportAccepted {
        job_id: request.job_id,
        accepted_at: request.created_at,
        peer_binding: binding.clone(),
        resolved_date_identifiers: vec![DATE.into()],
        source_device_name: trust.display_name.clone(),
        source_time_zone_identifier: "UTC".into(),
        resolved_canonical_selection: request.canonical_selection.clone(),
        history_observation: None,
    };
    let session = ios::TransferSession {
        protocol_version: 1,
        session_id: SwiftUuid(Uuid::new_v4()),
        job_id: request.job_id,
        request_fingerprint: request_fingerprint(&request).unwrap(),
        peer_binding: binding,
        partition_target_bytes: 48 * 1024 * 1024,
        created_at: request.created_at,
    };
    let data = serde_json::to_vec(&json!({"schema":"healthmd.health_data","schema_version":7,"date":DATE,"raw_capture_status":"complete"})).unwrap();
    let digest = sha256_hex(&data);
    let byte_count = i64::try_from(data.len()).unwrap();
    let manifest = ios::RawDayManifest {
        job_id: request.job_id,
        date: DATE.into(),
        status: "complete".into(),
        capture_status: Some("complete".into()),
        sample_count: 0,
        record_count: 0,
        query_status_counts: Default::default(),
        integrity_warning_count: 0,
        integrity_warning_codes: vec![],
        partial_failure_count: 0,
        partial_failure_types: vec![],
        failure_code: None,
        health_data_byte_count: byte_count,
        health_data_sha256: Some(digest.clone()),
    };
    let open = ios::TransferOpen {
        session: session.clone(),
        partition: ios::TransferPartition {
            index: 0,
            transfer_id: SwiftUuid(Uuid::new_v4()),
            source_dates: vec![DATE.into()],
            byte_count,
            chunk_count: 1,
            sha256: digest.clone(),
            previous_sha256: None,
            item_segment: Some(ios::TransferItemSegment {
                item_id: DATE.into(),
                offset: 0,
                item_byte_count: byte_count,
                is_final_segment: true,
            }),
        },
    };
    let finalize = ios::TransferFinalize {
        session_id: session.session_id,
        job_id: request.job_id,
        request_fingerprint: session.request_fingerprint.clone(),
        total_partitions: 1,
        total_bytes: byte_count,
        final_partition_sha256: Some(digest.clone()),
        outcome: None,
    };
    let mut receiver = RawReceiver::new(client.layout.clone(), jobs.clone());
    receiver
        .prepare(request.clone(), accepted.clone(), session.clone())
        .unwrap();
    receiver.store_manifest(manifest.clone()).unwrap();
    receiver.disposition(open.clone()).unwrap();
    receiver
        .receive_chunk(ios::TransferChunk {
            transfer_id: open.partition.transfer_id,
            sequence: 1,
            data: data.clone(),
            sha256: digest.clone(),
        })
        .unwrap();
    receiver
        .commit_partition(ios::TransferPartitionComplete {
            session_id: session.session_id,
            job_id: request.job_id,
            partition_index: 0,
            transfer_id: open.partition.transfer_id,
            partition_sha256: digest,
        })
        .unwrap();
    let incumbent = receiver.finalize(&finalize).unwrap();
    let bytes = fs::read(&incumbent.path).unwrap();
    let spool = client
        .layout
        .corpus_sessions_dir()
        .join(id.to_string())
        .join("partition-00000000.bin");
    let metadata = fs::symlink_metadata(&spool).unwrap();
    assert_eq!(
        jobs.load(id).unwrap().state,
        JobState::AwaitingPeerAcknowledgement
    );
    drop(receiver);

    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let resume = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.resume_raw(
            id,
            Some(trust.installation_id.0),
            port,
            Duration::from_secs(8),
        ),
    );
    let peer = async {
        let (mut channel, _) =
            connect_fake_mobile(port, 1, &trust.display_name, None, Some(&trust)).await;
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
                &trust,
                PeerPlatform::Ios,
                vec![1, 3],
                None,
            ))))
            .await
            .unwrap();
        receive_cli_hello(&mut channel).await;
        assert_eq!(
            receive_message(&mut channel, Duration::from_secs(8))
                .await
                .unwrap(),
            DirectMessage::ExportRequest(Unlabeled::from(request.clone()))
        );
        for message in [
            DirectMessage::ExportAccepted(Unlabeled::from(accepted)),
            DirectMessage::TransferSession(Unlabeled::from(session)),
            DirectMessage::RawDayManifest(Unlabeled::from(manifest)),
            DirectMessage::TransferOpen(Unlabeled::from(open)),
        ] {
            channel.send(&message).await.unwrap();
        }
        let DirectMessage::TransferDisposition(Unlabeled { value }) =
            receive_message(&mut channel, Duration::from_secs(8))
                .await
                .unwrap()
        else {
            panic!("expected disposition of the persisted partition");
        };
        assert_eq!(
            value.disposition,
            ios::TransferDispositionKind::AlreadyCommitted
        );
        channel
            .send(&DirectMessage::TransferFinalize(Unlabeled::from(
                finalize.clone(),
            )))
            .await
            .unwrap();
        assert_eq!(
            receive_message(&mut channel, Duration::from_secs(8))
                .await
                .unwrap(),
            DirectMessage::TransferFinalAcknowledgement(Unlabeled::from(
                RawReceiver::final_acknowledgement(&finalize, &incumbent)
            ))
        );
        assert_eq!(
            jobs.load(id).unwrap().state,
            JobState::AwaitingPeerAcknowledgement
        );
        channel
            .send(&DirectMessage::CompletionConfirmed(JobIdPayload {
                job_id: request.job_id,
            }))
            .await
            .unwrap();
    };
    let (completed, ()) = tokio::time::timeout(Duration::from_secs(40), async {
        tokio::join!(resume, peer)
    })
    .await
    .unwrap();
    assert_eq!(completed.unwrap().artifact, incumbent);
    assert_eq!(fs::read(&incumbent.path).unwrap(), bytes);
    assert_unchanged_android_resume_artifact(&spool, &data, &metadata);
    assert_eq!(jobs.load(id).unwrap().state, JobState::Completed);
    let cached = SYNTHETIC_RESUME_LISTENER
        .scope(
            std::cell::RefCell::new(None),
            client.resume_raw(id, Some(trust.installation_id.0), 0, Duration::ZERO),
        )
        .await
        .unwrap();
    assert_eq!(cached.artifact, incumbent);
}

#[tokio::test]
#[ignore = "requires the pinned TypeScript runner"]
async fn synthetic_private_v1_raw_cancellation_wins_during_planning() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary).with_private_legacy_recovery(private_direct_test_runner());
    let trust = pair_fake_ios(&client).await;
    let request = raw_request();
    let id = request.job_id.0;
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    let mut record = JobRecord::new(request);
    record.state = JobState::Paused;
    record.peer_binding = Some(PeerBinding {
        source_installation_id: trust.installation_id,
        destination_installation_id: client.identity.installation_id,
    });
    jobs.save(&record).unwrap();
    let sent = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let wait = SYNTHETIC_RECOVERY_PLAN.scope(
        (Arc::clone(&sent), Arc::clone(&release)),
        SYNTHETIC_RESUME_LISTENER.scope(
            std::cell::RefCell::new(None),
            client.resume_raw(id, Some(trust.installation_id.0), 0, Duration::from_secs(5)),
        ),
    );
    let cancel = async {
        sent.notified().await;
        client
            .request_job_cancellation(id, Some(trust.installation_id.0))
            .unwrap();
        release.notify_one();
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(35), async {
        tokio::join!(wait, cancel)
    })
    .await
    .unwrap();
    assert!(matches!(result, Err(ClientError::JobNotResumable(job, _)) if job == id));
    let retained = jobs.load(id).unwrap();
    assert_eq!(retained.state, JobState::CancellationPending);
    assert_eq!(retained.request, record.request);
    assert_eq!(retained.peer_binding, record.peer_binding);
    assert!(jobs.cancellation_requested(id));
}
