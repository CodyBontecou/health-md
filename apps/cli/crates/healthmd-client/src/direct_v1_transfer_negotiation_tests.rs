use super::v1_partition_progress_shadow::{PROGRESS_SHADOW, ProgressShadow};
use super::v1_partition_shadow::{PARTITION_SHADOW, PartitionShadow};
use super::v1_session_shadow::SESSION_SHADOW;
use super::*;
use healthmd_protocol::{models as ios, transfer::request_fingerprint, wire::TransferCapabilities};
use v3_query_shadow::{ControlShadow, EXPORT_WIRE_SHADOW, TRANSFER_SHADOW, Verdict};

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an explicitly sealed private transfer bundle and synthetic peers"]
async fn sealed_native_v1_transfer_negotiation_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_transfer_shadow(Some(runner), true).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_transfer_shadow(crossed.ok(), false).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected native Windows slot and synthetic peers"]
async fn windows_native_v1_transfer_negotiation_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, available) in [(manifest, true), ("0".repeat(64), false)] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_transfer_shadow(Some(runner), available).await;
    }
}

async fn assert_transfer_shadow(runner: Option<v3_query_shadow::Runner>, available: bool) {
    let verdicts = TRANSFER_SHADOW
        .scope(
            ControlShadow {
                runner: runner.map(Arc::new),
                verdicts: std::cell::RefCell::new(Vec::new()),
            },
            async {
                exercise_transfer_exports().await;
                TRANSFER_SHADOW.with(|shadow| shadow.verdicts.take())
            },
        )
        .await;
    let expected = if available {
        Verdict::Matched
    } else {
        Verdict::Unavailable
    };
    assert_eq!(verdicts, [expected; 7]);
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an explicitly sealed private request wire bundle and synthetic peers"]
async fn sealed_native_v1_export_request_wire_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_request_wire_shadow(Some(runner), true).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_request_wire_shadow(crossed.ok(), false).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected native Windows slot and synthetic peers"]
async fn windows_native_v1_export_request_wire_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, available) in [(manifest, true), ("0".repeat(64), false)] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_request_wire_shadow(Some(runner), available).await;
    }
}

async fn assert_request_wire_shadow(runner: Option<v3_query_shadow::Runner>, available: bool) {
    let verdicts = EXPORT_WIRE_SHADOW
        .scope(
            ControlShadow {
                runner: runner.map(Arc::new),
                verdicts: std::cell::RefCell::new(Vec::new()),
            },
            async {
                exercise_transfer_exports().await;
                EXPORT_WIRE_SHADOW.with(|shadow| shadow.verdicts.take())
            },
        )
        .await;
    let expected = if available {
        Verdict::Matched
    } else {
        Verdict::Unavailable
    };
    assert_eq!(verdicts, [expected; 5]);
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an explicitly sealed private session bundle and synthetic peers"]
async fn sealed_native_v1_session_binding_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_session_shadow(Some(runner), true).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_session_shadow(crossed.ok(), false).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected native Windows slot and synthetic peers"]
async fn windows_native_v1_session_binding_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, available) in [(manifest, true), ("0".repeat(64), false)] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_session_shadow(Some(runner), available).await;
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SessionControl {
    Standard,
    BoundHistory,
    CrossedHistoryDay,
    CrossedPeer,
    CrossedFingerprint,
    MissingAcceptance,
    PartitionReplay,
    PartitionReject,
    ChunkWrongSequence,
    CompletionExtraChunk,
    CompletionChangedSpool,
    CompletionMissingSpool,
    Finalization(finalization::Control),
}

impl SessionControl {
    fn progress_rejection(self) -> bool {
        matches!(
            self,
            Self::ChunkWrongSequence
                | Self::CompletionExtraChunk
                | Self::CompletionChangedSpool
                | Self::CompletionMissingSpool
        )
    }
}

