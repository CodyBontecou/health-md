use std::{collections::HashMap, sync::Mutex, time::Duration};

use async_trait::async_trait;
use chrono::Timelike as _;
use healthmd_client::{
    ClientError,
    credentials::CredentialStore,
    handshake::{AuthenticatedConnection, authenticate},
    packet::PacketConnection,
    secure_channel::{SecurePayload, V2SecurePayload},
    storage::StorageLayout,
    trust::TrustStore,
    v2_job::{V2JobRecord, V2JobStore},
    v2_receiver::V2ArtifactReceiver,
};
use healthmd_protocol::{
    encoding::SwiftUuid,
    v2,
    wire::{DirectMessage, PairingRejected, PeerCapabilities, PeerPlatform, SyncPacket, Unlabeled},
};
use secrecy::{ExposeSecret as _, SecretString};
use tempfile::TempDir;
use tokio::net::{TcpListener, TcpStream};
use uuid::Uuid;

#[derive(Clone, Default)]
struct MemoryCredentials(std::sync::Arc<Mutex<HashMap<String, String>>>);

#[async_trait]
impl CredentialStore for MemoryCredentials {
    async fn get(&self, account: &str) -> Result<Option<SecretString>, ClientError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(account)
            .cloned()
            .map(SecretString::from))
    }

    async fn set(&self, account: &str, value: SecretString) -> Result<(), ClientError> {
        self.0
            .lock()
            .unwrap()
            .insert(account.into(), value.expose_secret().to_owned());
        Ok(())
    }

    async fn delete(&self, account: &str) -> Result<(), ClientError> {
        self.0.lock().unwrap().remove(account);
        Ok(())
    }
}

