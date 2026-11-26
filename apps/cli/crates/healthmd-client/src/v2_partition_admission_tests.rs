use super::*;
use crate::v2_job::V2JobRecord;
use chrono::Timelike as _;
use healthmd_protocol::{
    encoding::SwiftUuid, models::TransferChunk, transfer::encode_binary_chunk,
};
use partition_admission::{Admission, admit, witness::capture};
use tempfile::TempDir;
use tests::GeneratedFileProjectionRunner;

type Trace = Vec<(Value, Value)>;

pub(super) fn offer(
    journal: &ReceiverJournal,
    artifact_id: Uuid,
    index: u64,
    offset: u64,
    bytes: &[u8],
) -> TransferOpen {
    TransferOpen {
        session: journal.session.clone(),
        partition: v2::TransferPartition {
            index,
            transfer_id: Uuid::from_u128(u128::from(index) + 100),
            artifact_id,
            artifact_offset: offset,
            byte_count: u64::try_from(bytes.len()).unwrap(),
            chunk_count: 1,
            sha256: sha256_hex(bytes),
            previous_sha256: index
                .checked_sub(1)
                .and_then(|previous| {
                    journal
                        .committed_partitions
                        .get(usize::try_from(previous).unwrap())
                })
                .map(|p| p.sha256.clone()),
        },
    }
}