async fn assert_session_shadow(runner: Option<v3_query_shadow::Runner>, available: bool) {
    let observed = SESSION_SHADOW
        .scope(
            ControlShadow {
                runner: runner.map(Arc::new),
                verdicts: std::cell::RefCell::new(Vec::new()),
            },
            async {
                exercise_transfer_exports().await;
                let temporary = TempDir::new().unwrap();
                let client = test_client(&temporary);
                let trust = pair_fake_ios(&client).await;
                let destination = temporary.path().join("vault");
                fs::create_dir(&destination).unwrap();
                for (file_mode, control) in [
                    (false, SessionControl::BoundHistory),
                    (true, SessionControl::BoundHistory),
                    (false, SessionControl::MissingAcceptance),
                    (true, SessionControl::CrossedPeer),
                    (false, SessionControl::CrossedFingerprint),
                    (true, SessionControl::CrossedHistoryDay),
                ] {
                    check_session(
                        &client,
                        &trust,
                        &destination,
                        file_mode,
                        TransferCapabilities::default(),
                        Some(48 * 1024 * 1024),
                        control == SessionControl::BoundHistory,
                        control,
                    )
                    .await;
                }
                assert_eq!(fs::read_dir(destination).unwrap().count(), 0);
                SESSION_SHADOW.with(|shadow| shadow.verdicts.take())
            },
        )
        .await;
    let verdict = if available {
        Verdict::Matched
    } else {
        Verdict::Unavailable
    };
    assert_eq!(observed, [verdict; 11]);
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed private partition bundle and synthetic peers"]
async fn sealed_native_v1_partition_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_partition_shadow(Some(runner), true).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_partition_shadow(crossed.ok(), false).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and synthetic peers"]
async fn windows_native_v1_partition_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, available) in [(manifest, true), ("0".repeat(64), false)] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_partition_shadow(Some(runner), available).await;
    }
}