/// Manual cross-language gate. Run this ignored listener in the background, then run the Android
/// `LiveCliInteropTest` with matching `HEALTHMD_LIVE_DIRECT_PORT` and pairing code variables.
#[tokio::test]
#[ignore = "requires the Kotlin live interoperability test"]
#[allow(clippy::too_many_lines)]
async fn accepts_android_pairing_and_v2_negotiation() {
    let port = std::env::var("HEALTHMD_LIVE_DIRECT_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(18_647);
    let pairing_code = std::env::var("HEALTHMD_LIVE_PAIRING_CODE")
        .unwrap_or_else(|_| "12345678901234567890".into());
    let listener = TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    eprintln!("ANDROID_LIVE_LISTENER_READY:{port}");
    let (stream, _) = listener.accept().await.unwrap();
    let server_id = SwiftUuid(Uuid::parse_str("01234567-89ab-4cde-8fab-0123456789ab").unwrap());
    let store = TrustStore::new(MemoryCredentials::default());
    let mut connection = authenticate(
        PacketConnection::new(stream),
        server_id,
        "Rust live-test CLI",
        Some(("123456", &pairing_code)),
        &store,
        Duration::from_secs(30),
    )
    .await
    .unwrap();
    assert_eq!(connection.pairing_protocol_version, 3);

    connection
        .channel
        .send(&DirectMessage::Hello(Unlabeled::from(
            PeerCapabilities::portable_cli_all_versions(server_id),
        )))
        .await
        .unwrap();
    let SecurePayload::Message(message) = connection.channel.receive().await.unwrap() else {
        panic!("expected Android negotiation hello");
    };
    let DirectMessage::Hello(Unlabeled { value: hello }) = *message else {
        panic!("expected Android negotiation hello");
    };
    assert_eq!(hello.platform, PeerPlatform::Android);
    assert_eq!(hello.protocol_versions, vec![2]);
    assert_eq!(hello.installation_id.0, connection.device.installation_id.0);

    let envelope = connection.channel.receive_v2().await.unwrap();
    let v2::Message::SourceHello(source) = envelope.message else {
        panic!("expected Android source capabilities");
    };
    assert_eq!(source.source.platform, v2::SourcePlatform::Android);
    assert_eq!(
        source.source.installation_id,
        connection.device.installation_id.0
    );
    assert!(
        source
            .products
            .iter()
            .any(|product| product.product_id == v2::ProductId::AndroidProviderNativeSnapshotV1)
    );

    connection
        .channel
        .send_v2(&v2::Envelope::new(v2::Message::StatusRequest(
            v2::StatusRequest {
                requested_at: chrono::Utc::now(),
            },
        )))
        .await
        .unwrap();
    let response = connection.channel.receive_v2().await.unwrap();
    let v2::Message::StatusResponse(status) = response.message else {
        panic!("expected Android status response");
    };
    assert_eq!(
        status.source.installation_id,
        connection.device.installation_id.0
    );
    assert!(
        status
            .available_products
            .contains(&v2::ProductId::AndroidProviderNativeSnapshotV1)
    );

    let now = chrono::Utc::now()
        .with_nanosecond(0)
        .expect("zero nanoseconds are valid");
    let request = v2::ExportRequest {
        job_id: Uuid::new_v4(),
        created_at: now,
        expires_at: now + chrono::Duration::days(7),
        source_installation_id: connection.device.installation_id.0,
        date_selection: v2::DateSelection::Exact {
            start_date: "2026-07-23".into(),
            end_date: "2026-07-23".into(),
        },
        product: v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
            provider_id: "health_connect".into(),
            format: v2::RawSnapshotFormat::Json,
            scope: v2::RawSnapshotScope::AllAuthorizedSupportedData,
            include_exercise_routes: false,
        },
        destination: None,
    };
    let temporary = TempDir::new().unwrap();
    let layout = StorageLayout {
        root: temporary.path().join("state"),
    };
    let jobs = V2JobStore::new(layout.clone()).unwrap();
    jobs.save(&V2JobRecord::new(request.clone(), None)).unwrap();
    let mut receiver = V2ArtifactReceiver::new(layout, jobs);
    connection
        .channel
        .send_v2(&v2::Envelope::new(v2::Message::ExportRequest(
            request.clone(),
        )))
        .await
        .unwrap();

    let mut accepted = None;
    loop {
        match connection.channel.receive_v2_payload().await.unwrap() {
            V2SecurePayload::BinaryTransferFrame(frame) => {
                let acknowledgement = receiver.receive_binary_frame(&frame).unwrap();
                connection
                    .channel
                    .send_v2(&v2::Envelope::new(
                        v2::Message::TransferChunkAcknowledgement(acknowledgement),
                    ))
                    .await
                    .unwrap();
            }
            V2SecurePayload::Message(envelope) => match envelope.message {
                v2::Message::ExportAccepted(value) => accepted = Some(value),
                v2::Message::TransferSession(session) => receiver
                    .prepare(request.clone(), accepted.clone().unwrap(), session)
                    .unwrap(),
                v2::Message::ArtifactManifest(manifest) => {
                    receiver.store_manifest(manifest).unwrap();
                }
                v2::Message::TransferOpen(open) => {
                    let disposition = receiver.disposition(open).unwrap();
                    connection
                        .channel
                        .send_v2(&v2::Envelope::new(v2::Message::TransferDisposition(
                            disposition,
                        )))
                        .await
                        .unwrap();
                }
                v2::Message::TransferPartitionComplete(complete) => {
                    let acknowledgement = receiver.commit_partition(&complete).unwrap();
                    connection
                        .channel
                        .send_v2(&v2::Envelope::new(
                            v2::Message::TransferPartitionAcknowledgement(acknowledgement),
                        ))
                        .await
                        .unwrap();
                }
                v2::Message::TransferFinalize(finalize) => {
                    let acknowledgement = receiver.finalize(&finalize).unwrap();
                    connection
                        .channel
                        .send_v2(&v2::Envelope::new(
                            v2::Message::TransferFinalAcknowledgement(acknowledgement),
                        ))
                        .await
                        .unwrap();
                }
                v2::Message::CompletionConfirmed(payload) => {
                    receiver.acknowledge_completion(payload.job_id).unwrap();
                    let receipt = receiver.receipt(payload.job_id).unwrap();
                    assert_eq!(receipt.status, "success");
                    assert!(receipt.byte_count > 0);
                    break;
                }
                other => panic!("unexpected Android transfer message: {other:?}"),
            },
        }
    }
}

async fn accept_ui_stream(listener: &TcpListener) -> Result<TcpStream, ClientError> {
    loop {
        let (stream, _) = tokio::time::timeout(Duration::from_secs(60), listener.accept())
            .await
            .map_err(|_| ClientError::TimedOut)?
            .map_err(|error| ClientError::Connection(error.to_string()))?;
        let mut prefix = [0_u8; 8];
        let is_http_probe = matches!(
            tokio::time::timeout(Duration::from_secs(5), stream.peek(&mut prefix)).await,
            Ok(Ok(count)) if count >= 4
                && matches!(&prefix[..4], b"GET " | b"HEAD" | b"POST" | b"PUT ")
        );
        if is_http_probe {
            eprintln!("ANDROID_UI_E2E_NON_PROTOCOL_PROBE_IGNORED");
            continue;
        }
        return Ok(stream);
    }
}

