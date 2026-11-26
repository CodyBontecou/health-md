use super::super::v1_corpus_shadow::{CORPUS_SHADOW, CorpusShadow};
use super::super::v1_finalization_shadow::{FINALIZATION_SHADOW, FinalizationShadow};
use super::*;

use healthmd_protocol::transfer::{encode_binary_chunk, sha256_hex};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Control {
    Full,
    Observed,
    Empty,
    CrossedFrontier,
    ChangedSpool,
    MissingSpool,
    MalformedOutcome,
    PartialOutcome,
    Unconfirmed,
    IncompleteCorpus,
    GappedCorpus,
    CrossedIdentity,
    RawProjection,
    ExtractionEmpty,
    ExtractionWide,
    ExtractionPartial,
    RawWide,
    RawPartial,
    RawManifestDuplicate,
    RawManifestChanged,
    RawManifestMissingDigest,
    RawManifestCaptureCode,
    RawManifestUnexpectedDate,
    ExportProgress,
    ExportProgressChangedTotal,
    ExportProgressBadMessage,
    ExportRejected,
    ExportCancelled,
    ExportRejectionBadMessage,
    EarlyCompletion,
    CrossedCompletion,
    LateCancelAcknowledgement,
    LateBinary,
    RetryFinalization,
    ExportCancelAcknowledgements,
}

impl Control {
    pub(super) fn projection(self) -> bool {
        matches!(
            self,
            Self::RawProjection
                | Self::ExtractionEmpty
                | Self::ExtractionWide
                | Self::ExtractionPartial
        )
    }

    fn partial(self) -> bool {
        matches!(self, Self::RawPartial | Self::ExtractionPartial)
    }