fn matrix() -> Trace {
    capture(|| {
        let (mut manifest, mut journal) = manifest_admission_tests::seed();
        manifest.byte_count = 2 * u64::try_from(TRANSFER_FRAME_BYTES).unwrap();
        let id = manifest.artifact_id;
        journal.manifests.insert(id, manifest);
        let first = offer(&journal, id, 0, 0, b"one");
        let invalid = "v2 transfer partition is invalid";
        let contiguous = "v2 partitions must be globally contiguous";
        assert!(
            matches!(admit(&first, None, false, |_| panic!("probed an absent journal")),
            Err(ClientError::InvalidTransfer(reason)) if reason == "v2 receiver is not prepared")
        );
        for (change, reason) in [
            ("valid", None),
            ("session", Some(invalid)),
            ("fraction", Some(invalid)),
            ("index", Some(invalid)),
            ("zero", Some(invalid)),
            ("too-large", Some(invalid)),
            ("chunks", Some(invalid)),
            ("frame-boundary", None),
            ("multiframe", None),
            ("wrong-multiframe", Some(invalid)),
            ("nil-transfer", Some(invalid)),
            ("nil-artifact", Some(invalid)),
            ("not-manifested", Some(invalid)),
            ("hash", Some(invalid)),
            ("previous-format", Some(invalid)),
            ("wrong-chain", Some("v2 partition digest chain changed")),
            ("offset", Some("v2 partition artifact range is invalid")),
            (
                "manifest-overrun",
                Some("v2 partition artifact range is invalid"),
            ),
            ("gap", Some(contiguous)),
            ("pending", Some(contiguous)),
        ] {
            let mut open = first.clone();
            let frame_bytes = u64::try_from(TRANSFER_FRAME_BYTES).unwrap();
            match change {
                "valid" | "pending" => (),
                "session" => open.session.session_id = Uuid::from_u128(404),
                "fraction" => {
                    open.session.created_at = open
                        .session
                        .created_at
                        .with_nanosecond(
                            (open.session.created_at.timestamp_subsec_nanos() + 1) % 1_000_000_000,
                        )
                        .unwrap()
                }
                "index" => open.partition.index = MAXIMUM_PARTITIONS_PER_JOB,
                "zero" => open.partition.byte_count = 0,
                "too-large" => {
                    open.partition.byte_count = journal.session.partition_target_bytes + 1
                }
                "chunks" => open.partition.chunk_count = 2,
                "frame-boundary" => open.partition.byte_count = frame_bytes,
                "multiframe" => {
                    open.partition.byte_count = frame_bytes + 1;
                    open.partition.chunk_count = 2;
                }
                "wrong-multiframe" => open.partition.byte_count = frame_bytes + 1,
                "nil-transfer" => open.partition.transfer_id = Uuid::nil(),
                "nil-artifact" => open.partition.artifact_id = Uuid::nil(),
                "not-manifested" => open.partition.artifact_id = Uuid::from_u128(405),
                "hash" => open.partition.sha256.push('\n'),
                "previous-format" => open.partition.previous_sha256 = Some("invalid".into()),
                "wrong-chain" => open.partition.previous_sha256 = Some("a".repeat(64)),
                "offset" => open.partition.artifact_offset = 1,
                "manifest-overrun" => {
                    open.partition.byte_count = 2 * frame_bytes + 1;
                    open.partition.chunk_count = 3;
                }
                "gap" => open.partition.index = 2,
                _ => unreachable!(),
            }
            let result = admit(&open, Some(&journal), change == "pending", |_| {
                panic!("fresh offer probed a spool")
            });
            if let Some(reason) = reason {
                assert!(
                    matches!(result, Err(ClientError::InvalidTransfer(actual)) if actual == reason),
                    "{change}"
                );
            } else {
                assert_eq!(
                    result.unwrap(),
                    Admission::Needed {
                        replacement_index: None
                    },
                    "{change}"
                );
            }
        }
        journal.committed_partitions.push(first.partition.clone());
        for (pending, verified) in [(false, true), (true, true), (false, false), (true, false)] {
            let result = admit(&first, Some(&journal), pending, |_| Ok(verified));
            if verified {
                assert_eq!(result.unwrap(), Admission::AlreadyCommitted);
            } else if pending {
                assert!(
                    matches!(result, Err(ClientError::InvalidTransfer(reason)) if reason == contiguous)
                );
            } else {
                assert_eq!(
                    result.unwrap(),
                    Admission::Needed {
                        replacement_index: Some(0)
                    }
                );
            }
        }
        assert!(matches!(
            admit(&first, Some(&journal), false, |_| Err(
                ClientError::Storage("synthetic".into())
            )),
            Err(ClientError::Storage(_))
        ));
        let mut changed = first.clone();
        changed.partition.sha256 = "f".repeat(64);
        assert!(
            matches!(admit(&changed, Some(&journal), false, |_| panic!("changed descriptor probed spool")),
            Err(ClientError::InvalidTransfer(reason)) if reason == "committed v2 partition changed")
        );
        let mut next = offer(&journal, id, 1, 3, b"two");
        next.partition.transfer_id = first.partition.transfer_id;
        assert!(
            matches!(admit(&next, Some(&journal), false, |_| unreachable!()),
            Err(ClientError::InvalidTransfer(reason)) if reason == invalid)
        );

        let mut other = journal.manifests[&id].clone();
        other.artifact_id = Uuid::from_u128(405);
        journal.manifests.insert(other.artifact_id, other.clone());
        assert_eq!(
            admit(
                &offer(&journal, other.artifact_id, 1, 0, b"two"),
                Some(&journal),
                false,
                |_| unreachable!()
            )
            .unwrap(),
            Admission::Needed {
                replacement_index: None
            },
        );
        // Checked summation is tested with deliberately impossible retained accounting facts.
        journal.committed_partitions[0].byte_count = u64::MAX;
        let mut another = first.partition.clone();
        another.index = 1;
        another.transfer_id = Uuid::from_u128(201);
        journal.committed_partitions.push(another);
        let overflow = offer(&journal, id, 2, 0, b"x");
        assert!(
            matches!(admit(&overflow, Some(&journal), false, |_| unreachable!()),
            Err(ClientError::InvalidTransfer(reason)) if reason == "artifact offset overflow")
        );
    })
}

pub(super) fn chunk_and_commit(
    receiver: &mut V2ArtifactReceiver,
    open: &TransferOpen,
    bytes: &[u8],
) {
    let descriptor = &open.partition;
    let chunk = encode_binary_chunk(&TransferChunk {
        transfer_id: SwiftUuid(descriptor.transfer_id),
        sequence: 1,
        data: bytes.to_vec(),
        sha256: sha256_hex(bytes),
    })
    .unwrap();
    receiver.receive_binary_frame(&chunk).unwrap();
    receiver
        .commit_partition(&TransferPartitionComplete {
            job_id: open.session.job_id,
            session_id: open.session.session_id,
            partition_index: descriptor.index,
            transfer_id: descriptor.transfer_id,
            partition_sha256: descriptor.sha256.clone(),
        })
        .unwrap();
}

