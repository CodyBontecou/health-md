use std::path::PathBuf;

use chrono::Utc;
use healthmd_client::{
    direct::{DirectClient, PrivateAndroidRunner, PrivateAndroidRunnerPins},
    job::JobState,
    secure_channel::SecureChannel,
    trust::{TrustState, TrustedClient},
};
use healthmd_protocol::{
    crypto,
    wire::{PairingRequest, TransferCapabilities},
};
use tokio::time::{sleep, timeout};

use super::*;

#[tokio::test]
#[ignore = "requires a sealed local preview and independent runtime and package digests"]
async fn feature_library_checks_installed_runner_pins_before_dispatch() {
    let path = |key| PathBuf::from(std::env::var_os(key).unwrap());
    let node = path("HEALTHMD_PROTOCOL_CONFORMANCE_NODE");
    let package = path("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE");
    let pins = PrivateAndroidRunnerPins {
        runtime_sha256: std::env::var("HEALTHMD_PRIVATE_RUNNER_RUNTIME_SHA256").unwrap(),
        runtime_libraries: serde_json::from_str(
            &std::env::var("HEALTHMD_PRIVATE_RUNNER_RUNTIME_LIBRARIES").unwrap(),
        )
        .unwrap(),
        package_sha256: std::env::var("HEALTHMD_PRIVATE_RUNNER_PACKAGE_SHA256").unwrap(),
    };
    for tamper in [
        None,
        Some("runtime"),
        Some("package"),
        Some("library"),
        Some("omission"),
    ] {
        let mut pins = pins.clone();
        match tamper {
            Some("runtime") => pins.runtime_sha256 = "0".repeat(64),
            Some("package") => pins.package_sha256 = "0".repeat(64),
            Some("library") => match pins.runtime_libraries.values_mut().next() {
                Some(digest) => *digest = "0".repeat(64),
                None => continue,
            },
            Some("omission") => {
                if pins.runtime_libraries.pop_first().is_none() {
                    continue;
                }
            }
            _ => {}
        }
        let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
        exercise_export(runner, tamper.is_none()).await;
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires the separately staged read-only private runner bundle"]
async fn feature_library_protects_bound_readonly_installation() {
    use std::{
        fs,
        os::unix::fs::{PermissionsExt as _, symlink},
    };
    let root = PathBuf::from(std::env::var_os("HEALTHMD_PRIVATE_RUNNER_BUNDLE").unwrap());
    let digest = std::env::var("HEALTHMD_PRIVATE_RUNNER_BUNDLE_SHA256").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&root, &digest).unwrap();
    exercise_export(runner, true).await;
    let permissions = |mode| fs::Permissions::from_mode(mode);
    let manifest = root.join("runner-manifest.json");
    let original = fs::read(&manifest).unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&root, &digest).unwrap();
    fs::set_permissions(&manifest, permissions(0o644)).unwrap();
    assert!(PrivateAndroidRunner::from_installed_bundle(&root, &digest).is_err());
    let mut changed = original.clone();
    changed.push(b' ');
    fs::write(&manifest, changed).unwrap();
    fs::set_permissions(&manifest, permissions(0o444)).unwrap();
    assert!(PrivateAndroidRunner::from_installed_bundle(&root, &digest).is_err());
    exercise_export(runner, false).await;
    fs::set_permissions(&manifest, permissions(0o644)).unwrap();
    fs::write(&manifest, original).unwrap();
    fs::set_permissions(&manifest, permissions(0o444)).unwrap();

    let runner = PrivateAndroidRunner::from_installed_bundle(&root, &digest).unwrap();
    let preview = root.join("preview");
    let package = preview.join("package.json");
    let held = TempDir::new_in(root.parent().unwrap()).unwrap();
    let held_package = held.path().join("package.json");
    fs::set_permissions(&preview, permissions(0o755)).unwrap();
    fs::rename(&package, &held_package).unwrap();
    symlink(&held_package, &package).unwrap();
    fs::set_permissions(&preview, permissions(0o555)).unwrap();
    assert!(PrivateAndroidRunner::from_installed_bundle(&root, &digest).is_err());
    exercise_export(runner, false).await;
    fs::set_permissions(&preview, permissions(0o755)).unwrap();
    fs::remove_file(&package).unwrap();
    fs::rename(&held_package, &package).unwrap();
    fs::set_permissions(&preview, permissions(0o555)).unwrap();
    PrivateAndroidRunner::from_installed_bundle(&root, &digest).unwrap();
}

