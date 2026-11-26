use std::path::{Path, PathBuf};

use tokio::net::TcpSocket;

use super::*;
use crate::{
    direct::android_transfer::{SYNTHETIC_ACK_DROP, SyntheticAckDrop},
    v2_receiver::V2ArtifactReceiver,
};

#[tokio::test]
#[ignore = "requires the exact signed synthetic Android sender and a sealed private runtime"]
async fn installed_android_raw_sender_reopens_after_lost_partition_acknowledgment() {
    check_installed_raw_acknowledgment_drop(SyntheticAckDrop::Partition, None).await;
}

#[tokio::test]
#[ignore = "requires the exact signed synthetic Android sender and a sealed private runtime"]
async fn installed_android_raw_sender_replays_lost_final_acknowledgment() {
    check_installed_raw_acknowledgment_drop(SyntheticAckDrop::Final, None).await;
}

#[tokio::test]
#[ignore = "requires the signed synthetic Android sender and two installed preview slots"]
async fn installed_android_raw_sender_replays_lost_final_acknowledgment_after_preview_rollback() {
    check_installed_raw_acknowledgment_drop(SyntheticAckDrop::Final, Some(PreviewRollback::read()))
        .await;
}

#[tokio::test]
#[ignore = "requires the signed synthetic Android sender and two installed preview slots"]
async fn installed_android_raw_sender_reopens_after_lost_partition_acknowledgment_and_preview_rollback()
 {
    check_installed_raw_acknowledgment_drop(
        SyntheticAckDrop::Partition,
        Some(PreviewRollback::read()),
    )
    .await;
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewRollback {
    prefix: PathBuf,
    candidate: PreviewSlot,
    predecessor: PreviewSlot,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewSlot {
    archive_sha256: String,
    bundle: PathBuf,
    bundle_sha256: String,
}

impl PreviewRollback {
    fn read() -> Self {
        let path = std::env::var_os("HEALTHMD_INSTALLED_ANDROID_RAW_ROLLBACK")
            .expect("explicit preview rollback configuration");
        let rollback: Self = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_ne!(
            rollback.candidate.archive_sha256,
            rollback.predecessor.archive_sha256
        );
        assert_ne!(
            rollback.candidate.bundle_sha256,
            rollback.predecessor.bundle_sha256
        );
        rollback
    }

    fn runner(&self, slot: &PreviewSlot) -> PrivateAndroidRunner {
        assert!(healthmd_protocol::transfer::is_sha256(&slot.archive_sha256));
        assert_eq!(
            fs::read_link(self.prefix.join("current")).unwrap(),
            PathBuf::from("versions").join(&slot.archive_sha256),
        );
        PrivateAndroidRunner::from_installed_bundle(&slot.bundle, &slot.bundle_sha256).unwrap()
    }
}

async fn check_installed_raw_acknowledgment_drop(
    interruption: SyntheticAckDrop,
    rollback: Option<PreviewRollback>,
) {
    use std::os::unix::fs::MetadataExt as _;

    let root = std::path::PathBuf::from(
        std::env::var_os("HEALTHMD_INSTALLED_ANDROID_RAW_ROOT")
            .expect("explicit fixture directory"),
    );
    assert!(root.is_absolute() && root.canonicalize().unwrap() == root);
    assert!(fs::read_dir(&root).unwrap().next().is_none());
    let format = match std::env::var("HEALTHMD_INSTALLED_ANDROID_RAW_FORMAT").as_deref() {
        Ok("json") => v2::RawSnapshotFormat::Json,
        Ok("ndjson") => v2::RawSnapshotFormat::Ndjson,
        _ => panic!("expected explicit synthetic raw format"),
    };
    let pairing_code = std::env::var("HEALTHMD_INSTALLED_ANDROID_RAW_PAIRING_CODE").unwrap();
    assert!(pairing_code.len() == 20 && pairing_code.bytes().all(|byte| byte.is_ascii_digit()));
    let source = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abced);
    let job = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcf4);
    let temporary = TempDir::new_in(&root).unwrap();
    let credentials = MemoryCredentials::default();
    let client = test_client_with_credentials(&temporary, credentials.clone());
    let fixture = kotlin_direct_raw_fixture(
        Utc::now().with_nanosecond(0).unwrap(),
        source,
        client.identity.installation_id.0,
        job,
        format,
    );
    let listener = listen(0);
    let port = listener.local_addr().unwrap().port();
    let paired = SYNTHETIC_RESUME_LISTENER
        .scope(
            std::cell::RefCell::new(Some(listener)),
            client.pair(
                "123456",
                &pairing_code,
                port,
                Duration::from_secs(90),
                |actual| {
                    assert_eq!(actual, port);
                    mark(&root, "port", actual.to_string());
                },
            ),
        )
        .await
        .expect("isolated synthetic Android pairing");
    assert_eq!(paired.device.installation_id.0, source);
    assert_eq!(paired.device.platform, Some(PeerPlatform::Android));

    let (prepublication, mut prepublication_events) = tokio::sync::mpsc::channel(1);
    let (confirmed, mut confirmed_events) = tokio::sync::mpsc::channel(1);
    let comparison_runner = |runner: PrivateAndroidRunner| {
        runner
            .with_synthetic_raw_prepublication_comparison(prepublication.clone())
            .with_synthetic_raw_snapshot_comparison(confirmed.clone())
    };
    let client = if interruption == SyntheticAckDrop::Final || rollback.is_some() {
        let runner = rollback
            .as_ref()
            .map_or_else(private_direct_test_runner, |rollback| {
                let runner = rollback.runner(&rollback.candidate);
                mark(
                    &root,
                    "preview-before",
                    rollback.candidate.archive_sha256.clone(),
                );
                runner
            });
        client.with_private_android_runner(comparison_runner(runner))
    } else {
        client
    };
    let paused = SYNTHETIC_RESUME_LISTENER
        .scope(
            std::cell::RefCell::new(Some(listen(port))),
            SYNTHETIC_ACK_DROP.scope(
                (job, interruption),
                client.export_android(
                    fixture.request.clone(),
                    None,
                    Some(source),
                    port,
                    Duration::from_secs(50),
                ),
            ),
        )
        .await;
    assert!(
        matches!(paused, Err(ClientError::ExportPaused(id)) if id == job),
        "{paused:?}"
    );
    let paused = client.v2_job_record(job).unwrap();
    assert_eq!(
        paused.state,
        if interruption == SyntheticAckDrop::Partition {
            JobState::Paused
        } else {
            JobState::AwaitingPeerAcknowledgement
        },
    );
    assert_eq!(paused.committed_partitions, 1);
    assert_eq!(paused.committed_bytes, fixture.manifest.byte_count);
    assert!(confirmed_events.try_recv().is_err());
    let partition = client
        .layout
        .v2_artifact_spools_dir()
        .join(job.to_string())
        .join("partition-00000000.bin");
    assert_eq!(fs::read(&partition).unwrap(), fixture.snapshot);
    let publication = if interruption == SyntheticAckDrop::Final {
        assert_eq!(
            prepublication_events.try_recv(),
            Ok(SyntheticRawSnapshotComparison::Matched),
        );
        let descriptor = paused
            .response_artifact
            .as_ref()
            .expect("Rust published before final acknowledgment");
        assert_eq!(descriptor.status, "partial_success");
        assert_eq!(descriptor.sha256, fixture.manifest.sha256);
        assert_eq!(descriptor.byte_count, fixture.manifest.byte_count);
        let published = V2ArtifactReceiver::new(
            client.layout.clone(),
            V2JobStore::new(client.layout.clone()).unwrap(),
        )
        .receipt(job)
        .unwrap();
        assert_eq!(fs::read(&published.path).unwrap(), fixture.snapshot);
        let metadata = fs::metadata(&published.path).unwrap();
        Some((
            published.path,
            metadata.dev(),
            metadata.ino(),
            metadata.modified().unwrap(),
        ))
    } else {
        assert!(paused.response_artifact.is_none());
        assert!(prepublication_events.try_recv().is_err());
        assert!(
            !client
                .layout
                .v2_response_spools_dir()
                .join(job.to_string())
                .exists(),
            "the unacknowledged partition must precede native publication"
        );
        None
    };
    mark(&root, "paused", paused.committed_bytes.to_string());
    drop(client);

    tokio::time::timeout(Duration::from_secs(100), async {
        while !root.join("continue").is_file() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("first installed process must exit before resuming");

    let predecessor_runner = || {
        rollback
            .as_ref()
            .map_or_else(private_direct_test_runner, |rollback| {
                rollback.runner(&rollback.predecessor)
            })
    };
    let recovery_runner = predecessor_runner();
    let client = test_client_with_credentials(&temporary, credentials)
        .with_private_android_runner(comparison_runner(predecessor_runner()));
    assert_eq!(client.v2_job_record(job).unwrap(), paused);
    let listener = listen(port);
    if let Some(rollback) = &rollback {
        mark(
            &root,
            "preview-after",
            rollback.predecessor.archive_sha256.clone(),
        );
    }
    mark(&root, "resume-ready", port.to_string());
    let outcome = SYNTHETIC_RESUME_LISTENER
        .scope(
            std::cell::RefCell::new(Some(listener)),
            client.resume_android_with_private_recovery(
                &recovery_runner,
                job,
                Some(source),
                port,
                Duration::from_secs(75),
            ),
        )
        .await
        .expect("resume the retained Android sender journal");
    assert_eq!(outcome.receipt.status, "partial_success");
    assert_eq!(outcome.receipt.sha256, fixture.manifest.sha256);
    assert_eq!(fs::read(&outcome.receipt.path).unwrap(), fixture.snapshot);
    let completed = client.v2_job_record(job).unwrap();
    assert_eq!(completed.state, JobState::Completed);
    if let Some((path, device, inode, modified)) = publication {
        assert_eq!(path, outcome.receipt.path);
        let metadata = fs::metadata(path).unwrap();
        assert_eq!(
            (metadata.dev(), metadata.ino(), metadata.modified().unwrap()),
            (device, inode, modified)
        );
        assert_eq!(completed.response_artifact, paused.response_artifact);
        assert_eq!(
            prepublication_events.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        );
    } else {
        assert_comparison(&mut prepublication_events).await;
    }
    assert_comparison(&mut confirmed_events).await;
    assert!(!partition.exists());
    mark(&root, "qualified", fixture.manifest.sha256);
}

async fn assert_comparison(
    receiver: &mut tokio::sync::mpsc::Receiver<SyntheticRawSnapshotComparison>,
) {
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(20), receiver.recv())
            .await
            .unwrap(),
        Some(SyntheticRawSnapshotComparison::Matched),
    );
}

fn listen(port: u16) -> TcpListener {
    let socket = TcpSocket::new_v4().unwrap();
    socket.set_reuseaddr(true).unwrap();
    socket
        .bind(SocketAddr::from(([127, 0, 0, 1], port)))
        .unwrap();
    socket.listen(8).unwrap()
}

fn mark(root: &Path, name: &str, value: String) {
    use std::io::Write as _;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(root.join(name))
        .unwrap()
        .write_all(value.as_bytes())
        .unwrap();
}