async fn accept_ui_connection(
    listener: &TcpListener,
    server_id: &SwiftUuid,
    trust_store: &TrustStore<MemoryCredentials>,
    pairing_codes: Option<(&str, &str)>,
) -> Result<AuthenticatedConnection, ClientError> {
    authenticate(
        PacketConnection::new(accept_ui_stream(listener).await?),
        *server_id,
        "Rust Android UI E2E CLI",
        pairing_codes,
        trust_store,
        Duration::from_secs(30),
    )
    .await
}

/// After the CLI closes a non-terminal connection (for example the status probe), the Android
/// session reconnects with bounded backoff until it gives up or the user disconnects. Absorb
/// those trusted session reconnects — authenticate, negotiate, then close without work — until
/// the next fresh shared-selector pairing attempt arrives, and reject that attempt exactly as an
/// old CLI would so Android exercises its selector-2 fallback.
async fn drain_session_reconnects_then_reject_shared_pairing(
    listener: &TcpListener,
    server_id: &SwiftUuid,
    trust_store: &TrustStore<MemoryCredentials>,
) {
    loop {
        let mut connection = PacketConnection::new(accept_ui_stream(listener).await.unwrap());
        let packet = match tokio::time::timeout(Duration::from_secs(30), connection.receive()).await
        {
            Ok(Ok(packet)) => Some(packet),
            Ok(Err(_)) | Err(_) => None, // aborted before sending a pairing request
        };
        let Some(SyncPacket::PairingRequest(Unlabeled { value: request })) = packet else {
            continue;
        };
        if request.code_verifier.is_empty() {
            // A leftover session reconnect, possibly aborted mid-handshake when the UI test
            // disconnects or forgets the session. Absorb it and keep waiting for the pairing.
            match authenticate(
                connection,
                *server_id,
                "Rust Android UI E2E CLI",
                None,
                trust_store,
                Duration::from_secs(30),
            )
            .await
            {
                Ok(mut reconnect) => {
                    assert!(!reconnect.was_new_pairing);
                    // Negotiate and close without work; an aborted negotiation is also fine.
                    if reconnect
                        .channel
                        .send(&DirectMessage::Hello(Unlabeled::from(
                            PeerCapabilities::portable_cli_all_versions(*server_id),
                        )))
                        .await
                        .is_ok()
                    {
                        let _ = reconnect.channel.receive().await;
                    }
                }
                Err(ClientError::Connection(_) | ClientError::TimedOut) => {}
                Err(error) => panic!("unexpected session reconnect failure: {error:?}"),
            }
            continue;
        }
        assert_eq!(
            request.protocol_version, 3,
            "expected the fresh shared-selector pairing attempt"
        );
        connection
            .send(&SyncPacket::PairingRejected(Unlabeled::from(
                PairingRejected {
                    reason: "legacy CLI does not support pairing selector 3".into(),
                },
            )))
            .await
            .unwrap();
        eprintln!("ANDROID_UI_E2E_LEGACY_REJECTION_SENT");
        return;
    }
}

async fn negotiate_android_connection(
    connection: &mut AuthenticatedConnection,
    server_id: &SwiftUuid,
) -> v2::SourceHello {
    connection
        .channel
        .send(&DirectMessage::Hello(Unlabeled::from(
            PeerCapabilities::portable_cli_all_versions(*server_id),
        )))
        .await
        .unwrap();
    let SecurePayload::Message(message) = connection.channel.receive().await.unwrap() else {
        panic!("expected Android negotiation hello");
    };
    let DirectMessage::Hello(Unlabeled { value: hello }) = *message else {
        panic!("expected Android negotiation hello");
    };
    assert_eq!(hello.platform, PeerPlatform::Android);
    assert_eq!(hello.protocol_versions, vec![2]);
    assert_eq!(hello.installation_id.0, connection.device.installation_id.0);

    let envelope = connection.channel.receive_v2().await.unwrap();
    let v2::Message::SourceHello(source) = envelope.message else {
        panic!("expected Android source capabilities");
    };
    assert_eq!(source.source.platform, v2::SourcePlatform::Android);
    assert_eq!(
        source.source.installation_id,
        connection.device.installation_id.0
    );
    assert!(
        source
            .products
            .iter()
            .any(|product| product.product_id == v2::ProductId::AndroidProviderNativeSnapshotV1)
    );
    source
}

