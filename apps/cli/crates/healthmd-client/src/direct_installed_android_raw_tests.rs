use std::path::Path;

use tokio::net::TcpSocket;

use super::*;

#[tokio::test]
#[ignore = "requires the exact signed synthetic Android sender and a sealed private runtime"]
async fn installed_android_raw_sender_reopens_after_lost_partition_acknowledgment() {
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

    let paused = SYNTHETIC_RESUME_LISTENER
        .scope(
            std::cell::RefCell::new(Some(listen(port))),
            crate::direct::android_transfer::SYNTHETIC_DROP_COMMITTED_PARTITION_ACK.scope(
                job,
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
    assert_eq!(paused.state, JobState::Paused);
    assert_eq!(paused.committed_partitions, 1);
    assert_eq!(paused.committed_bytes, fixture.manifest.byte_count);
    assert!(paused.response_artifact.is_none());
    let partition = client
        .layout
        .v2_artifact_spools_dir()
        .join(job.to_string())
        .join("partition-00000000.bin");
    assert_eq!(fs::read(&partition).unwrap(), fixture.snapshot);
    mark(&root, "paused", paused.committed_bytes.to_string());
    drop(client);

    tokio::time::timeout(Duration::from_secs(100), async {
        while !root.join("continue").is_file() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("first installed process must exit before resuming");

    let (prepublication, mut prepublication_events) = tokio::sync::mpsc::channel(1);
    let (confirmed, mut confirmed_events) = tokio::sync::mpsc::channel(1);
    let client = test_client_with_credentials(&temporary, credentials).with_private_android_runner(
        private_direct_test_runner()
            .with_synthetic_raw_prepublication_comparison(prepublication)
            .with_synthetic_raw_snapshot_comparison(confirmed),
    );
    assert_eq!(client.v2_job_record(job).unwrap(), paused);
    let listener = listen(port);
    mark(&root, "resume-ready", port.to_string());
    let outcome = SYNTHETIC_RESUME_LISTENER
        .scope(
            std::cell::RefCell::new(Some(listener)),
            client.resume_android_with_private_recovery(
                &private_direct_test_runner(),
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
    assert_eq!(fs::read(outcome.receipt.path).unwrap(), fixture.snapshot);
    assert_eq!(
        client.v2_job_record(job).unwrap().state,
        JobState::Completed
    );
    for receiver in [&mut prepublication_events, &mut confirmed_events] {
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(20), receiver.recv())
                .await
                .unwrap(),
            Some(SyntheticRawSnapshotComparison::Matched),
        );
    }
    assert!(!partition.exists());
    mark(&root, "qualified", fixture.manifest.sha256);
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