    fn has_durable_result(self, file: bool) -> bool {
        match self {
            Self::Full
            | Self::Observed
            | Self::Empty
            | Self::PartialOutcome
            | Self::Unconfirmed
            | Self::RawProjection
            | Self::ExtractionEmpty
            | Self::ExtractionWide
            | Self::ExtractionPartial
            | Self::RawWide
            | Self::RawPartial
            | Self::RawManifestDuplicate
            | Self::ExportProgress
            | Self::EarlyCompletion
            | Self::CrossedCompletion
            | Self::LateCancelAcknowledgement
            | Self::LateBinary
            | Self::RetryFinalization => true,
            Self::MalformedOutcome => !file,
            _ => false,
        }
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed private finalization bundle and synthetic peers"]
async fn sealed_native_v1_finalization_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_finalization_shadow(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_finalization_shadow(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and synthetic peers"]
async fn windows_native_v1_finalization_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_finalization_shadow(Some(runner), expected).await;
    }
}

async fn assert_finalization_shadow(runner: Option<v3_query_shadow::Runner>, expected: Verdict) {
    FINALIZATION_SHADOW
        .scope(
            FinalizationShadow {
                control: ControlShadow {
                    runner: runner.map(Arc::new),
                    verdicts: std::cell::RefCell::new(Vec::new()),
                },
                frame: std::cell::RefCell::new(None),
            },
            async {
                let temporary = TempDir::new().unwrap();
                let client = test_client(&temporary);
                let trust = pair_fake_ios(&client).await;
                let destination = temporary.path().join("vault");
                fs::create_dir(&destination).unwrap();
                for file in [false, true] {
                    for control in [
                        Control::Full,
                        Control::Empty,
                        Control::CrossedFrontier,
                        Control::ChangedSpool,
                        Control::MissingSpool,
                        Control::MalformedOutcome,
                        Control::PartialOutcome,
                        Control::Unconfirmed,
                    ] {
                        check_session(
                            &client,
                            &trust,
                            &destination,
                            file,
                            TransferCapabilities::default(),
                            Some(48 * 1024 * 1024),
                            true,
                            SessionControl::Finalization(control),
                        )
                        .await;
                        FINALIZATION_SHADOW.with(|shadow| {
                            assert!(shadow.frame.borrow().is_none());
                            assert_eq!(
                                shadow.control.verdicts.take(),
                                vec![expected],
                                "file={file} {control:?}"
                            );
                        });
                    }
                }
                assert_eq!(fs::read_dir(destination).unwrap().count(), 4);
            },
        )
        .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed private corpus bundle and synthetic peers"]
async fn sealed_native_v1_corpus_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_corpus_shadow(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_corpus_shadow(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and synthetic peers"]
async fn windows_native_v1_corpus_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_corpus_shadow(Some(runner), expected).await;
    }
}

async fn assert_corpus_shadow(runner: Option<v3_query_shadow::Runner>, expected: Verdict) {
    CORPUS_SHADOW
        .scope(
            CorpusShadow {
                control: ControlShadow {
                    runner: runner.map(Arc::new),
                    verdicts: std::cell::RefCell::new(Vec::new()),
                },
                observation: std::cell::RefCell::new(None),
            },
            async {
                let temporary = TempDir::new().unwrap();
                let client = test_client(&temporary);
                let trust = pair_fake_ios(&client).await;
                let destination = temporary.path().join("vault");
                fs::create_dir(&destination).unwrap();
                for file in [false, true] {
                    let controls = [
                        Control::Full,
                        Control::Empty,
                        Control::CrossedFrontier,
                        Control::ChangedSpool,
                        Control::MissingSpool,
                        Control::MalformedOutcome,
                        Control::PartialOutcome,
                        Control::Unconfirmed,
                        Control::IncompleteCorpus,
                        Control::GappedCorpus,
                    ];
                    for control in controls
                        .into_iter()
                        .chain((!file).then_some(Control::CrossedIdentity))
                    {
                        check_session(
                            &client,
                            &trust,
                            &destination,
                            file,
                            TransferCapabilities::default(),
                            Some(48 * 1024 * 1024),
                            true,
                            SessionControl::Finalization(control),
                        )
                        .await;
                        CORPUS_SHADOW.with(|shadow| {
                            assert!(shadow.observation.borrow().is_none());
                            let comparisons = usize::from(control != Control::CrossedFrontier);
                            assert_eq!(
                                shadow.control.verdicts.take(),
                                vec![expected; comparisons],
                                "file={file} {control:?}"
                            );
                        });
                    }
                }
                assert_eq!(fs::read_dir(destination).unwrap().count(), 4);
            },
        )
        .await;
}

fn leaf(job_id: SwiftUuid) -> String {
    format!("synthetic-{}.txt", job_id.0)
}

fn synthetic_body(file: bool, date: &str, control: Control) -> Vec<u8> {
    if matches!(control, Control::Empty | Control::ExtractionEmpty) {
        return Vec::new();
    }
    if file {
        return b"synthetic committed bytes\n".to_vec();
    }
    let mut document = json!({
        "schema":"healthmd.health_data", "schema_version":8, "date":date, "raw_capture_status":"complete",
    });
    if !control.projection() {
        document["healthkit_record_archive"] =
            json!({"schema":"healthmd.healthkit_records","schema_version":1,"types":[]});
    }
    if matches!(control, Control::RawWide | Control::ExtractionWide) {
        document["synthetic_padding"] = json!("é".repeat(70_000));
    }
    if control == Control::ExtractionPartial {
        document["schema_version"] = json!(7);
        document["raw_capture_status"] = json!("partial");
        document["synthetic_conformance"] = json!({"wide":9_007_199_254_740_993_i64,"a/b":[null]});
    }
    serde_json::to_vec_pretty(&document).unwrap()
}

pub(super) async fn exercise_peer(
    channel: &mut SecureChannel,
    layout: &StorageLayout,
    destination: &std::path::Path,
    session: ios::TransferSession,
    file: bool,
    date: &str,
    control: Control,
) {
    let timeout = Duration::from_secs(40);
    if matches!(
        control,
        Control::ExportProgress
            | Control::ExportProgressChangedTotal
            | Control::ExportProgressBadMessage
    ) {
        channel
            .send(&DirectMessage::ExportProgress(Unlabeled::from(
                ios::ExportProgress {
                    job_id: session.job_id,
                    processed_days: 1,
                    total_days: if control == Control::ExportProgressChangedTotal {
                        2
                    } else {
                        1
                    },
                    current_date: None,
                    committed_partitions: 4,
                    committed_bytes: 512,
                    message: if control == Control::ExportProgressBadMessage {
                        "bad\nprogress"
                    } else {
                        "synthetic progress"
                    }
                    .into(),
                },
            )))
            .await
            .unwrap();
        if control != Control::ExportProgress {
            assert!(matches!(
                receive_message(channel, timeout).await,
                Err(ClientError::Connection(_))
            ));
            return;
        }
        channel.send(&DirectMessage::Ping(Empty {})).await.unwrap();
        assert_eq!(
            receive_message(channel, timeout).await.unwrap(),
            DirectMessage::Pong(Empty {})
        );
        let job = JobStore::new(layout.clone())
            .unwrap()
            .load(session.job_id.0)
            .unwrap();
        assert_eq!(job.state, JobState::Transferring);
        assert_eq!((job.processed_days, job.total_days), (1, Some(1)));
        assert_eq!((job.committed_partitions, job.committed_bytes), (0, 0));
        assert_eq!(
            job.message.as_deref(),
            Some("iPhone direct export is progressing.")
        );
    }
    if matches!(
        control,
        Control::ExportRejected | Control::ExportCancelled | Control::ExportRejectionBadMessage
    ) {
        channel
            .send(&DirectMessage::ExportRejected(Unlabeled::from(
                ios::ExportFailure {
                    job_id: if control == Control::ExportCancelled {
                        Some(session.job_id)
                    } else {
                        None
                    },
                    reason: if control == Control::ExportCancelled {
                        ios::ExportFailureReason::Cancelled
                    } else {
                        ios::ExportFailureReason::InternalFailure
                    },
                    message: if control == Control::ExportRejectionBadMessage {
                        "bad\trejection"
                    } else {
                        "synthetic diagnostic"
                    }
                    .into(),
                },
            )))
            .await
            .unwrap();
        assert!(matches!(
            receive_message(channel, timeout).await,
            Err(ClientError::Connection(_))
        ));
        return;
    }
    if control == Control::EarlyCompletion {
        for job_id in [session.job_id, SwiftUuid(Uuid::nil())] {
            channel
                .send(&DirectMessage::CompletionConfirmed(ios::JobIdPayload {
                    job_id,
                }))
                .await
                .unwrap();
        }
        channel.send(&DirectMessage::Ping(Empty {})).await.unwrap();
        assert_eq!(
            receive_message(channel, timeout).await.unwrap(),
            DirectMessage::Pong(Empty {})
        );
        let record = JobStore::new(layout.clone())
            .unwrap()
            .load(session.job_id.0)
            .unwrap();
        assert!(!record.state.is_terminal() && record.response_artifact.is_none());
    }
    if control == Control::ExportCancelAcknowledgements {
        let jobs = JobStore::new(layout.clone()).unwrap();
        jobs.request_cancellation(session.job_id.0).unwrap();
        channel
            .send(&DirectMessage::CancelAcknowledged(ios::JobIdPayload {
                job_id: SwiftUuid(Uuid::nil()),
            }))
            .await
            .unwrap();
        assert_eq!(
            receive_message(channel, timeout).await.unwrap(),
            DirectMessage::Cancel(ios::JobIdPayload {
                job_id: session.job_id,
            })
        );
        // A heartbeat drains the crossed acknowledgement before inspecting the native marker.
        channel.send(&DirectMessage::Ping(Empty {})).await.unwrap();
        assert_eq!(
            receive_message(channel, timeout).await.unwrap(),
            DirectMessage::Pong(Empty {})
        );
        assert!(jobs.cancellation_requested(session.job_id.0));
        assert!(!jobs.load(session.job_id.0).unwrap().state.is_terminal());
        channel
            .send(&DirectMessage::CancelAcknowledged(ios::JobIdPayload {
                job_id: session.job_id,
            }))
            .await
            .unwrap();
        assert!(matches!(
            receive_message(channel, timeout).await,
            Err(ClientError::Connection(_))
        ));
        return;
    }
    let document_date = if control == Control::CrossedIdentity {
        "2026-07-24"
    } else {
        date
    };
    let body = synthetic_body(file, document_date, control);
    let count = i64::try_from(body.len()).unwrap();
    let digest = sha256_hex(&body);
    let file_id = SwiftUuid(Uuid::new_v4());
    let item = if file {
        file_id.0.to_string()
    } else {
        date.into()
    };
    let manifest = if file {
        DirectMessage::FileManifest(Unlabeled::from(ios::FileManifest {
            job_id: session.job_id,
            file_id,
            relative_path: leaf(session.job_id),
            byte_count: count,
            sha256: digest.clone(),
            write_mode: ios::FileWriteMode::Overwrite,
            scoped_note_policy: None,
        }))
    } else {
        let status = match control {
            Control::Empty | Control::ExtractionEmpty => "complete_empty",
            Control::RawPartial | Control::ExtractionPartial => "partial",
            _ => "complete",
        };
        let mut manifest = ios::RawDayManifest {
            job_id: session.job_id,
            date: date.into(),
            status: status.into(),
            capture_status: Some(status.into()),
            sample_count: 0,
            record_count: if control.partial() {
                9_007_199_254_740_993
            } else {
                0
            },
            query_status_counts: Default::default(),
            integrity_warning_count: 0,
            integrity_warning_codes: vec![],
            partial_failure_count: 0,
            partial_failure_types: vec![],
            failure_code: None,
            health_data_byte_count: count,
            health_data_sha256: (!body.is_empty()).then(|| digest.clone()),
        };
        match control {
            Control::RawManifestMissingDigest => manifest.health_data_sha256 = None,
            Control::RawManifestCaptureCode => {
                manifest.capture_status = Some("Unbound code".into())
            }
            Control::RawManifestUnexpectedDate => manifest.date = "2026-07-24".into(),
            _ => {}
        }
        DirectMessage::RawDayManifest(Unlabeled::from(manifest))
    };
    channel.send(&manifest).await.unwrap();
    if matches!(
        control,
        Control::RawManifestDuplicate | Control::RawManifestChanged
    ) {
        let DirectMessage::RawDayManifest(Unlabeled { mut value }) = manifest else {
            unreachable!();
        };
        if control == Control::RawManifestChanged {
            value.record_count += 1;
        }
        channel
            .send(&DirectMessage::RawDayManifest(Unlabeled::from(value)))
            .await
            .unwrap();
    }
    if matches!(
        control,
        Control::RawManifestChanged
            | Control::RawManifestMissingDigest
            | Control::RawManifestCaptureCode
            | Control::RawManifestUnexpectedDate
    ) {
        assert!(matches!(
            receive_message(channel, timeout).await,
            Err(ClientError::Connection(_))
        ));
        return;
    }

    let offset = usize::from(control == Control::GappedCorpus);
    let staged = !body.is_empty() && control != Control::IncompleteCorpus;
    let (staged_count, staged_digest) = if staged {
        let suffix = body[offset..].to_vec();
        let staged_count = i64::try_from(suffix.len()).unwrap();
        let staged_digest = sha256_hex(&suffix);
        stage_partition(
            channel,
            &session,
            suffix,
            item,
            &staged_digest,
            i64::try_from(offset).unwrap(),
        )
        .await;
        (staged_count, Some(staged_digest))
    } else {
        (0, None)
    };
    let spool = layout
        .corpus_sessions_dir()
        .join(session.job_id.0.to_string())
        .join(if file {
            "file-partition-00000000.bin"
        } else {
            "partition-00000000.bin"
        });
    match control {
        Control::ChangedSpool => fs::write(spool, vec![0; body.len()]).unwrap(),
        Control::MissingSpool => fs::remove_file(spool).unwrap(),
        _ => {}
    }
    let finalize = ios::TransferFinalize {
        session_id: session.session_id,
        job_id: session.job_id,
        request_fingerprint: session.request_fingerprint,
        total_partitions: i64::from(staged),
        total_bytes: staged_count + i64::from(control == Control::CrossedFrontier),
        final_partition_sha256: staged_digest,
        outcome: match control {
            Control::MalformedOutcome => Some(ios::ExportOutcome {
                status: "failed".into(),
                success_count: -1,
                total_count: 1,
                failed_date_identifiers: vec![],
            }),
            Control::PartialOutcome => Some(ios::ExportOutcome {
                status: "partial_success".into(),
                success_count: 0,
                total_count: 1,
                failed_date_identifiers: vec![date.into()],
            }),
            _ => None,
        },
    };
    channel
        .send(&DirectMessage::TransferFinalize(Unlabeled::from(
            finalize.clone(),
        )))
        .await
        .unwrap();
    let reply = receive_message(channel, timeout).await;
    if !control.has_durable_result(file) {
        assert!(
            matches!(reply, Err(ClientError::Connection(_))),
            "{file} {control:?}"
        );
        return;
    }
    let DirectMessage::TransferFinalAcknowledgement(Unlabeled { value: ack }) = reply.unwrap()
    else {
        panic!("expected native final acknowledgement");
    };
    assert!(ack.accepted);
    assert_eq!(ack.session_id, finalize.session_id);
    assert_eq!(ack.job_id, finalize.job_id);
    assert_eq!(ack.total_bytes, finalize.total_bytes);
    assert_eq!(ack.total_partitions, finalize.total_partitions);
    assert_eq!(ack.final_partition_sha256, finalize.final_partition_sha256);
    let job = JobStore::new(layout.clone())
        .unwrap()
        .load(session.job_id.0)
        .unwrap();
    assert_eq!(job.state, JobState::AwaitingPeerAcknowledgement);
    let artifact = job.response_artifact.unwrap();
    let bytes = fs::read(
        layout
            .response_spools_dir()
            .join(session.job_id.0.to_string())
            .join(artifact.relative_path),
    )
    .unwrap();
    assert_eq!(
        ack.response_byte_count,
        Some(i64::try_from(bytes.len()).unwrap())
    );
    assert_eq!(
        ack.response_sha256.as_deref(),
        Some(sha256_hex(&bytes).as_str())
    );
    let response: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    if file {
        assert_eq!(
            fs::read(destination.join(leaf(session.job_id))).unwrap(),
            body
        );
        let success = i64::from(control != Control::PartialOutcome);
        assert_eq!(response["success_count"], success);
    } else {
        assert_eq!(response["raw_result"]["schema"], "healthmd.raw_result");
        if !body.is_empty() {
            assert!(bytes.windows(body.len()).any(|segment| segment == body));
        }
        if control.partial() {
            assert_eq!(response["status"], "partial_success");
            assert_eq!(
                response["raw_result"]["capture_summary"]["record_count"],
                9_007_199_254_740_993_i64
            );
        }
        if control.projection() {
            assert!(response["raw_result"]["canonical_selection"].is_object());
        }
    }
    if matches!(
        control,
        Control::CrossedCompletion | Control::LateCancelAcknowledgement | Control::LateBinary
    ) {
        let jobs = JobStore::new(layout.clone()).unwrap();
        let retained = jobs.load(session.job_id.0).unwrap();
        match control {
            Control::CrossedCompletion => channel
                .send(&DirectMessage::CompletionConfirmed(ios::JobIdPayload {
                    job_id: SwiftUuid(Uuid::nil()),
                }))
                .await
                .unwrap(),
            Control::LateCancelAcknowledgement => channel
                .send(&DirectMessage::CancelAcknowledged(ios::JobIdPayload {
                    job_id: session.job_id,
                }))
                .await
                .unwrap(),
            Control::LateBinary => {
                let chunk = ios::TransferChunk {
                    transfer_id: SwiftUuid(Uuid::new_v4()),
                    sequence: 1,
                    data: b"synthetic late frame".to_vec(),
                    sha256: sha256_hex(b"synthetic late frame"),
                };
                channel
                    .send_binary_transfer_frame(&encode_binary_chunk(&chunk).unwrap())
                    .await
                    .unwrap();
            }
            _ => unreachable!(),
        }
        assert!(matches!(
            receive_message(channel, timeout).await,
            Err(ClientError::Connection(_))
        ));
        assert_eq!(jobs.load(session.job_id.0).unwrap(), retained);
        return;
    }
    if control == Control::RetryFinalization {
        channel.send(&DirectMessage::Ping(Empty {})).await.unwrap();
        assert_eq!(
            receive_message(channel, timeout).await.unwrap(),
            DirectMessage::Pong(Empty {})
        );
        channel
            .send(&DirectMessage::TransferFinalize(Unlabeled::from(finalize)))
            .await
            .unwrap();
        assert_eq!(
            receive_message(channel, timeout).await.unwrap(),
            DirectMessage::TransferFinalAcknowledgement(Unlabeled::from(ack))
        );
    }
    if control != Control::Unconfirmed {
        channel
            .send(&DirectMessage::CompletionConfirmed(ios::JobIdPayload {
                job_id: session.job_id,
            }))
            .await
            .unwrap();
    }
}

async fn stage_partition(
    channel: &mut SecureChannel,
    session: &ios::TransferSession,
    body: Vec<u8>,
    item: String,
    digest: &str,
    offset: i64,
) -> ios::TransferPartition {
    let count = i64::try_from(body.len()).unwrap();
    let transfer_id = SwiftUuid(Uuid::new_v4());
    let partition = ios::TransferPartition {
        index: 0,
        transfer_id,
        source_dates: vec![item.clone()],
        byte_count: count,
        chunk_count: 1,
        sha256: digest.into(),
        previous_sha256: None,
        item_segment: Some(ios::TransferItemSegment {
            item_id: item,
            offset,
            item_byte_count: count + offset,
            is_final_segment: true,
        }),
    };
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
        transfer_id,
        sequence: 1,
        data: body,
        sha256: digest.into(),
    };
    channel
        .send_binary_transfer_frame(&encode_binary_chunk(&chunk).unwrap())
        .await
        .unwrap();
    let timeout = Duration::from_secs(40);
    assert!(matches!(receive_message(channel, timeout).await.unwrap(),
        DirectMessage::TransferChunkAcknowledgement(Unlabeled { value }) if value.accepted && value.transfer_id == transfer_id));
    channel
        .send(&DirectMessage::TransferPartitionComplete(Unlabeled::from(
            ios::TransferPartitionComplete {
                session_id: session.session_id,
                job_id: session.job_id,
                partition_index: 0,
                transfer_id,
                partition_sha256: digest.into(),
            },
        )))
        .await
        .unwrap();
    assert!(matches!(receive_message(channel, timeout).await.unwrap(),
        DirectMessage::TransferPartitionAcknowledgement(Unlabeled { value }) if value.accepted && value.transfer_id == transfer_id));
    partition
}

pub(super) fn assert_export(
    layout: &StorageLayout,
    destination: &std::path::Path,
    id: SwiftUuid,
    file: bool,
    control: Control,
    result: Result<(), ClientError>,
) {
    let job = JobStore::new(layout.clone()).unwrap().load(id.0).unwrap();
    let durable = control.has_durable_result(file);
    let expected = if matches!(
        control,
        Control::Unconfirmed
            | Control::CrossedCompletion
            | Control::LateCancelAcknowledgement
            | Control::LateBinary
    ) {
        assert!(matches!(result, Err(ClientError::ExportPaused(job)) if job == id.0));
        JobState::AwaitingPeerAcknowledgement
    } else if control == Control::ExportCancelAcknowledgements {
        assert!(matches!(result, Err(ClientError::Cancelled)));
        assert!(
            !JobStore::new(layout.clone())
                .unwrap()
                .cancellation_requested(id.0)
        );
        assert_eq!((job.committed_partitions, job.committed_bytes), (0, 0));
        if !file {
            assert_eq!(
                job.message.as_deref(),
                Some("Direct export cancelled by the CLI.")
            );
        }
        JobState::Cancelled
    } else if matches!(control, Control::ExportRejected | Control::ExportCancelled) {
        assert!(matches!(result, Err(ClientError::InvalidTransfer(_))));
        assert_eq!(
            job.message.as_deref(),
            Some("The iPhone rejected the direct export.")
        );
        let failure = job.failure.as_ref().unwrap();
        assert_eq!(failure.message, "The iPhone rejected the direct export.");
        if control == Control::ExportCancelled {
            JobState::Cancelled
        } else {
            JobState::Failed
        }
    } else if matches!(
        control,
        Control::ExportProgressChangedTotal
            | Control::ExportProgressBadMessage
            | Control::ExportRejectionBadMessage
    ) {
        assert!(matches!(result, Err(ClientError::ExportPaused(job)) if job == id.0));
        assert!(job.failure.is_none());
        assert_eq!(job.processed_days, 0);
        assert_eq!((job.committed_partitions, job.committed_bytes), (0, 0));
        JobState::Paused
    } else if durable {
        assert!(result.is_ok(), "{file} {control:?}: {result:?}");
        JobState::Completed
    } else {
        if control == Control::MissingSpool {
            assert!(matches!(result, Err(ClientError::ExportPaused(job)) if job == id.0));
        } else {
            assert!(matches!(result, Err(ClientError::InvalidTransfer(_))));
        }
        JobState::Paused
    };
    assert_eq!(job.state, expected);
    assert_eq!(job.response_artifact.is_some(), durable);
    if file {
        assert_eq!(destination.join(leaf(id)).exists(), durable);
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed file receipt bundle and authenticated synthetic peers"]
async fn sealed_native_v1_file_receipt_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_file_receipt_shadow(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_file_receipt_shadow(crossed.ok(), Verdict::Unavailable).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot and authenticated synthetic peers"]
async fn windows_native_v1_file_receipt_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, expected) in [
        (manifest, Verdict::Matched),
        ("0".repeat(64), Verdict::Unavailable),
    ] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_file_receipt_shadow(Some(runner), expected).await;
    }
}

async fn assert_file_receipt_shadow(runner: Option<v3_query_shadow::Runner>, expected: Verdict) {
    use super::super::v1_file_receipt_shadow::{FILE_RECEIPT_SHADOW, FileReceiptShadow};

    FILE_RECEIPT_SHADOW
        .scope(
            FileReceiptShadow {
                control: ControlShadow {
                    runner: runner.map(Arc::new),
                    verdicts: std::cell::RefCell::new(Vec::new()),
                },
                frame: std::cell::RefCell::new(None),
            },
            async {
                let temporary = TempDir::new().unwrap();
                let client = test_client(&temporary);
                let trust = pair_fake_ios(&client).await;
                let destination = temporary.path().join("vault");
                fs::create_dir(&destination).unwrap();
                for control in [
                    Control::Full,
                    Control::Empty,
                    Control::Observed,
                    Control::PartialOutcome,
                    Control::Unconfirmed,
                    Control::CrossedFrontier,
                    Control::ChangedSpool,
                    Control::MalformedOutcome,
                ] {
                    check_session(
                        &client,
                        &trust,
                        &destination,
                        true,
                        TransferCapabilities::default(),
                        Some(48 * 1024 * 1024),
                        true,
                        SessionControl::Finalization(control),
                    )
                    .await;
                    FILE_RECEIPT_SHADOW.with(|shadow| {
                        assert!(shadow.frame.borrow().is_none());
                        assert_eq!(
                            shadow.control.verdicts.take(),
                            vec![expected; usize::from(control.has_durable_result(true))],
                            "{control:?}"
                        );
                    });
                }
                for existing in [true, false] {
                    check_ios_scoped_note_case(None, Some(existing)).await;
                    FILE_RECEIPT_SHADOW.with(|shadow| {
                        assert!(shadow.frame.borrow().is_none());
                        assert_eq!(
                            shadow.control.verdicts.take(),
                            vec![expected],
                            "existing={existing}"
                        );
                    });
                }
            },
        )
        .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed file commit replay bundle"]
async fn sealed_native_v1_file_commit_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    let sealed = compare_file_commit_rows(Some(runner), Verdict::Matched).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    let native = compare_file_commit_rows(crossed.ok(), Verdict::Unavailable).await;
    assert_eq!(sealed, native);
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected Windows slot"]
async fn windows_native_v1_file_commit_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    let runner =
        PrivateExportResultRunner::from_installed_slot(&slot, &archive, &manifest).unwrap();
    let sealed = compare_file_commit_rows(Some(runner), Verdict::Matched).await;
    let runner =
        PrivateExportResultRunner::from_installed_slot(&slot, &archive, &"0".repeat(64)).unwrap();
    let native = compare_file_commit_rows(Some(runner), Verdict::Unavailable).await;
    assert_eq!(sealed, native);
}

async fn compare_file_commit_rows(
    runner: Option<v3_query_shadow::Runner>,
    expected: Verdict,
) -> Vec<serde_json::Value> {
    let runner = runner.map(Arc::new);
    let rows = crate::file_receiver::synthetic_retained_file_commit_rows();
    assert_eq!(rows.len(), 13);
    for row in &rows {
        let frame =
            json!({"version":1,"role":"direct_v1_file_commit_compare","input":row["input"]});
        let verdict =
            v3_query_shadow::replay_with(runner.clone(), vec![frame], row["expected"].clone())
                .await;
        assert_eq!(verdict, expected, "{}", row["name"]);
    }
    rows
}

#[path = "direct_v1_file_commit_reconnect_tests.rs"]
mod file_commit_reconnect;

#[path = "direct_v1_raw_admission_peer_tests.rs"]
mod raw_admission;

#[path = "direct_v1_export_control_peer_tests.rs"]
mod export_control;

#[path = "direct_v1_terminal_control_peer_tests.rs"]
mod terminal_control;