async fn exercise_export(runner: PrivateAndroidRunner, accepted: bool) {
    let temporary = TempDir::new().unwrap();
    let layout = StorageLayout {
        root: temporary.path().join("state"),
    };
    let credentials = MemoryCredentials::default();
    let client = DirectClient::with_credentials(layout.clone(), credentials.clone())
        .unwrap()
        .with_private_android_runner(runner);
    let source = SwiftUuid(Uuid::new_v4());
    let owner = client.identity.installation_id;
    let reconnect_secret = [42; 32];
    let now = Utc::now().with_nanosecond(0).unwrap();
    let mut trust = TrustState::empty(owner);
    trust
        .save_client(TrustedClient {
            installation_id: source,
            display_name: "Synthetic peer".into(),
            platform: Some(PeerPlatform::Android),
            reconnect_secret: reconnect_secret.to_vec(),
            paired_at: now,
            last_connected_at: now,
            wake: None,
        })
        .unwrap();
    TrustStore::new(credentials).save(&trust).await.unwrap();
    let request = v2::ExportRequest {
        job_id: Uuid::new_v4(),
        created_at: now,
        expires_at: now + chrono::Duration::days(7),
        source_installation_id: source.0,
        date_selection: v2::DateSelection::AllAvailable,
        product: v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
            provider_id: "health_connect".into(),
            format: v2::RawSnapshotFormat::Json,
            scope: v2::RawSnapshotScope::AllAuthorizedSupportedData,
            include_exercise_routes: false,
        },
        destination: None,
    };
    let port = {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        listener.local_addr().unwrap().port()
    };
    let export = client.export_android(
        request.clone(),
        None,
        Some(source.0),
        port,
        Duration::from_secs(25),
    );
    let peer = async {
        let mut channel = reconnect(port, source, owner, &reconnect_secret).await;
        advertise_source(&mut channel, source).await;
        let received = channel.receive_v2().await;
        if !accepted {
            assert!(matches!(received, Err(ClientError::Connection(_))));
            return;
        }
        assert!(
            matches!(received.unwrap().message, v2::Message::ExportRequest(value) if value == request)
        );
        channel
            .send_v2(&v2::Envelope::new(v2::Message::ExportRejected(
                v2::ExportFailure {
                    job_id: Some(request.job_id),
                    code: v2::ErrorCode::UnsupportedProvider,
                    phase: v2::ExportPhase::Preparing,
                    retryable: false,
                    public_message: "Synthetic unsupported provider.".into(),
                    details: Default::default(),
                },
            )))
            .await
            .unwrap();
    };
    let (result, ()) = timeout(Duration::from_secs(30), async {
        tokio::join!(export, peer)
    })
    .await
    .unwrap();
    let job = client.v2_job_record(request.job_id).unwrap();
    if !accepted {
        assert!(matches!(result, Err(ClientError::ExportPaused(id)) if id == request.job_id));
        assert_eq!(job.state, JobState::Paused);
    } else {
        assert!(
            matches!(result, Err(ClientError::ExportRejected(error)) if error.code == v2::ErrorCode::UnsupportedProvider)
        );
        assert_eq!(job.state, JobState::Failed);
    }
    assert!(job.response_artifact.is_none());
}

async fn reconnect(
    port: u16,
    source: SwiftUuid,
    owner: SwiftUuid,
    secret: &[u8; 32],
) -> SecureChannel {
    let stream = loop {
        if let Ok(stream) = TcpStream::connect(("127.0.0.1", port)).await {
            break stream;
        }
        sleep(Duration::from_millis(10)).await;
    };
    let mut packet = PacketConnection::new(stream);
    let (private, public) = crypto::ephemeral_key_pair().unwrap();
    let nonce = crypto::random_bytes::<32>().unwrap();
    packet
        .send(&SyncPacket::PairingRequest(Unlabeled::from(
            PairingRequest {
                protocol_version: 2,
                device_name: "Synthetic peer".into(),
                client_public_key: public.to_vec(),
                client_nonce: nonce.to_vec(),
                code_verifier: Vec::new(),
                client_installation_id: Some(source),
                trusted_verifier: Some(
                    crypto::trusted_client_verifier(secret, source.0, &public, &nonce).to_vec(),
                ),
            },
        )))
        .await
        .unwrap();
    let SyncPacket::PairingResponse(Unlabeled { value: reply }) = packet.receive().await.unwrap()
    else {
        panic!("expected native pairing response");
    };
    assert_eq!(reply.mac_installation_id, Some(owner));
    let proof = crypto::trusted_server_verifier(
        secret,
        source.0,
        &public,
        &nonce,
        owner.0,
        &reply.server_public_key,
        &reply.server_nonce,
    );
    assert!(crypto::constant_time_equal(
        reply.authentication_verifier.as_deref().unwrap(),
        &proof
    ));
    let shared = crypto::x25519_shared_secret(&private, &reply.server_public_key).unwrap();
    let key = crypto::session_key(&shared, &nonce, &reply.server_nonce);
    SecureChannel::new(packet, key, owner.0, "Synthetic native host".into())
}

async fn advertise_source(channel: &mut SecureChannel, source: SwiftUuid) {
    channel
        .send(&DirectMessage::Hello(Unlabeled::from(PeerCapabilities {
            export_history_observation_versions: None,
            scoped_daily_note_versions: None,
            protocol_versions: vec![2],
            platform: PeerPlatform::Android,
            installation_id: source,
            supported_raw_profiles: Vec::new(),
            supports_durable_jobs: true,
            supports_canonical_extraction: true,
            transfer: TransferCapabilities::default(),
            query: None,
            wake: None,
        })))
        .await
        .unwrap();
    assert!(
        matches!(channel.receive().await.unwrap(), SecurePayload::Message(message)
        if matches!(*message, DirectMessage::Hello(_)))
    );
    channel
        .send_v2(&v2::Envelope::new(v2::Message::SourceHello(
            v2::SourceHello {
                source: v2::SourceIdentity {
                    installation_id: source.0,
                    platform: v2::SourcePlatform::Android,
                    display_name: "Synthetic peer".into(),
                    app_version: "test".into(),
                },
                products: vec![v2::ProductCapability {
                    product_id: v2::ProductId::AndroidProviderNativeSnapshotV1,
                    artifact_schema: v2::ArtifactSchema {
                        id: "healthmd.android_provider_native_snapshot".into(),
                        major: 1,
                    },
                    formats: vec![v2::ArtifactFormat::Json],
                    providers: vec!["health_connect".into()],
                    settings_policies: Vec::new(),
                    supports_resume: true,
                }],
                limits: v2::ProtocolLimits {
                    maximum_control_bytes: 2 * 1024 * 1024,
                    maximum_chunk_bytes: 512 * 1024,
                    preferred_partition_bytes: 512 * 1024,
                },
            },
        )))
        .await
        .unwrap();
}
