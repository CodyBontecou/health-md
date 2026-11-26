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
) {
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
        raw_profile: (!file_mode).then_some(if persists {
            RawProfile::CanonicalSourceRecordsV1
        } else {
            RawProfile::HealthDataProjection
        }),
        canonical_selection: None,
        destination: file_mode.then(|| ios::ExportDestination {
            root_path: destination.to_str().unwrap().into(),
        }),
    };
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let timeout = Duration::from_secs(30);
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
    let peer = async {
        let (mut channel, _) =
            connect_fake_mobile(port, 1, &trust.display_name, None, Some(trust)).await;
        let mut hello = mobile_capabilities(trust, PeerPlatform::Ios, vec![1, 3], None);
        if matches!(
            control,
            SessionControl::BoundHistory | SessionControl::CrossedHistoryDay
        ) {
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
            SessionControl::BoundHistory | SessionControl::CrossedHistoryDay => {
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
            SessionControl::Standard | SessionControl::MissingAcceptance => {}
        }
        if control != SessionControl::MissingAcceptance {
            channel
                .send(&DirectMessage::ExportAccepted(Unlabeled::from(accepted)))
                .await
                .unwrap();
        }
        channel
            .send(&DirectMessage::TransferSession(Unlabeled::from(session)))
            .await
            .unwrap();
        if persists {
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
    if matches!(
        control,
        SessionControl::CrossedPeer
            | SessionControl::CrossedFingerprint
            | SessionControl::CrossedHistoryDay
    ) {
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
    assert_eq!(record.committed_bytes, 0);
}
