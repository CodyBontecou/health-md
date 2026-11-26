use super::*;
use crate::{
    direct::v2_export_binding::witness::BINDING_TRACE,
    direct::v3_query_shadow::{Runner, Verdict, replay_with},
    v2_job::V2JobRecord,
};
use serde_json::Value;
use std::{cell::RefCell, path::PathBuf};

type Trace = Vec<(Value, Value)>;

fn matrix() -> Trace {
    let source = Uuid::from_u128(0xa);
    let local = Uuid::from_u128(0xb);
    let other = Uuid::from_u128(0xc);
    BINDING_TRACE.sync_scope(RefCell::new(Vec::new()), || {
        for requested in [None, Some(source), Some(other)] {
            let _ = ExportBinding::Resume { source, requested }.check();
        }
        for selected in [source, other] {
            for generated in [false, true] {
                for wire_destination in [false, true] {
                    for local_destination in [
                        LocalDestination::Absent,
                        LocalDestination::Utf8,
                        LocalDestination::InvalidEncoding,
                    ] {
                        let _ = ExportBinding::Request {
                            source,
                            selected,
                            generated,
                            wire_destination,
                            local_destination,
                        }
                        .check();
                    }
                }
            }
        }
        let _ = ExportBinding::Retained {
            selected: source,
            local,
            saved: None,
        }
        .check();
        for source_installation_id in [source, other] {
            for destination_installation_id in [local, other] {
                let saved = v2::PeerBinding {
                    source_installation_id,
                    destination_installation_id,
                };
                let _ = ExportBinding::Retained {
                    selected: source,
                    local,
                    saved: Some(&saved),
                }
                .check();
            }
        }
        BINDING_TRACE.with(RefCell::take)
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Case {
    Fresh,
    CrossedRequestSource,
    CrossedTrustedSelection,
    ConflictingLocalRoot,
    ConflictingWireBinding,
    InvalidPathEncoding,
    DefaultResume,
    BoundResume,
    CrossedResume,
    CrossedSavedSource,
    CrossedSavedDestination,
    CrossedSavedPair,
    Reconcile,
    CancelledBeforePeerCheck,
}

const CASES: [Case; 14] = [
    Case::Fresh,
    Case::CrossedRequestSource,
    Case::CrossedTrustedSelection,
    Case::ConflictingLocalRoot,
    Case::ConflictingWireBinding,
    Case::InvalidPathEncoding,
    Case::DefaultResume,
    Case::BoundResume,
    Case::CrossedResume,
    Case::CrossedSavedSource,
    Case::CrossedSavedDestination,
    Case::CrossedSavedPair,
    Case::Reconcile,
    Case::CancelledBeforePeerCheck,
];

fn make_request(source: Uuid, generated: bool) -> v2::ExportRequest {
    let created_at = Utc::now().with_nanosecond(0).unwrap();
    v2::ExportRequest {
        job_id: Uuid::new_v4(),
        created_at,
        expires_at: created_at + chrono::Duration::seconds(healthmd_protocol::JOB_LIFETIME_SECONDS),
        source_installation_id: source,
        date_selection: v2::DateSelection::AllAvailable,
        product: if generated {
            v2::ExportProduct::GeneratedFilesV1 {
                settings_policy: v2::SettingsPolicy::RequestedScope,
                profile_reference: None,
            }
        } else {
            v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
                provider_id: "health_connect".into(),
                format: v2::RawSnapshotFormat::Json,
                scope: v2::RawSnapshotScope::AllAuthorizedSupportedData,
                include_exercise_routes: false,
            }
        },
        destination: generated.then(|| v2::DestinationBinding {
            binding_sha256: "a".repeat(64),
            display_name: "Synthetic".into(),
        }),
    }
}

fn invalid_path() -> PathBuf {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        std::ffi::OsString::from_vec(vec![0xff]).into()
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        std::ffi::OsString::from_wide(&[0xd800]).into()
    }
}

async fn live_cases(generated: bool) -> Trace {
    use Case::*;
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_android(&client).await;
    let source = trust.installation_id.0;
    let local = client.identity.installation_id.0;
    let crossed = Uuid::from_u128(0x987);
    assert_ne!(source, crossed);
    assert_ne!(local, crossed);
    let destination = temporary.path().join("vault");
    fs::create_dir(&destination).unwrap();
    let jobs = V2JobStore::new(client.layout.clone()).unwrap();
    BINDING_TRACE.scope(RefCell::new(Vec::new()), async {
        let mut all = Vec::new();
        for case in CASES {
            // A raw file path is refused by shape before its platform encoding can matter.
            if !generated && case == InvalidPathEncoding {
                continue;
            }
            let fresh = matches!(case, Fresh | CrossedRequestSource | CrossedTrustedSelection |
                ConflictingLocalRoot | ConflictingWireBinding | InvalidPathEncoding);
            let mut request = make_request(source, generated);
            let id = request.job_id;
            let mut root = generated.then(|| destination.clone());
            let selected = match case {
                CrossedTrustedSelection | CrossedResume => Some(crossed),
                DefaultResume => None,
                _ => Some(source),
            };
            match case {
                CrossedRequestSource => request.source_installation_id = crossed,
                ConflictingLocalRoot => root = (!generated).then(|| destination.clone()),
                ConflictingWireBinding => {
                    request.destination = (!generated).then(|| v2::DestinationBinding {
                        binding_sha256: "a".repeat(64), display_name: "Synthetic".into(),
                    });
                }
                InvalidPathEncoding => root = Some(invalid_path()),
                _ => {}
            }
            let mut retained = None;
            if !fresh {
                let mut record = V2JobRecord::new(request.clone(), root.as_ref().map(|root| root.to_str().unwrap().into()));
                record.state = match case {
                    Reconcile => JobState::AwaitingPeerAcknowledgement,
                    CancelledBeforePeerCheck => JobState::Cancelled,
                    _ => JobState::Paused,
                };
                record.peer_binding = (case != DefaultResume).then_some(v2::PeerBinding {
                    source_installation_id: if matches!(case, CrossedSavedSource | CrossedSavedPair) { crossed } else { source },
                    destination_installation_id: if matches!(case, CrossedSavedDestination | CrossedSavedPair | CancelledBeforePeerCheck) { crossed } else { local },
                });
                jobs.save(&record).unwrap();
                retained = Some(jobs.load(id).unwrap());
            }

            let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let (result, opened) = SYNTHETIC_RESUME_LISTENER.scope(RefCell::new(Some(listener)), async {
                let result = if fresh {
                    client.export_android(request, root, selected, port, Duration::ZERO).await
                } else {
                    client.resume_android(id, selected, port, Duration::ZERO).await
                };
                (result, SYNTHETIC_RESUME_LISTENER.with(|slot| slot.borrow().is_none()))
            }).await;
            let trace = BINDING_TRACE.with(RefCell::take);
            let actions: Vec<&str> = trace.iter().map(|(_, action)| action["action"].as_str().unwrap()).collect();
            let expected: &[&str] = match case {
                Fresh => &["admit", "admit"],
                CrossedRequestSource | CrossedResume => &["unpaired"],
                CrossedTrustedSelection => &[],
                ConflictingLocalRoot | ConflictingWireBinding => &["destination_shape"],
                InvalidPathEncoding => &["destination_encoding"],
                DefaultResume | BoundResume | Reconcile => &["admit", "admit", "admit"],
                CrossedSavedSource | CrossedSavedDestination | CrossedSavedPair => &["admit", "admit", "unpaired"],
                CancelledBeforePeerCheck => &["admit", "admit"],
            };
            assert_eq!(actions, expected, "{case:?}");
            let admitted = matches!(case, Fresh | DefaultResume | BoundResume | Reconcile);
            assert_eq!(opened, admitted, "{case:?}");
            match case {
                Fresh | DefaultResume | BoundResume | Reconcile => {
                    assert!(matches!(result, Err(ClientError::TimedOut)), "{result:?}");
                    let saved = jobs.load(id).unwrap();
                    assert_eq!(saved.peer_binding, Some(v2::PeerBinding {
                        source_installation_id: source, destination_installation_id: local,
                    }));
                    assert_eq!(saved.state, if case == Reconcile { JobState::AwaitingPeerAcknowledgement }
                        else { JobState::Connecting });
                }
                CrossedRequestSource | CrossedTrustedSelection | CrossedResume => {
                    assert!(matches!(result, Err(ClientError::DeviceNotPaired(device)) if device == crossed), "{result:?}");
                }
                CrossedSavedSource | CrossedSavedDestination | CrossedSavedPair => {
                    assert!(matches!(result, Err(ClientError::DeviceNotPaired(device)) if device == source), "{result:?}");
                }
                ConflictingLocalRoot | ConflictingWireBinding => assert!(matches!(result,
                    Err(ClientError::InvalidTransfer(ref reason)) if reason == "Android destination does not match the requested product"), "{result:?}"),
                InvalidPathEncoding => assert!(matches!(result,
                    Err(ClientError::InvalidTransfer(ref reason)) if reason == "Android generated-file destination must be valid UTF-8"), "{result:?}"),
                CancelledBeforePeerCheck => assert!(matches!(result,
                    Err(ClientError::JobNotResumable(job, ref reason)) if job == id && reason == "cancelled"), "{result:?}"),
            }
            if !admitted {
                match retained {
                    Some(original) => assert_eq!(jobs.load(id).unwrap(), original),
                    None => assert!(matches!(jobs.load(id), Err(ClientError::JobNotFound))),
                }
            }
            assert!(!jobs.cancellation_requested(id));
            all.extend(trace);
        }
        all
    }).await
}

fn frame(trace: Trace) -> (Value, Value) {
    let (checks, actions): (Vec<_>, Vec<_>) = trace.into_iter().unzip();
    (
        json!({"version":1,"role":"direct_v2_export_binding_compare","checks":checks}),
        json!({"actions":actions}),
    )
}

#[tokio::test]
async fn native_v2_export_binding_precedes_listener_admission() {
    let matrix = matrix();
    let raw = live_cases(false).await;
    let generated = live_cases(true).await;
    assert_eq!(matrix.len(), 32);
    assert_eq!(generated.len(), raw.len() + 1);
    if let Some(path) = env::var_os("HEALTHMD_TEST_DIRECT_V2_EXPORT_BINDING_ORACLE") {
        let rows: Vec<_> = [matrix, raw, generated]
            .into_iter()
            .zip(["matrix", "raw", "generated"])
            .map(|(trace, name)| {
                let (frame, expected) = frame(trace);
                json!({"name":name,"frame":frame,"expected":expected})
            })
            .collect();
        fs::write(path, serde_json::to_vec_pretty(&rows).unwrap()).unwrap();
    }
}

async fn compare(runner: Option<Runner>, expected: Verdict) {
    let runner = runner.map(Arc::new);
    for generated in [false, true] {
        let (input, output) = frame(live_cases(generated).await);
        assert_eq!(
            replay_with(runner.clone(), vec![input], output).await,
            expected
        );
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires the sealed synthetic Direct v2 binding preview"]
async fn sealed_native_v2_export_binding_preserves_fallback() {
    let bundle = PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let pin = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &pin).unwrap();
    compare(Some(runner), Verdict::Matched).await;
    let refused = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(refused, Err(ClientError::UnexpectedMessage)));
    compare(None, Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and synthetic Direct v2 bindings"]
async fn windows_native_v2_export_binding_preserves_fallback() {
    let slot = PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let pin = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (pin, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        compare(Some(runner), expected).await;
    }
}