async fn assert_partition_shadow(runner: Option<v3_query_shadow::Runner>, available: bool) {
    let observed = PARTITION_SHADOW
        .scope(
            PartitionShadow {
                control: ControlShadow {
                    runner: runner.map(Arc::new),
                    verdicts: std::cell::RefCell::new(Vec::new()),
                },
                pending: std::cell::RefCell::new(None),
            },
            async {
                let temporary = TempDir::new().unwrap();
                let client = test_client(&temporary);
                let trust = pair_fake_ios(&client).await;
                let destination = temporary.path().join("vault");
                fs::create_dir(&destination).unwrap();
                for file in [false, true] {
                    for control in [
                        SessionControl::PartitionReplay,
                        SessionControl::PartitionReject,
                    ] {
                        check_session(
                            &client,
                            &trust,
                            &destination,
                            file,
                            TransferCapabilities::default(),
                            Some(48 * 1024 * 1024),
                            true,
                            control,
                        )
                        .await;
                    }
                }
                assert_eq!(fs::read_dir(destination).unwrap().count(), 0);
                PARTITION_SHADOW.with(|shadow| {
                    assert!(shadow.pending.borrow().is_none());
                    shadow.control.verdicts.take()
                })
            },
        )
        .await;
    let verdict = if available {
        Verdict::Matched
    } else {
        Verdict::Unavailable
    };
    assert_eq!(observed, [verdict; 10]);
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed private chunk and completion bundle and synthetic peers"]
async fn sealed_native_v1_partition_progress_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_progress_shadow(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_progress_shadow(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and synthetic peers"]
async fn windows_native_v1_partition_progress_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_progress_shadow(Some(runner), expected).await;
    }
}

async fn assert_progress_shadow(runner: Option<v3_query_shadow::Runner>, expected: Verdict) {
    PROGRESS_SHADOW
        .scope(
            ProgressShadow {
                control: ControlShadow {
                    runner: runner.map(Arc::new),
                    verdicts: std::cell::RefCell::new(Vec::new()),
                },
                frame: std::cell::RefCell::new(None),
                append: std::cell::RefCell::new(None),
            },
            async {
                let temporary = TempDir::new().unwrap();
                let client = test_client(&temporary);
                let trust = pair_fake_ios(&client).await;
                let destination = temporary.path().join("vault");
                fs::create_dir(&destination).unwrap();
                for file in [false, true] {
                    for (control, comparisons) in [
                        (SessionControl::PartitionReplay, 4),
                        (SessionControl::ChunkWrongSequence, 1),
                        (SessionControl::CompletionExtraChunk, 3),
                        (SessionControl::CompletionChangedSpool, 2),
                        (SessionControl::CompletionMissingSpool, 2),
                    ] {
                        check_session(
                            &client,
                            &trust,
                            &destination,
                            file,
                            TransferCapabilities::default(),
                            Some(48 * 1024 * 1024),
                            true,
                            control,
                        )
                        .await;
                        PROGRESS_SHADOW.with(|shadow| {
                            assert!(shadow.frame.borrow().is_none());
                            assert!(shadow.append.borrow().is_none());
                            assert_eq!(shadow.control.verdicts.take(), vec![expected; comparisons]);
                        });
                    }
                }
                assert_eq!(fs::read_dir(destination).unwrap().count(), 0);
            },
        )
        .await;
}

async fn exercise_transfer_exports() {
    const MIB: i64 = 1024 * 1024;
    let low = TransferCapabilities {
        maximum_partition_bytes: 40 * MIB,
        preferred_partition_bytes: i64::MAX,
        maximum_in_flight_chunks: 0,
        ..Default::default()
    };
    let high = TransferCapabilities {
        minimum_partition_bytes: 56 * MIB,
        preferred_partition_bytes: i64::MIN,
        maximum_in_flight_chunks: 15,
        ..Default::default()
    };
    let wrong_frame = TransferCapabilities {
        binary_frame_versions: vec![2],
        ..Default::default()
    };
    let disjoint = TransferCapabilities {
        minimum_partition_bytes: 65 * MIB,
        maximum_partition_bytes: 66 * MIB,
        ..Default::default()
    };
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let destination = temporary.path().join("vault");
    fs::create_dir(&destination).unwrap();
    for (file_mode, offer, offered_target, persists) in [
        (false, low.clone(), Some(40 * MIB), true),
        (false, low, Some(41 * MIB), false),
        (false, wrong_frame, None, false),
        (true, high.clone(), Some(56 * MIB), true),
        (true, high, Some(55 * MIB), false),
        (true, disjoint, None, false),
    ] {
        check_session(
            &client,
            &trust,
            &destination,
            file_mode,
            offer,
            offered_target,
            persists,
            SessionControl::Standard,
        )
        .await;
    }
    assert_eq!(fs::read_dir(destination).unwrap().count(), 0);
    check_ios_scoped_note_export(None).await;
}

#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
async fn check_session(
    client: &DirectClient<MemoryCredentials>,
    trust: &FakeMobileTrust,
    destination: &std::path::Path,
    file_mode: bool,
    offer: TransferCapabilities,
    offered_target: Option<i64>,
    persists: bool,
    control: SessionControl,
) -> SwiftUuid {
    const DATE: &str = "2026-07-23";
    let id = SwiftUuid(Uuid::new_v4());
    let request = ExportRequest {
        protocol_version: 1,
        job_id: id,
        created_at: Utc::now().with_nanosecond(0).unwrap(),
        date_selection: ios::DateSelection::Exact(ios::ExactDateSelection {
            start: DATE.into(),
            end: DATE.into(),
        }),
        settings_policy: if file_mode {
            SettingsPolicy::Profile
        } else {
            SettingsPolicy::RequestedDatesOnly
        },
        profile_reference: file_mode.then(|| ios::ProfileReference {
            profile_id: "22222222-2222-4222-8222-222222222222".into(),
            name: persists.then(|| "Synthetic β/weekly".into()),
        }),
        response_mode: if file_mode {
            ResponseMode::WriteFiles
        } else {
            ResponseMode::RawJson
        },
        raw_profile: (!file_mode).then_some(
            if persists
                && control != SessionControl::Finalization(finalization::Control::RawProjection)
            {
                RawProfile::CanonicalSourceRecordsV1
            } else {
                RawProfile::HealthDataProjection
            },
        ),
        canonical_selection: None,
        destination: file_mode.then(|| ios::ExportDestination {
            root_path: destination.to_str().unwrap().into(),
        }),
    };
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let partition_control = matches!(
        control,
        SessionControl::PartitionReplay | SessionControl::PartitionReject
    ) || control.progress_rejection();
    let timeout = Duration::from_secs(
        if partition_control || matches!(control, SessionControl::Finalization(_)) {
            120
        } else {
            30
        },
    );
    let session_id = SwiftUuid(Uuid::new_v4());
    let export = SYNTHETIC_RESUME_LISTENER.scope(std::cell::RefCell::new(Some(listener)), async {
        let source = Some(trust.installation_id.0);
        if file_mode {
            client
                .export_files(request.clone(), source, port, timeout)
                .await
                .map(|_| ())
        } else {
            client
                .export_raw(request.clone(), source, port, timeout)
                .await
                .map(|_| ())
        }
    });
    let observed_result = SessionControl::Finalization(finalization::Control::Observed);
    let peer = async {
        let (mut channel, _) =
            connect_fake_mobile(port, 1, &trust.display_name, None, Some(trust)).await;
        let mut hello = mobile_capabilities(trust, PeerPlatform::Ios, vec![1, 3], None);
        if matches!(
            control,
            SessionControl::BoundHistory | SessionControl::CrossedHistoryDay
        ) || control == observed_result
        {
            hello.export_history_observation_versions = Some(vec![1]);
        }
        hello.transfer = offer;
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(hello)))
            .await
            .unwrap();
        let cli = receive_cli_hello(&mut channel).await;
        let received = tokio::time::timeout(timeout, channel.receive_plaintext_for_test())
            .await
            .unwrap();
        let Some(partition_target_bytes) = offered_target else {
            assert!(matches!(received, Err(ClientError::Connection(_))));
            return;
        };
        assert_eq!(
            received.unwrap(),
            healthmd_protocol::encoding::canonical_json(&DirectMessage::ExportRequest(
                Unlabeled::from(request.clone())
            ),)
            .unwrap()
        );
        let peer_binding = PeerBinding {
            source_installation_id: trust.installation_id,
            destination_installation_id: cli.installation_id,
        };
        let mut accepted = ios::ExportAccepted {
            job_id: id,
            accepted_at: request.created_at,
            peer_binding: peer_binding.clone(),
            resolved_date_identifiers: vec![DATE.into()],
            source_device_name: "Synthetic iPhone".into(),
            source_time_zone_identifier: "UTC".into(),
            resolved_canonical_selection: None,
            history_observation: None,
        };
        let mut session = ios::TransferSession {
            protocol_version: 1,
            session_id,
            job_id: id,
            request_fingerprint: request_fingerprint(&request).unwrap(),
            peer_binding,
            partition_target_bytes,
            created_at: request.created_at,
        };
        match control {
            SessionControl::CrossedPeer => {
                session.peer_binding.source_installation_id = SwiftUuid(Uuid::nil())
            }
            SessionControl::CrossedFingerprint => {
                session.request_fingerprint.sha256 = "0".repeat(64)
            }
            SessionControl::BoundHistory
            | SessionControl::CrossedHistoryDay
            | SessionControl::Finalization(finalization::Control::Observed) => {
                let fixture: serde_json::Value = serde_json::from_str(include_str!(
                    "../tests/fixtures/export-history-direct-job-v1.json"
                ))
                .unwrap();
                accepted.source_time_zone_identifier = "America/Puerto_Rico".into();
                accepted.resolved_canonical_selection = serde_json::from_value(
                    fixture["accepted"]["resolvedCanonicalSelection"].clone(),
                )
                .unwrap();
                let mut history = fixture["accepted"]["historyObservation"].clone();
                history["operation_id"] = json!(id.0);
                history["source_installation_id"] =
                    json!(session.peer_binding.source_installation_id.0);
                history["destination_installation_id"] =
                    json!(session.peer_binding.destination_installation_id.0);
                history["request_binding_sha256"] = json!(session.request_fingerprint.sha256);
                history["all_available"] = json!(false);
                history["requested_start"] =
                    json!(if control == SessionControl::CrossedHistoryDay {
                        "2026-07-23T03:59:59.000000000Z"
                    } else {
                        "2026-07-23T04:00:00.000000000Z"
                    });
                history["requested_end"] = json!("2026-07-23T04:00:00.000000000Z");
                accepted.history_observation = serde_json::from_value(history).unwrap();
            }
            SessionControl::Finalization(finalization::Control::RawProjection) => {
                let fixture: serde_json::Value = serde_json::from_str(include_str!(
                    "../tests/fixtures/export-history-direct-job-v1.json"
                ))
                .unwrap();
                let mut selection = fixture["accepted"]["resolvedCanonicalSelection"].clone();
                selection["detailLevel"] = json!("summary");
                accepted.resolved_canonical_selection =
                    Some(serde_json::from_value(selection).unwrap());
            }
            SessionControl::Standard
            | SessionControl::MissingAcceptance
            | SessionControl::PartitionReplay
            | SessionControl::PartitionReject
            | SessionControl::ChunkWrongSequence
            | SessionControl::CompletionExtraChunk
            | SessionControl::CompletionChangedSpool
            | SessionControl::CompletionMissingSpool
            | SessionControl::Finalization(_) => {}
        }
        if control != SessionControl::MissingAcceptance {
            channel
                .send(&DirectMessage::ExportAccepted(Unlabeled::from(accepted)))
                .await
                .unwrap();
        }
        channel
            .send(&DirectMessage::TransferSession(Unlabeled::from(
                session.clone(),
            )))
            .await
            .unwrap();
        if let SessionControl::Finalization(control) = control {
            finalization::exercise_peer(
                &mut channel,
                &client.layout,
                destination,
                session,
                file_mode,
                DATE,
                control,
            )
            .await;
        } else if partition_control {
            exercise_partition_peer(
                &mut channel,
                &client.layout,
                session,
                file_mode,
                DATE,
                control,
            )
            .await;
        } else if persists {
            channel.send(&DirectMessage::Ping(Empty {})).await.unwrap();
            assert_eq!(
                receive_message(&mut channel, timeout).await.unwrap(),
                DirectMessage::Pong(Empty {})
            );
        } else {
            assert!(matches!(
                receive_message(&mut channel, timeout).await,
                Err(ClientError::Connection(_))
            ));
        }
    };
    let (result, ()) = tokio::join!(export, peer);
    if let SessionControl::Finalization(control) = control {
        finalization::assert_export(&client.layout, destination, id, file_mode, control, result);
        return id;
    }
    if (control.progress_rejection() && control != SessionControl::CompletionMissingSpool)
        || matches!(
            control,
            SessionControl::CrossedPeer
                | SessionControl::CrossedFingerprint
                | SessionControl::CrossedHistoryDay
                | SessionControl::PartitionReject
        )
    {
        assert!(matches!(result, Err(ClientError::InvalidTransfer(_))));
    } else {
        assert!(matches!(result, Err(ClientError::ExportPaused(job)) if job == id.0));
    }
    let record = JobStore::new(client.layout.clone())
        .unwrap()
        .load(id.0)
        .unwrap();
    assert_eq!(record.state, JobState::Paused);
    assert_eq!(record.session_id, persists.then_some(session_id));
    assert_eq!(
        record.total_days,
        offered_target
            .filter(|_| control != SessionControl::MissingAcceptance)
            .map(|_| 1)
    );
    let journal = client
        .layout
        .corpus_sessions_dir()
        .join(id.0.to_string())
        .join(if file_mode {
            "file-journal.json"
        } else {
            "journal.json"
        });
    assert_eq!(journal.is_file(), persists);
    if control.progress_rejection() {
        let durable: serde_json::Value =
            serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
        assert!(
            durable["committedPartitions"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert_eq!(record.committed_partitions, 0);
    }
    assert_eq!(
        record.committed_bytes,
        if control == SessionControl::PartitionReplay {
            6
        } else {
            0
        }
    );
    id
}

#[allow(clippy::too_many_lines)]
async fn exercise_partition_peer(
    channel: &mut SecureChannel,
    layout: &StorageLayout,
    session: ios::TransferSession,
    file_mode: bool,
    date: &str,
    control: SessionControl,
) {
    use healthmd_protocol::transfer::{encode_binary_chunk, sha256_hex};

    let timeout = Duration::from_secs(35);
    let item_id = if file_mode {
        Uuid::new_v4().to_string()
    } else {
        date.into()
    };
    let manifest = if file_mode {
        DirectMessage::FileManifest(Unlabeled::from(ios::FileManifest {
            job_id: session.job_id,
            file_id: SwiftUuid(Uuid::parse_str(&item_id).unwrap()),
            relative_path: "synthetic.txt".into(),
            byte_count: 6,
            sha256: sha256_hex(b"abcdef"),
            write_mode: ios::FileWriteMode::Overwrite,
            scoped_note_policy: None,
        }))
    } else {
        DirectMessage::RawDayManifest(Unlabeled::from(ios::RawDayManifest {
            job_id: session.job_id,
            date: date.into(),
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
            health_data_byte_count: 6,
            health_data_sha256: Some(sha256_hex(b"abcdef")),
        }))
    };
    channel.send(&manifest).await.unwrap();
    let first = ios::TransferPartition {
        index: 0,
        transfer_id: SwiftUuid(Uuid::new_v4()),
        source_dates: vec![item_id.clone()],
        byte_count: 3,
        chunk_count: 1,
        sha256: sha256_hex(b"abc"),
        previous_sha256: None,
        item_segment: Some(ios::TransferItemSegment {
            item_id,
            offset: 0,
            item_byte_count: 6,
            is_final_segment: false,
        }),
    };
    let first_open = ios::TransferOpen {
        session: session.clone(),
        partition: first.clone(),
    };
    if control == SessionControl::PartitionReject {
        let mut crossed = first_open;
        crossed.partition.source_dates.push("unexpected".into());
        channel
            .send(&DirectMessage::TransferOpen(Unlabeled::from(crossed)))
            .await
            .unwrap();
        assert!(matches!(
            receive_message(channel, timeout).await,
            Err(ClientError::Connection(_))
        ));
        return;
    }
    let mut second = first.clone();
    second.index = 1;
    second.transfer_id = SwiftUuid(Uuid::new_v4());
    second.sha256 = sha256_hex(b"def");
    second.previous_sha256 = Some(first.sha256.clone());
    second.item_segment.as_mut().unwrap().offset = 3;
    second.item_segment.as_mut().unwrap().is_final_segment = true;

    let job = layout
        .corpus_sessions_dir()
        .join(session.job_id.0.to_string());
    let pending = job.join(if file_mode {
        "file-pending.partition"
    } else {
        "pending.partition"
    });
    for (partition, data) in [(&first, b"abc"), (&second, b"def")] {
        request_partition_disposition(
            channel,
            ios::TransferOpen {
                session: session.clone(),
                partition: partition.clone(),
            },
            ios::TransferDispositionKind::Needed,
        )
        .await;
        let chunk = ios::TransferChunk {
            transfer_id: partition.transfer_id,
            sequence: if control == SessionControl::ChunkWrongSequence {
                2
            } else {
                1
            },
            data: data.to_vec(),
            sha256: partition.sha256.clone(),
        };
        channel
            .send_binary_transfer_frame(&encode_binary_chunk(&chunk).unwrap())
            .await
            .unwrap();
        if control == SessionControl::ChunkWrongSequence {
            assert!(matches!(
                receive_message(channel, timeout).await,
                Err(ClientError::Connection(_))
            ));
            assert!(fs::read(&pending).unwrap().is_empty());
            return;
        }
        let DirectMessage::TransferChunkAcknowledgement(Unlabeled { value }) =
            receive_message(channel, timeout).await.unwrap()
        else {
            panic!("expected chunk acknowledgement")
        };
        assert!(value.accepted);
        assert_eq!(value.transfer_id, chunk.transfer_id);
        assert_eq!(value.sequence, chunk.sequence);
        assert_eq!(value.sha256, chunk.sha256);
        assert_eq!(fs::read(&pending).unwrap(), data);

        match control {
            SessionControl::CompletionExtraChunk => {
                let empty = ios::TransferChunk {
                    transfer_id: partition.transfer_id,
                    sequence: 2,
                    data: vec![],
                    sha256: sha256_hex(b""),
                };
                channel
                    .send_binary_transfer_frame(&encode_binary_chunk(&empty).unwrap())
                    .await
                    .unwrap();
                assert!(matches!(receive_message(channel, timeout).await.unwrap(),
                    DirectMessage::TransferChunkAcknowledgement(Unlabeled { value })
                        if value.accepted && value.sequence == 2 && value.sha256 == empty.sha256));
            }
            SessionControl::CompletionChangedSpool => fs::write(&pending, b"ABC").unwrap(),
            SessionControl::CompletionMissingSpool => fs::remove_file(&pending).unwrap(),
            _ => {}
        }
        channel
            .send(&DirectMessage::TransferPartitionComplete(Unlabeled::from(
                ios::TransferPartitionComplete {
                    session_id: session.session_id,
                    job_id: session.job_id,
                    partition_index: partition.index,
                    transfer_id: partition.transfer_id,
                    partition_sha256: partition.sha256.clone(),
                },
            )))
            .await
            .unwrap();
        if control.progress_rejection() {
            assert!(matches!(
                receive_message(channel, timeout).await,
                Err(ClientError::Connection(_))
            ));
            return;
        }
        let DirectMessage::TransferPartitionAcknowledgement(Unlabeled { value }) =
            receive_message(channel, timeout).await.unwrap()
        else {
            panic!("expected partition acknowledgement")
        };
        assert!(value.accepted);
        assert_eq!(value.partition_index, partition.index);
        assert_eq!(value.job_id, session.job_id);
        assert_eq!(value.session_id, session.session_id);
        assert_eq!(value.transfer_id, partition.transfer_id);
        assert_eq!(value.partition_sha256, partition.sha256);
        assert!(!pending.exists());
    }
    let spool = |index| {
        job.join(format!(
            "{}{index:08}.bin",
            if file_mode {
                "file-partition-"
            } else {
                "partition-"
            }
        ))
    };
    request_partition_disposition(
        channel,
        first_open.clone(),
        ios::TransferDispositionKind::AlreadyCommitted,
    )
    .await;
    assert_eq!(fs::read(spool(0)).unwrap(), b"abc");
    assert_eq!(fs::read(spool(1)).unwrap(), b"def");

    fs::write(spool(0), b"ABC").unwrap();
    request_partition_disposition(channel, first_open, ios::TransferDispositionKind::Needed).await;
    assert!(!spool(0).exists());
    assert!(!spool(1).exists());
    let journal = job.join(if file_mode {
        "file-journal.json"
    } else {
        "journal.json"
    });
    let value: serde_json::Value = serde_json::from_slice(&fs::read(journal).unwrap()).unwrap();
    assert!(value["committedPartitions"].as_array().unwrap().is_empty());
}

async fn request_partition_disposition(
    channel: &mut SecureChannel,
    open: ios::TransferOpen,
    expected: ios::TransferDispositionKind,
) {
    let target = open.partition.index;
    let digest = open.partition.sha256.clone();
    channel
        .send(&DirectMessage::TransferOpen(Unlabeled::from(open)))
        .await
        .unwrap();
    let DirectMessage::TransferDisposition(Unlabeled { value }) =
        receive_message(channel, Duration::from_secs(35))
            .await
            .unwrap()
    else {
        panic!("expected disposition")
    };
    assert_eq!(value.disposition, expected);
    assert_eq!(value.partition_index, target);
    assert_eq!(value.partition_sha256, digest);
}

#[path = "direct_v1_finalization_peer_tests.rs"]
mod finalization;

#[path = "direct_v1_retained_result_peer_tests.rs"]
mod retained_result;

#[path = "direct_v1_raw_response_peer_tests.rs"]
mod raw_response;