pub(super) fn receiver_fixture(generated: bool) -> (TempDir, V2ArtifactReceiver, Uuid) {
    let (mut manifest, mut journal) = manifest_admission_tests::seed();
    let temp = TempDir::new().unwrap();
    let layout = StorageLayout {
        root: temp.path().join("state"),
    };
    let jobs = V2JobStore::new(layout.clone()).unwrap();
    manifest.byte_count = 6;
    manifest.sha256 = sha256_hex(b"abcdef");
    manifest.scoped_note_policy = None;
    let destination = if generated {
        let directory = temp.path().join("vault");
        fs::create_dir(&directory).unwrap();
        journal.request.destination.as_mut().unwrap().binding_sha256 =
            GeneratedDestination::open(&directory)
                .unwrap()
                .binding_sha256()
                .unwrap();
        manifest.media_type = "application/json".into();
        manifest.relative_path = Some("synthetic.json".into());
        manifest.write_mode = Some(v2::FileWriteMode::Overwrite);
        Some(directory.to_string_lossy().into_owned())
    } else {
        journal.request.destination = None;
        journal.request.product = v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
            provider_id: "health_connect".into(),
            format: v2::RawSnapshotFormat::Json,
            scope: v2::RawSnapshotScope::AllAuthorizedSupportedData,
            include_exercise_routes: false,
        };
        journal.accepted.product_id = journal.request.product.product_id();
        journal.accepted.provider_id = Some("health_connect".into());
        journal.accepted.settings_snapshot_sha256 = None;
        manifest.kind = ArtifactKind::RawSnapshot;
        manifest.schema.id = "healthmd.raw-snapshot".into();
        manifest.media_type = "application/vnd.healthmd.raw-snapshot+json".into();
        manifest.relative_path = None;
        manifest.write_mode = None;
        manifest.logical_checksum_sha256 = Some("d".repeat(64));
        manifest.snapshot_status = Some("COMPLETE".into());
        manifest.provider_id = Some("health_connect".into());
        None
    };
    journal.request.created_at = journal.request.created_at.with_nanosecond(0).unwrap();
    journal.request.expires_at = journal.request.expires_at.with_nanosecond(0).unwrap();
    journal.accepted.accepted_at = journal.accepted.accepted_at.with_nanosecond(0).unwrap();
    journal.session.created_at = journal.session.created_at.with_nanosecond(0).unwrap();
    let hash = v2::request_fingerprint(&journal.request).unwrap();
    journal.accepted.request_fingerprint.clone_from(&hash);
    journal.session.request_fingerprint = hash;
    jobs.save(&V2JobRecord::new(journal.request.clone(), destination))
        .unwrap();
    let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
    receiver
        .prepare(journal.request, journal.accepted, journal.session)
        .unwrap();
    let artifact = manifest.artifact_id;
    receiver.store_manifest(manifest).unwrap();
    (temp, receiver, artifact)
}