/// Physical/emulator app gate. The Android instrumentation test drives Settings -> Direct CLI,
/// while this listener verifies wrong-code rejection, pairing, reconnect, disconnect, status,
/// forget, and rejection-only selector-2 fallback without requesting or retaining health payloads.
#[tokio::test]
#[ignore = "requires the Android Direct CLI UI instrumentation test"]
#[allow(clippy::too_many_lines)]
async fn accepts_android_ui_pair_reconnect_disconnect_status_and_repair() {
    let bind_address =
        std::env::var("HEALTHMD_ANDROID_UI_E2E_BIND").unwrap_or_else(|_| "127.0.0.1".into());
    let port = std::env::var("HEALTHMD_ANDROID_UI_E2E_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(18_648);
    let pairing_code = std::env::var("HEALTHMD_ANDROID_UI_E2E_PAIRING_CODE")
        .unwrap_or_else(|_| "12345678901234567890".into());
    assert_eq!(pairing_code.len(), 20);
    assert!(pairing_code.bytes().all(|byte| byte.is_ascii_digit()));

    let listener = TcpListener::bind((bind_address.as_str(), port))
        .await
        .unwrap();
    eprintln!("ANDROID_UI_E2E_LISTENER_READY:{port}");

    let server_id = SwiftUuid(Uuid::parse_str("11234567-89ab-4cde-8fab-0123456789ab").unwrap());
    let store = TrustStore::new(MemoryCredentials::default());

    let wrong_leading_digit = if pairing_code.as_bytes()[0] == b'0' {
        '1'
    } else {
        '0'
    };
    let wrong_code = format!("{wrong_leading_digit}{}", &pairing_code[1..]);
    // Current Android retries selector 2 after selector 3 so one user action remains compatible
    // with older CLIs. A wrong high-entropy code must fail both domain-separated attempts.
    for _ in 0..2 {
        let rejected = accept_ui_connection(
            &listener,
            &server_id,
            &store,
            Some(("123456", &pairing_code)),
        )
        .await;
        match rejected {
            Err(ClientError::Authentication(_)) => {
                assert_ne!(wrong_code, pairing_code);
            }
            Ok(_) => panic!("wrong pairing code was unexpectedly accepted"),
            Err(error) => panic!("expected wrong-code authentication rejection, got {error:?}"),
        }
    }
    eprintln!("ANDROID_UI_E2E_WRONG_CODE_REJECTED");

    let mut paired = accept_ui_connection(
        &listener,
        &server_id,
        &store,
        Some(("123456", &pairing_code)),
    )
    .await
    .unwrap();
    assert!(paired.was_new_pairing);
    assert_eq!(paired.pairing_protocol_version, 3);
    let first_device_id = paired.device.installation_id;
    negotiate_android_connection(&mut paired, &server_id).await;
    drop(paired);
    eprintln!("ANDROID_UI_E2E_PAIRED");

    let mut disconnect = accept_ui_connection(&listener, &server_id, &store, None)
        .await
        .unwrap();
    assert!(!disconnect.was_new_pairing);
    assert_eq!(disconnect.pairing_protocol_version, 2);
    assert_eq!(disconnect.device.installation_id, first_device_id);
    negotiate_android_connection(&mut disconnect, &server_id).await;
    eprintln!("ANDROID_UI_E2E_DISCONNECT_READY");
    let closed = tokio::time::timeout(Duration::from_secs(60), disconnect.channel.receive_v2())
        .await
        .expect("Android did not disconnect within the bounded UI test window");
    assert!(closed.is_err());
    eprintln!("ANDROID_UI_E2E_DISCONNECTED");

    let mut status = accept_ui_connection(&listener, &server_id, &store, None)
        .await
        .unwrap();
    assert!(!status.was_new_pairing);
    assert_eq!(status.pairing_protocol_version, 2);
    assert_eq!(status.device.installation_id, first_device_id);
    negotiate_android_connection(&mut status, &server_id).await;
    status
        .channel
        .send_v2(&v2::Envelope::new(v2::Message::StatusRequest(
            v2::StatusRequest {
                requested_at: chrono::Utc::now(),
            },
        )))
        .await
        .unwrap();
    let response = status.channel.receive_v2().await.unwrap();
    let v2::Message::StatusResponse(source_status) = response.message else {
        panic!("expected Android status response");
    };
    assert_eq!(source_status.source.installation_id, first_device_id.0);
    assert!(source_status.app_active);
    drop(status);
    eprintln!("ANDROID_UI_E2E_STATUS_COMPLETE");

    // Emulate an old CLI that rejects the shared selector. Android may retry selector 2 only
    // after this explicit pairing rejection; the second connection must complete legacy pairing.
    // Leftover session reconnects from the status phase are absorbed first.
    drain_session_reconnects_then_reject_shared_pairing(&listener, &server_id, &store).await;
    let mut repaired = accept_ui_connection(
        &listener,
        &server_id,
        &store,
        Some(("123456", &pairing_code)),
    )
    .await
    .unwrap();
    assert!(repaired.was_new_pairing);
    assert_eq!(repaired.pairing_protocol_version, 2);
    assert_eq!(repaired.device.installation_id, first_device_id);
    negotiate_android_connection(&mut repaired, &server_id).await;
    eprintln!("ANDROID_UI_E2E_LEGACY_FALLBACK_COMPLETE");
    eprintln!("ANDROID_UI_E2E_COMPLETE");
}

/// Private loopback fixture for the actual Android app coordinator and generated-file receiver.
#[tokio::test]
#[ignore = "requires the isolated generated-file Kotlin app coordinator fixture"]
async fn accepts_actual_android_generated_append_and_final_ack() {
    tokio::time::timeout(Duration::from_secs(120), generated_append_exchange())
        .await
        .expect("bounded generated-file live oracle");
}

async fn generated_append_peer(
    listener: &TcpListener,
    store: &TrustStore<MemoryCredentials>,
    pairing: Option<(&str, &str)>,
) -> AuthenticatedConnection {
    let (stream, remote) = listener.accept().await.unwrap();
    assert!(remote.ip().is_loopback());
    let server_id = SwiftUuid(Uuid::from_u128(0xf0000000_0000_4000_8000_000000000002));
    let mut connection = authenticate(
        PacketConnection::new(stream),
        server_id,
        "Synthetic Rust listener",
        pairing,
        store,
        Duration::from_secs(10),
    )
    .await
    .unwrap();
    assert_eq!(
        connection.pairing_protocol_version,
        if pairing.is_some() { 3 } else { 2 }
    );
    assert_eq!(connection.was_new_pairing, pairing.is_some());
    let source = negotiate_android_connection(&mut connection, &server_id).await;
    assert!(source.products.iter().any(|p| {
        p.product_id == v2::ProductId::GeneratedFilesV1
            && p.settings_policies
                .contains(&v2::SettingsPolicy::SavedDeviceSettings)
    }));
    connection
}

async fn generated_append_exchange() {
    generated_append_exchange_mode(false).await;
}

/// Actual receiver replay after durable materialization but before final-ACK enqueue.
#[tokio::test]
#[ignore = "requires the isolated generated-file lost-final-ACK Kotlin coordinator fixture"]
async fn accepts_actual_android_generated_append_after_lost_final_ack() {
    tokio::time::timeout(
        Duration::from_secs(120),
        generated_append_exchange_mode(true),
    )
    .await
    .expect("bounded lost-final-ACK generated-file live oracle");
}

#[allow(clippy::too_many_lines)]
async fn generated_append_exchange_mode(drop_final_ack: bool) {
    use base64::Engine as _;
    use healthmd_client::{file_receiver::GeneratedDestination, job::JobState};
    use healthmd_protocol::transfer::sha256_hex;
    use std::{fs, path::PathBuf};

    let root = PathBuf::from(std::env::var_os("HEALTHMD_LIVE_GENERATED_ROOT").unwrap());
    assert!(root.is_absolute() && fs::canonicalize(&root).unwrap() == root);
    assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
    let vault = root.join("vault");
    fs::create_dir(&vault).unwrap();
    fs::create_dir(vault.join("health")).unwrap();
    fs::write(
        vault.join("health/2026-03-15.md"),
        b"existing synthetic note",
    )
    .unwrap();
    fs::write(vault.join("untouched.txt"), b"synthetic sibling sentinel").unwrap();
    let binding = GeneratedDestination::open(&vault)
        .unwrap()
        .binding_sha256()
        .unwrap();
    let code = "12345678901234567890";
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    fs::write(
        root.join("port"),
        listener.local_addr().unwrap().port().to_string(),
    )
    .unwrap();
    let store = TrustStore::new(MemoryCredentials::default());
    let paired = generated_append_peer(&listener, &store, Some(("123456", code))).await;
    let installation_id = paired.device.installation_id.0;
    assert_eq!(
        installation_id,
        Uuid::from_u128(0xf0000000_0000_4000_8000_000000000001)
    );
    drop(paired);
    let mut connected = generated_append_peer(&listener, &store, None).await;
    assert_eq!(connected.device.installation_id.0, installation_id);

    let now = chrono::Utc::now().with_nanosecond(0).unwrap();
    let request = v2::ExportRequest {
        job_id: Uuid::from_u128(0xf0000000_0000_4000_8000_000000000003),
        created_at: now,
        expires_at: now + chrono::Duration::days(7),
        source_installation_id: installation_id,
        date_selection: v2::DateSelection::Exact {
            start_date: "2026-03-15".into(),
            end_date: "2026-03-15".into(),
        },
        product: v2::ExportProduct::GeneratedFilesV1 {
            settings_policy: v2::SettingsPolicy::SavedDeviceSettings,
            profile_reference: None,
        },
        destination: Some(v2::DestinationBinding {
            binding_sha256: binding,
            display_name: "Synthetic private vault".into(),
        }),
    };
    let layout = StorageLayout {
        root: root.join("state"),
    };
    let jobs = V2JobStore::new(layout.clone()).unwrap();
    jobs.save(&V2JobRecord::new(
        request.clone(),
        Some(vault.to_str().unwrap().into()),
    ))
    .unwrap();
    let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
    let fixture = fs::read(std::env::var_os("HEALTHMD_LIVE_GENERATED_FIXTURE").unwrap()).unwrap();
    assert_eq!(
        sha256_hex(&fixture),
        "e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f"
    );
    let corpus: serde_json::Value = serde_json::from_slice(&fixture).unwrap();
    let sample = corpus["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "steps-only")
        .unwrap();
    let plan: serde_json::Value =
        serde_json::from_str(sample["artifact_plan_utf8"].as_str().unwrap()).unwrap();
    let items = plan["items"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    connected
        .channel
        .send_v2(&v2::Envelope::new(v2::Message::ExportRequest(
            request.clone(),
        )))
        .await
        .unwrap();
    let mut accepted = None;
    let mut request_fingerprint = None;
    let mut manifests = Vec::new();
    let mut operations = Vec::<&str>::new();
    let mut attempt = 0_usize;
    let mut stored_session = None;
    let mut first_manifests = Vec::new();
    let mut first_opens = Vec::new();
    let mut replay_opens = Vec::new();
    let mut disposition_evidence = Vec::new();
    let mut binary_frames = [0_usize; 2];
    let mut partition_completes = [0_usize; 2];
    let mut finalized_ack = None;
    let mut first_receipt_bytes = None;
    let mut cut_state = None;
    loop {
        match connected.channel.receive_v2_payload().await.unwrap() {
            V2SecurePayload::BinaryTransferFrame(frame) => {
                assert_eq!(attempt, 0, "replay must not retransmit binary payload");
                binary_frames[attempt] += 1;
                let ack = receiver.receive_binary_frame(&frame).unwrap();
                connected
                    .channel
                    .send_v2(&v2::Envelope::new(
                        v2::Message::TransferChunkAcknowledgement(ack),
                    ))
                    .await
                    .unwrap();
            }
            V2SecurePayload::Message(envelope) => {
                match envelope.message {
                    v2::Message::ExportAccepted(value) => {
                        if attempt == 0 {
                            assert!(accepted.is_none());
                        } else {
                            assert_eq!(Some(&value), accepted.as_ref());
                        }
                        assert_eq!(value.job_id, request.job_id);
                        assert_eq!(value.resolved_range.time_zone_id, "UTC");
                        assert_eq!(value.product_id, v2::ProductId::GeneratedFilesV1);
                        accepted = Some(value);
                        operations.push("accepted");
                    }
                    v2::Message::ExportProgress(progress) => {
                        assert_eq!(progress.job_id, request.job_id);
                    }
                    v2::Message::TransferSession(session) => {
                        if attempt == 0 {
                            assert!(stored_session.is_none());
                            stored_session = Some(session.clone());
                        } else {
                            assert_eq!(Some(&session), stored_session.as_ref());
                            assert_eq!(
                                jobs.load(request.job_id).unwrap().state,
                                JobState::AwaitingPeerAcknowledgement
                            );
                        }
                        request_fingerprint = Some(session.request_fingerprint.clone());
                        receiver
                            .prepare(request.clone(), accepted.clone().unwrap(), session)
                            .unwrap();
                        operations.push("session");
                    }
                    v2::Message::ArtifactManifest(manifest) => {
                        let exact = &items[manifests.len()];
                        assert_eq!(manifest.job_id, request.job_id);
                        assert_eq!(
                            manifest.relative_path.as_deref(),
                            exact["relative_path"].as_str()
                        );
                        assert_eq!(manifest.write_mode, Some(v2::FileWriteMode::Append));
                        assert_eq!(manifest.sha256, exact["sha256"].as_str().unwrap());
                        assert_eq!(
                            manifest.byte_count,
                            exact["byte_count"]
                                .as_u64()
                                .unwrap_or_else(|| exact["byte_count"]
                                    .as_str()
                                    .unwrap()
                                    .parse()
                                    .unwrap())
                        );
                        let expected_media = if manifest
                            .relative_path
                            .as_deref()
                            .unwrap()
                            .ends_with("-bases.md")
                        {
                            "application/yaml; charset=utf-8"
                        } else {
                            exact["media_type"].as_str().unwrap()
                        };
                        assert_eq!(manifest.media_type, expected_media);
                        assert!(manifest.scoped_note_policy.is_none());
                        if attempt == 1 {
                            assert_eq!(manifest, first_manifests[manifests.len()]);
                        }
                        manifests.push(manifest.clone());
                        receiver.store_manifest(manifest).unwrap();
                    }
                    v2::Message::TransferOpen(open) => {
                        if attempt == 0 {
                            first_opens.push(open.clone());
                        } else {
                            assert_eq!(open, first_opens[replay_opens.len()]);
                            replay_opens.push(open.clone());
                        }
                        let state = receiver.disposition(open).unwrap();
                        assert_eq!(
                            state.disposition,
                            if attempt == 0 {
                                v2::TransferDispositionKind::Needed
                            } else {
                                v2::TransferDispositionKind::AlreadyCommitted
                            }
                        );
                        disposition_evidence.push(serde_json::json!({
                            "attempt": attempt, "disposition": state,
                        }));
                        connected
                            .channel
                            .send_v2(&v2::Envelope::new(v2::Message::TransferDisposition(state)))
                            .await
                            .unwrap();
                    }
                    v2::Message::TransferPartitionComplete(complete) => {
                        assert_eq!(attempt, 0, "replay must not resend partition completion");
                        partition_completes[attempt] += 1;
                        let ack = receiver.commit_partition(&complete).unwrap();
                        connected
                            .channel
                            .send_v2(&v2::Envelope::new(
                                v2::Message::TransferPartitionAcknowledgement(ack),
                            ))
                            .await
                            .unwrap();
                    }
                    v2::Message::TransferFinalize(finalize) => {
                        assert_eq!(finalize.total_bytes, 378);
                        let ack = receiver.finalize(&finalize).unwrap();
                        assert!(ack.accepted);
                        assert_eq!(
                            jobs.load(request.job_id).unwrap().state,
                            JobState::AwaitingPeerAcknowledgement
                        );
                        assert_eq!(manifests.len(), 4);
                        for (index, row) in items.iter().enumerate() {
                            let body = base64::engine::general_purpose::STANDARD
                                .decode(row["content_base64"].as_str().unwrap())
                                .unwrap();
                            let expected = if index == 0 {
                                [b"existing synthetic note\n".as_slice(), &body].concat()
                            } else {
                                body
                            };
                            let name = row["relative_path"].as_str().unwrap();
                            assert_eq!(fs::read(vault.join(name)).unwrap(), expected, "{name}");
                        }
                        assert_eq!(
                            fs::read(vault.join("untouched.txt")).unwrap(),
                            b"synthetic sibling sentinel"
                        );
                        let receipt = receiver.receipt(request.job_id).unwrap();
                        let receipt_bytes = fs::read(&receipt.path).unwrap();
                        if drop_final_ack && attempt == 0 {
                            assert_eq!(binary_frames, [4, 0]);
                            assert_eq!(partition_completes, [4, 0]);
                            assert_eq!(first_opens.len(), 4);
                            assert_eq!(finalize.total_partitions, 4);
                            first_manifests = std::mem::take(&mut manifests);
                            first_receipt_bytes = Some(receipt_bytes);
                            finalized_ack = Some(ack);
                            cut_state = Some(jobs.load(request.job_id).unwrap().state);
                            operations.push("ack_dropped");
                            fs::write(root.join("native-ack-drop-receipt.json"),
                            serde_json::to_vec(&serde_json::json!({
                                "state": cut_state, "accepted": accepted,
                                "session": stored_session, "manifests": first_manifests,
                                "partition_opens": first_opens,
                                "dispositions": disposition_evidence,
                                "binary_frames": binary_frames,
                                "partition_completes": partition_completes,
                                "final_ack_not_enqueued": finalized_ack,
                                "receipt_sha256": sha256_hex(first_receipt_bytes.as_ref().unwrap()),
                            })).unwrap()).unwrap();
                            fs::write(
                                root.join("receiver-ack-dropped"),
                                b"durable files; final ack not sent\n",
                            )
                            .unwrap();
                            // No ACK has been enqueued. Dropping the owned secure channel
                            // forces the actual Android coordinator to retain and reconnect.
                            drop(connected);
                            drop(receiver);
                            while !root.join("android-replay-ready").is_file() {
                                tokio::time::sleep(Duration::from_millis(25)).await;
                            }
                            assert!(!root.join("receiver-ready-for-final-ack").exists());
                            assert_eq!(
                                jobs.load(request.job_id).unwrap().state,
                                JobState::AwaitingPeerAcknowledgement
                            );
                            connected = generated_append_peer(&listener, &store, None).await;
                            assert_eq!(connected.device.installation_id.0, installation_id);
                            receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
                            attempt = 1;
                            connected
                                .channel
                                .send_v2(&v2::Envelope::new(v2::Message::ExportRequest(
                                    request.clone(),
                                )))
                                .await
                                .unwrap();
                            continue;
                        }
                        if drop_final_ack {
                            assert_eq!(Some(&ack), finalized_ack.as_ref());
                            assert_eq!(Some(&receipt_bytes), first_receipt_bytes.as_ref());
                            assert_eq!(replay_opens, first_opens);
                            assert_eq!(manifests, first_manifests);
                            assert_eq!(binary_frames, [4, 0]);
                            assert_eq!(partition_completes, [4, 0]);
                        }
                        fs::write(
                            root.join("receiver-ready-for-final-ack"),
                            b"four exact durable files\n",
                        )
                        .unwrap();
                        connected
                            .channel
                            .send_v2(&v2::Envelope::new(
                                v2::Message::TransferFinalAcknowledgement(ack),
                            ))
                            .await
                            .unwrap();
                        operations.push("final_ack");
                    }
                    v2::Message::CompletionConfirmed(payload) => {
                        assert_eq!(attempt, usize::from(drop_final_ack));
                        assert_eq!(payload.job_id, request.job_id);
                        receiver.acknowledge_completion(payload.job_id).unwrap();
                        assert_eq!(receiver.receipt(payload.job_id).unwrap().status, "success");
                        assert_eq!(
                            jobs.load(payload.job_id).unwrap().state,
                            JobState::Completed
                        );
                        operations.push("completion_confirmed");
                        break;
                    }
                    other => panic!("unexpected generated-file message: {other:?}"),
                }
            }
        }
    }
    let expected_operations: &[&str] = if drop_final_ack {
        &[
            "accepted",
            "session",
            "ack_dropped",
            "accepted",
            "session",
            "final_ack",
            "completion_confirmed",
        ]
    } else {
        &["accepted", "session", "final_ack", "completion_confirmed"]
    };
    assert_eq!(operations, expected_operations);
    let wire_receipt = if drop_final_ack {
        serde_json::json!({
            "operations": operations, "manifests": manifests, "committed_bytes": 378,
            "request_fingerprint": request_fingerprint.unwrap(),
            "accepted": accepted, "session": stored_session,
            "first_manifests": first_manifests, "first_partition_opens": first_opens,
            "replay_partition_opens": replay_opens, "dispositions": disposition_evidence,
            "binary_frames": binary_frames, "partition_completes": partition_completes,
            "cut_state": cut_state, "final_state": jobs.load(request.job_id).unwrap().state,
            "first_final_ack": finalized_ack,
            "receipt_sha256": sha256_hex(first_receipt_bytes.as_ref().unwrap()),
        })
    } else {
        serde_json::json!({
            "operations": operations, "manifests": manifests, "committed_bytes":378,
            "request_fingerprint": request_fingerprint.unwrap(),
        })
    };
    fs::write(
        root.join("wire-receipt.json"),
        serde_json::to_vec(&wire_receipt).unwrap(),
    )
    .unwrap();
}

#[cfg(feature = "private-android-typescript")]
#[path = "fixtures/private_android_runner.rs"]
mod private_android_runner;