pub(super) fn receiver_controls(generated: bool) {
    let (_temp, mut receiver, artifact) = receiver_fixture(generated);
    let layout = receiver.layout.clone();
    let jobs = receiver.jobs.clone();
    let journal = receiver.journal.as_ref().unwrap().clone();
    let id = journal.request.job_id;
    let first_bytes = b"abc";
    let second_bytes = b"def";
    let open_receiver = |receiver: &mut V2ArtifactReceiver| {
        receiver
            .prepare(
                journal.request.clone(),
                journal.accepted.clone(),
                journal.session.clone(),
            )
            .unwrap()
    };
    let first = offer(
        receiver.journal.as_ref().unwrap(),
        artifact,
        0,
        0,
        first_bytes,
    );
    let (disposition, facts) = receiver.disposition_for_runner(first.clone()).unwrap();
    assert_eq!(disposition.disposition, TransferDispositionKind::Needed);
    assert_eq!(facts["spool"], "unobserved");
    assert_eq!(facts["journal"]["committedCount"], 0);
    chunk_and_commit(&mut receiver, &first, first_bytes);

    let second = offer(
        receiver.journal.as_ref().unwrap(),
        artifact,
        1,
        3,
        second_bytes,
    );
    assert_eq!(
        receiver.disposition(second.clone()).unwrap().disposition,
        TransferDispositionKind::Needed
    );
    let (disposition, facts) = receiver.disposition_for_runner(first.clone()).unwrap();
    assert_eq!(
        disposition.disposition,
        TransferDispositionKind::AlreadyCommitted
    );
    assert_eq!(facts["spool"], "verified");
    assert_eq!(facts["pending"], true);
    assert_eq!(facts["journal"]["retained"], facts["partition"]);
    let path = receiver
        .session_directory(id)
        .unwrap()
        .join("receiver-journal.json");
    let before = fs::read(&path).unwrap();
    assert!(
        matches!(receiver.disposition(second.clone()), Err(ClientError::InvalidTransfer(reason))
        if reason == "v2 partitions must be globally contiguous")
    );
    assert_eq!(fs::read(&path).unwrap(), before);
    chunk_and_commit(&mut receiver, &second, second_bytes);

    let first_path = partition_path(&layout, id, 0).unwrap();
    let second_path = partition_path(&layout, id, 1).unwrap();
    let retained = load_journal(&path).unwrap().committed_partitions;
    for malformed in [false, true] {
        drop(receiver);
        if malformed {
            fs::write(&first_path, b"bad").unwrap();
        } else {
            fs::remove_file(&first_path).unwrap();
        }
        receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        open_receiver(&mut receiver);
        let checkpoint = fs::read(&path).unwrap();
        let frontier = jobs.load(id).unwrap();
        let mut changed = first.clone();
        changed.partition.sha256 = "a".repeat(64);
        assert!(matches!(receiver.disposition(changed),
            Err(ClientError::InvalidTransfer(reason)) if reason == "committed v2 partition changed"));
        if malformed {
            assert_eq!(fs::read(&first_path).unwrap(), b"bad");
        }
        let (disposition, facts) = receiver.disposition_for_runner(first.clone()).unwrap();
        assert_eq!(disposition.disposition, TransferDispositionKind::Needed);
        assert_eq!(facts["spool"], "stale");
        assert_eq!(facts["journal"]["committedCount"], 2);
        assert_eq!(
            receiver.pending.as_ref().unwrap().replacement_index,
            Some(0)
        );
        assert_eq!(fs::read(&path).unwrap(), checkpoint);
        chunk_and_commit(&mut receiver, &first, first_bytes);
        let after = jobs.load(id).unwrap();
        assert_eq!(
            (after.committed_partitions, after.committed_bytes),
            (frontier.committed_partitions, frontier.committed_bytes)
        );
        assert_eq!(load_journal(&path).unwrap().committed_partitions, retained);
        assert_eq!(fs::read(&first_path).unwrap(), first_bytes);
        assert_eq!(fs::read(&second_path).unwrap(), second_bytes);
        assert_eq!(
            receiver.disposition(first.clone()).unwrap().disposition,
            TransferDispositionKind::AlreadyCommitted
        );
    }
}

fn live() -> Trace {
    capture(|| {
        receiver_controls(false);
        receiver_controls(true);
    })
}

fn frame(trace: Trace) -> (Value, Value) {
    let (checks, actions): (Vec<_>, Vec<_>) = trace.into_iter().unzip();
    (
        json!({"version":1,"role":"direct_v2_partition_admission_compare","checks":checks}),
        json!({"actions":actions}),
    )
}

#[test]
fn native_v2_partition_admission_preserves_the_committed_frontier() {
    let rows = [("matrix", matrix()), ("receiver", live())];
    assert_eq!(rows[0].1.len(), 30);
    assert_eq!(rows[1].1.len(), 20);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V2_PARTITION_ADMISSION_ORACLE") {
        let rows: Vec<_> = rows
            .into_iter()
            .map(|(name, trace)| {
                let (frame, expected) = frame(trace);
                json!({"name":name,"frame":frame,"expected":expected})
            })
            .collect();
        fs::write(path, serde_json::to_vec_pretty(&rows).unwrap()).unwrap();
    }
}

async fn compare(runner: &GeneratedFileProjectionRunner, matched: bool) {
    for trace in [matrix(), live()] {
        let (input, expected) = frame(trace);
        let response = runner
            .replay_synthetic_direct_control_frames(
                vec![input],
                tokio::time::Instant::now() + std::time::Duration::from_secs(30),
            )
            .await;
        if matched {
            assert_eq!(response.unwrap(), expected);
        } else {
            assert!(response.is_err());
        }
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed synthetic v2 partition witness"]
async fn sealed_native_v2_partition_admission_preserves_fallback() {
    let bundle = PathBuf::from(std::env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let pin = std::env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &pin).unwrap();
    compare(&runner, true).await;
    assert!(matches!(
        GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &"0".repeat(64)),
        Err(ClientError::UnexpectedMessage)
    ));
    assert_eq!(live().len(), 20);
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires an installed protected Windows v2 partition witness"]
async fn windows_native_v2_partition_admission_preserves_fallback() {
    let slot = PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let pin = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, matched) in [(pin, true), ("0".repeat(64), false)] {
        let runner =
            GeneratedFileProjectionRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        compare(&runner, matched).await;
    }
}
