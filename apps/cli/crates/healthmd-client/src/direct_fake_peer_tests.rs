use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};

use async_trait::async_trait;
use base64::Engine as _;
use chrono::Timelike as _;
use healthmd_protocol::{
    crypto,
    models::SettingsPolicy,
    v2,
    wire::{
        DirectMessage, DirectQueryCapabilities, DirectQueryDetailLevel, DirectQueryRequest,
        DirectQueryResponse, PairingRequest, PeerCapabilities, PeerPlatform, RawProfile,
        SyncPacket, Unlabeled,
    },
};
use secrecy::{ExposeSecret as _, SecretString};
use serde_json::json;
use tempfile::TempDir;
use tokio::{net::TcpStream, sync::oneshot};

use super::*;
use crate::{
    credentials::CredentialStore,
    packet::PacketConnection,
    secure_channel::{SecureChannel, SecurePayload},
    v2_receiver::{
        kotlin_direct_raw_fixture, partial_raw_resume_fixture, raw_snapshot_fixture,
        raw_snapshot_fixture_with_format, selected_raw_resume_fixture,
        write_large_raw_resume_fixture,
    },
};

#[path = "direct_fake_peer_wake_tests.rs"]
mod private_wake;

#[path = "direct_legacy_raw_recovery_tests.rs"]
mod private_legacy_raw;

#[cfg(any(unix, all(windows, target_arch = "x86_64")))]
#[path = "direct_v1_transfer_negotiation_tests.rs"]
mod private_v1_transfer;

#[cfg(any(unix, all(windows, target_arch = "x86_64")))]
#[path = "direct_v1_job_admission_tests.rs"]
mod private_v1_job_admission;

#[cfg(any(unix, all(windows, target_arch = "x86_64")))]
#[path = "direct_durable_export_open_tests.rs"]
mod private_durable_export_open;

#[cfg(any(unix, all(windows, target_arch = "x86_64")))]
#[path = "direct_v2_export_binding_tests.rs"]
mod private_v2_export_binding;

#[cfg(unix)]
#[path = "direct_installed_preview_rollback.rs"]
mod installed_preview_rollback;

#[cfg(unix)]
#[path = "direct_installed_android_raw_tests.rs"]
mod installed_android_raw;

#[cfg(unix)]
#[path = "direct_installed_android_generated_tests.rs"]
mod installed_android_generated;

#[derive(Clone, Default)]
struct MemoryCredentials(Arc<Mutex<MemoryCredentialState>>);

#[derive(Default)]
struct MemoryCredentialState {
    values: HashMap<String, String>,
    reads: usize,
    writes: usize,
    deletes: usize,
}

#[async_trait]
impl CredentialStore for MemoryCredentials {
    async fn get(&self, account: &str) -> Result<Option<SecretString>, ClientError> {
        let mut state = self.0.lock().expect("memory credential lock");
        state.reads += 1;
        Ok(state.values.get(account).cloned().map(SecretString::from))
    }

    async fn set(&self, account: &str, value: SecretString) -> Result<(), ClientError> {
        let mut state = self.0.lock().expect("memory credential lock");
        state.writes += 1;
        state
            .values
            .insert(account.into(), value.expose_secret().to_owned());
        Ok(())
    }

    async fn delete(&self, account: &str) -> Result<(), ClientError> {
        let mut state = self.0.lock().expect("memory credential lock");
        state.deletes += 1;
        state.values.remove(account);
        Ok(())
    }
}

#[derive(Clone)]
struct FakeMobileTrust {
    installation_id: SwiftUuid,
    display_name: String,
    reconnect_secret: Vec<u8>,
}

fn test_client(temporary: &TempDir) -> DirectClient<MemoryCredentials> {
    test_client_with_credentials(temporary, MemoryCredentials::default())
}

fn test_client_with_credentials(
    temporary: &TempDir,
    credentials: MemoryCredentials,
) -> DirectClient<MemoryCredentials> {
    memory_client(
        StorageLayout {
            root: temporary.path().join("state"),
        },
        credentials,
    )
}

fn memory_client(
    layout: StorageLayout,
    credentials: MemoryCredentials,
) -> DirectClient<MemoryCredentials> {
    let identity = IdentityStore::new(layout.clone())
        .load_or_create(Utc::now())
        .unwrap();
    DirectClient {
        identity,
        layout,
        display_name: "Hermetic test CLI".into(),
        trust_store: TrustStore::new(credentials),
        android_runner: None,
        #[cfg(unix)]
        native_scoped_note_runner: None,
        legacy_recovery_runner: None,
        #[cfg(unix)]
        v1_export_preview: None,
        #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
        v3_query_preview: None,
        #[cfg(all(windows, target_arch = "x86_64"))]
        windows_kotlin_raw_comparison: None,
        #[cfg(all(windows, target_arch = "x86_64"))]
        windows_kotlin_raw_before_publication: None,
        loopback_reads: false,
    }
}

async fn connect_fake_mobile(
    port: u16,
    protocol_version: i32,
    display_name: &str,
    pairing_code: Option<&str>,
    saved: Option<&FakeMobileTrust>,
) -> (SecureChannel, FakeMobileTrust) {
    let mut last_error = None;
    let mut stream = None;
    for _ in 0..500 {
        match TcpStream::connect(("127.0.0.1", port)).await {
            Ok(connected) => {
                stream = Some(connected);
                break;
            }
            Err(error) => last_error = Some(error),
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let stream = stream.unwrap_or_else(|| panic!("fake peer could not connect: {last_error:?}"));
    authenticate_fake_mobile(stream, protocol_version, display_name, pairing_code, saved).await
}

async fn authenticate_fake_mobile(
    stream: TcpStream,
    protocol_version: i32,
    display_name: &str,
    pairing_code: Option<&str>,
    saved: Option<&FakeMobileTrust>,
) -> (SecureChannel, FakeMobileTrust) {
    try_authenticate_fake_mobile(stream, protocol_version, display_name, pairing_code, saved)
        .await
        .expect("expected pairing response")
}

async fn try_authenticate_fake_mobile(
    stream: TcpStream,
    protocol_version: i32,
    display_name: &str,
    pairing_code: Option<&str>,
    saved: Option<&FakeMobileTrust>,
) -> Result<(SecureChannel, FakeMobileTrust), ClientError> {
    let installation_id =
        saved.map_or_else(|| SwiftUuid(Uuid::new_v4()), |value| value.installation_id);
    let (private_key, public_key) = crypto::ephemeral_key_pair().unwrap();
    let nonce = crypto::random_bytes::<32>().unwrap();
    let code_verifier = pairing_code.map_or_else(Vec::new, |code| match protocol_version {
        1 => crypto::pairing_verifier(code, installation_id.0, &public_key, &nonce).to_vec(),
        2 => {
            crypto::android_pairing_verifier(code, installation_id.0, &public_key, &nonce).to_vec()
        }
        3 => crypto::shared_pairing_verifier(code, installation_id.0, &public_key, &nonce).to_vec(),
        _ => panic!("unsupported fake pairing selector"),
    });
    let trusted_verifier = saved.map(|value| {
        crypto::trusted_client_verifier(
            &value.reconnect_secret,
            installation_id.0,
            &public_key,
            &nonce,
        )
        .to_vec()
    });
    let mut packet = PacketConnection::new(stream);
    packet
        .send(&SyncPacket::PairingRequest(Unlabeled::from(
            PairingRequest {
                protocol_version,
                device_name: display_name.into(),
                client_public_key: public_key.to_vec(),
                client_nonce: nonce.to_vec(),
                code_verifier,
                client_installation_id: Some(installation_id),
                trusted_verifier,
            },
        )))
        .await?;
    let response = match packet.receive().await? {
        SyncPacket::PairingResponse(Unlabeled { value }) => value,
        SyncPacket::PairingRejected(Unlabeled { value }) => {
            return Err(ClientError::Authentication(value.reason));
        }
        _ => panic!("expected pairing response"),
    };
    assert_eq!(response.protocol_version, protocol_version);
    let server_id = response.mac_installation_id.unwrap();
    let sealed_reconnect_secret = response.sealed_reconnect_secret.as_ref().unwrap();
    let expected_verifier = if let Some(saved) = saved {
        crypto::trusted_server_verifier(
            &saved.reconnect_secret,
            installation_id.0,
            &public_key,
            &nonce,
            server_id.0,
            &response.server_public_key,
            &response.server_nonce,
        )
    } else {
        let verify = match protocol_version {
            1 => crypto::pairing_server_verifier,
            2 => crypto::android_pairing_server_verifier,
            3 => crypto::shared_pairing_server_verifier,
            _ => unreachable!("unsupported fake pairing selector"),
        };
        verify(
            pairing_code.unwrap(),
            installation_id.0,
            &public_key,
            &nonce,
            server_id.0,
            &response.server_public_key,
            &response.server_nonce,
            sealed_reconnect_secret,
        )
    };
    assert!(crypto::constant_time_equal(
        response.authentication_verifier.as_deref().unwrap(),
        &expected_verifier,
    ));
    let shared = crypto::x25519_shared_secret(&private_key, &response.server_public_key).unwrap();
    let session_key = crypto::session_key(&shared, &nonce, &response.server_nonce);
    let reconnect_secret = crypto::open(sealed_reconnect_secret, &session_key).unwrap();
    if let Some(saved) = saved {
        assert!(crypto::constant_time_equal(
            &reconnect_secret,
            &saved.reconnect_secret
        ));
    }
    Ok((
        SecureChannel::new(packet, session_key, server_id.0, response.mac_name),
        FakeMobileTrust {
            installation_id,
            display_name: display_name.into(),
            reconnect_secret,
        },
    ))
}

async fn receive_cli_hello(channel: &mut SecureChannel) -> PeerCapabilities {
    let SecurePayload::Message(message) = channel.receive().await.unwrap() else {
        panic!("expected CLI hello");
    };
    let DirectMessage::Hello(Unlabeled { value }) = *message else {
        panic!("expected CLI hello");
    };
    value
}

fn mobile_capabilities(
    trust: &FakeMobileTrust,
    platform: PeerPlatform,
    versions: Vec<i32>,
    query: Option<DirectQueryCapabilities>,
) -> PeerCapabilities {
    PeerCapabilities {
        export_history_observation_versions: None,
        scoped_daily_note_versions: None,
        protocol_versions: versions,
        platform,
        installation_id: trust.installation_id,
        supported_raw_profiles: vec![RawProfile::CanonicalSourceRecordsV1],
        supports_durable_jobs: true,
        supports_canonical_extraction: true,
        transfer: healthmd_protocol::wire::TransferCapabilities::default(),
        query,
        wake: None,
    }
}

fn android_source_hello(trust: &FakeMobileTrust) -> v2::SourceHello {
    v2::SourceHello {
        source: v2::SourceIdentity {
            installation_id: trust.installation_id.0,
            platform: v2::SourcePlatform::Android,
            display_name: trust.display_name.clone(),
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
            maximum_control_bytes: 2 * 1_024 * 1_024,
            maximum_chunk_bytes: 512 * 1_024,
            preferred_partition_bytes: 48 * 1_024 * 1_024,
        },
    }
}

async fn pair_fake_ios(client: &DirectClient<MemoryCredentials>) -> FakeMobileTrust {
    pair_fake_ios_with_receipt(client, 3).await.1
}

async fn pair_fake_ios_with_receipt(
    client: &DirectClient<MemoryCredentials>,
    selector: i32,
) -> (PairingResult, FakeMobileTrust) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (port_sender, port_receiver) = oneshot::channel();
    let pair = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.pair(
            "123456",
            "12345678901234567890",
            port,
            Duration::from_secs(5),
            move |port| port_sender.send(port).unwrap(),
        ),
    );
    let peer = async {
        let port = port_receiver.await.unwrap();
        let (mut channel, trust) = connect_fake_mobile(
            port,
            selector,
            "Hermetic iPhone",
            Some(if selector == 1 {
                "123456"
            } else {
                "12345678901234567890"
            }),
            None,
        )
        .await;
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
                &trust,
                PeerPlatform::Ios,
                vec![1, 3],
                Some(DirectQueryCapabilities::current()),
            ))))
            .await
            .unwrap();
        let hello = receive_cli_hello(&mut channel).await;
        assert_eq!(
            hello.export_history_observation_versions,
            (selector == 1).then_some(vec![1])
        );

        trust
    };
    let (paired, trust) = tokio::join!(pair, peer);
    (paired.unwrap(), trust)
}

async fn respond_with_ios_status(port: u16, trust: &FakeMobileTrust, app_active: bool) {
    let (mut channel, reconnect) =
        connect_fake_mobile(port, 1, &trust.display_name, None, Some(trust)).await;
    channel
        .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
            &reconnect,
            PeerPlatform::Ios,
            vec![1, 3],
            Some(DirectQueryCapabilities::current()),
        ))))
        .await
        .unwrap();
    let hello = receive_cli_hello(&mut channel).await;
    assert_eq!(hello.export_history_observation_versions, Some(vec![1]));

    let SecurePayload::Message(message) = channel.receive().await.unwrap() else {
        panic!("expected status request");
    };
    assert!(matches!(*message, DirectMessage::StatusRequest(_)));
    channel
        .send(&DirectMessage::StatusResponse(Unlabeled::from(
            IphoneStatus {
                name: trust.display_name.clone(),
                app_active,
                protected_data_available: app_active,
                export_in_progress: false,
                can_trigger_raw_exports: app_active,
                can_trigger_file_exports: app_active,
                query_in_progress: Some(false),
                can_trigger_queries: Some(app_active),
                active_job_id: None,
                active_query_request_id: None,
                message: None,
            },
        )))
        .await
        .unwrap();
}

async fn pair_fake_android(client: &DirectClient<MemoryCredentials>) -> FakeMobileTrust {
    pair_fake_android_with_receipt(client, 2).await.1
}

async fn pair_fake_android_with_receipt(
    client: &DirectClient<MemoryCredentials>,
    selector: i32,
) -> (PairingResult, FakeMobileTrust) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (port_sender, port_receiver) = oneshot::channel();
    let pair = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.pair(
            "123456",
            "12345678901234567890",
            port,
            Duration::from_secs(5),
            move |port| port_sender.send(port).unwrap(),
        ),
    );
    let peer = async {
        let port = port_receiver.await.unwrap();
        let (mut channel, trust) = connect_fake_mobile(
            port,
            selector,
            "Hermetic Android",
            Some("12345678901234567890"),
            None,
        )
        .await;
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
                &trust,
                PeerPlatform::Android,
                vec![2],
                None,
            ))))
            .await
            .unwrap();
        let _ = receive_cli_hello(&mut channel).await;

        channel
            .send_v2(&v2::Envelope::new(v2::Message::SourceHello(
                android_source_hello(&trust),
            )))
            .await
            .unwrap();
        trust
    };
    let (paired, trust) = tokio::join!(pair, peer);
    (paired.unwrap(), trust)
}

#[derive(Clone)]
pub(crate) struct PairedAndroidPeer {
    credentials: MemoryCredentials,
    trust: FakeMobileTrust,
    owner_id: Uuid,
}

impl PairedAndroidPeer {
    pub(crate) async fn pair(layout: &StorageLayout) -> Self {
        let credentials = MemoryCredentials::default();
        let client = memory_client(layout.clone(), credentials.clone());
        let trust = pair_fake_android(&client).await;
        Self {
            credentials,
            trust,
            owner_id: client.identity.installation_id.0,
        }
    }

    pub(crate) fn binding(&self) -> (Uuid, Uuid) {
        (self.trust.installation_id.0, self.owner_id)
    }

    /// Drive a preview export or resume. An absent preview selects the incumbent resume path.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn export(
        &self,
        layout: &StorageLayout,
        listener: TcpListener,
        request: v2::ExportRequest,
        destination: Option<std::path::PathBuf>,
        recovery: Option<&PrivateAndroidRunner>,
        timeout: Duration,
        runner: Option<PrivateAndroidRunner>,
    ) -> Result<AndroidExportResult, ClientError> {
        let client = memory_client(layout.clone(), self.credentials.clone());
        let incumbent_resume = runner.is_none();
        let client = if let Some(runner) = runner {
            client.with_private_android_runner(runner)
        } else {
            client
        };
        let (source, owner) = self.binding();
        assert_eq!(client.identity.installation_id.0, owner);
        let port = listener.local_addr().unwrap().port();
        SYNTHETIC_RESUME_LISTENER
            .scope(std::cell::RefCell::new(Some(listener)), async {
                if let Some(recovery) = recovery {
                    client
                        .resume_android_with_private_recovery(
                            recovery,
                            request.job_id,
                            Some(source),
                            port,
                            timeout,
                        )
                        .await
                } else if incumbent_resume {
                    client
                        .resume_android(request.job_id, Some(source), port, timeout)
                        .await
                } else {
                    client
                        .export_android(request, destination, Some(source), port, timeout)
                        .await
                }
            })
            .await
    }

    pub(crate) async fn connect(&self, address: SocketAddr) -> SecureChannel {
        let stream = TcpStream::connect(address).await.unwrap();
        let (channel, _) =
            authenticate_fake_mobile(stream, 2, &self.trust.display_name, None, Some(&self.trust))
                .await;
        assert_eq!(channel.peer_installation_id, self.owner_id);
        channel
    }

    pub(crate) async fn assert_wrong_credential_refused(&self, address: SocketAddr) {
        let mut invalid_trust = self.trust.clone();
        invalid_trust.reconnect_secret[0] ^= 1;
        let stream = TcpStream::connect(address).await.unwrap();
        let Err(ClientError::Authentication(reason)) = try_authenticate_fake_mobile(
            stream,
            2,
            &invalid_trust.display_name,
            None,
            Some(&invalid_trust),
        )
        .await
        else {
            panic!("native listener accepted a wrong reconnect credential");
        };
        assert_eq!(reason, "direct authentication failed");
    }
}

async fn respond_with_android_status(port: u16, trust: &FakeMobileTrust, app_active: bool) {
    let (mut channel, reconnect) =
        connect_fake_mobile(port, 2, &trust.display_name, None, Some(trust)).await;
    channel
        .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
            &reconnect,
            PeerPlatform::Android,
            vec![2],
            None,
        ))))
        .await
        .unwrap();
    let _ = receive_cli_hello(&mut channel).await;

    let source_hello = android_source_hello(&reconnect);
    channel
        .send_v2(&v2::Envelope::new(v2::Message::SourceHello(
            source_hello.clone(),
        )))
        .await
        .unwrap();
    let envelope = channel.receive_v2().await.unwrap();
    assert!(matches!(envelope.message, v2::Message::StatusRequest(_)));
    channel
        .send_v2(&v2::Envelope::new(v2::Message::StatusResponse(
            v2::SourceStatus {
                source: source_hello.source,
                app_active,
                protected_data_available: app_active,
                export_in_progress: false,
                available_products: vec![v2::ProductId::AndroidProviderNativeSnapshotV1],
                active_job_id: None,
                message: None,
            },
        )))
        .await
        .unwrap();
}

#[tokio::test]
async fn fake_ios_peer_pairs_shared_v3_then_reconnects_with_v1_for_a_query() {
    assert_synthetic_v3_query(SyntheticV3Reply::Page).await;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SyntheticV3Reply {
    Page,
    RequestRefused,
    Rejection,
    WrongId,
    TypedInvalid,
    WireMalformed,
    HistoryRejected,
    HistoryAccepted,
    HistoryWrongPeer,
    HistoryWrongSource,
    HistoryWrongScope,
    HistoryOpaque,
    Oversized,
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an explicitly sealed private hello bundle and synthetic peers"]
async fn sealed_native_cli_hello_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_cli_hello_shadow(Some(runner), true).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_cli_hello_shadow(crossed.ok(), false).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected native Windows slot and synthetic peers"]
async fn windows_native_cli_hello_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, available) in [(manifest, true), ("0".repeat(64), false)] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_cli_hello_shadow(Some(runner), available).await;
    }
}

#[cfg(any(unix, all(windows, target_arch = "x86_64")))]
async fn assert_cli_hello_shadow(runner: Option<v3_query_shadow::Runner>, available: bool) {
    use v3_query_shadow::{ControlShadow, HELLO_SHADOW, Verdict};

    let verdicts = HELLO_SHADOW
        .scope(
            ControlShadow {
                runner: runner.map(Arc::new),
                verdicts: std::cell::RefCell::new(Vec::new()),
            },
            async {
                // Unknown Android, legacy Apple with an incumbent platform, then a
                // fresh Apple hello and its authenticated Apple reconnect.
                let android = TempDir::new().unwrap();
                let (paired, _) = pair_fake_android_with_receipt(&test_client(&android), 2).await;
                assert_eq!(paired.source, SourceKind::Android);
                let legacy = TempDir::new().unwrap();
                let (paired, _) = pair_fake_ios_with_receipt(&test_client(&legacy), 1).await;
                assert_eq!(paired.source, SourceKind::Ios);
                assert_synthetic_v3_query(SyntheticV3Reply::HistoryAccepted).await;
                HELLO_SHADOW.with(|shadow| shadow.verdicts.take())
            },
        )
        .await;
    let expected = if available {
        Verdict::Matched
    } else {
        Verdict::Unavailable
    };
    assert_eq!(verdicts, [expected; 4]);
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an explicitly sealed private query bundle and synthetic peer"]
async fn sealed_native_v3_query_admission_preserves_fallback() {
    let bundle = std::path::PathBuf::from(env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let manifest = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = PrivateAndroidRunner::from_installed_bundle(&bundle, &manifest).unwrap();
    assert_v3_query_shadow(Some(runner), true).await;
    let crossed = PrivateAndroidRunner::from_installed_bundle(&bundle, &"0".repeat(64));
    assert!(matches!(crossed, Err(ClientError::UnexpectedMessage)));
    assert_v3_query_shadow(crossed.ok(), false).await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected native Windows slot and synthetic peer"]
async fn windows_native_v3_query_admission_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, available) in [(manifest, true), ("0".repeat(64), false)] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        assert_v3_query_shadow(Some(runner), available).await;
    }
}

#[cfg(any(unix, all(windows, target_arch = "x86_64")))]
async fn assert_v3_query_shadow(runner: Option<v3_query_shadow::Runner>, available: bool) {
    use v3_query_shadow::{REQUEST_SHADOW, Shadow, Verdict};

    let runner = runner.map(std::sync::Arc::new);
    use SyntheticV3Reply::*;
    let replies: &[SyntheticV3Reply] = if available {
        &[
            Page,
            RequestRefused,
            Rejection,
            WrongId,
            TypedInvalid,
            WireMalformed,
            HistoryRejected,
            HistoryAccepted,
            HistoryWrongPeer,
            HistoryWrongSource,
            HistoryWrongScope,
            HistoryOpaque,
            Oversized,
        ]
    } else {
        &[
            Page,
            RequestRefused,
            Rejection,
            TypedInvalid,
            HistoryRejected,
            HistoryAccepted,
            HistoryWrongScope,
        ]
    };
    for &reply in replies {
        let (request_verdict, reply_verdict) = REQUEST_SHADOW
            .scope(
                Shadow {
                    runner: runner.clone(),
                    request_verdict: std::cell::Cell::new(None),
                    reply_verdict: std::cell::Cell::new(None),
                },
                async {
                    assert_synthetic_v3_query(reply).await;
                    REQUEST_SHADOW
                        .with(|shadow| (shadow.request_verdict.get(), shadow.reply_verdict.get()))
                },
            )
            .await;
        let expected = if available {
            Verdict::Matched
        } else {
            Verdict::Unavailable
        };
        assert_eq!(request_verdict, Some(expected), "{reply:?}");
        assert_eq!(
            reply_verdict,
            (reply != RequestRefused).then_some(expected),
            "{reply:?}"
        );
    }
}

#[allow(clippy::too_many_lines)]
async fn assert_synthetic_v3_query(reply: SyntheticV3Reply) {
    use SyntheticV3Reply::*;

    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let (port_sender, port_receiver) = oneshot::channel();
    let pair = client.pair(
        "123456",
        "12345678901234567890",
        0,
        Duration::from_secs(5),
        move |port| port_sender.send(port).unwrap(),
    );
    let peer = async {
        let port = port_receiver.await.unwrap();
        let (mut channel, trust) = connect_fake_mobile(
            port,
            3,
            "Hermetic iPhone",
            Some("12345678901234567890"),
            None,
        )
        .await;
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
                &trust,
                PeerPlatform::Ios,
                vec![1, 3],
                Some(DirectQueryCapabilities::current()),
            ))))
            .await
            .unwrap();
        let cli = receive_cli_hello(&mut channel).await;
        assert_eq!(cli.platform, PeerPlatform::Cli);
        assert!(cli.protocol_versions.contains(&1));
        assert!(cli.protocol_versions.contains(&3));

        trust
    };
    let (paired, trust) = tokio::join!(pair, peer);
    let paired = paired.unwrap();
    assert_eq!(paired.source, SourceKind::Ios);
    assert_eq!(paired.device.installation_id, trust.installation_id);

    let request_id = SwiftUuid(Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789ac207));
    let created_at = "2023-11-14T22:13:20Z";
    // Query has no listening callback, so reserve a loopback port and let the fake peer retry
    // briefly while the public query method binds it.
    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let query_port = probe.local_addr().unwrap().port();
    drop(probe);
    let mut request = DirectQueryRequest {
        protocol_version: IOS_QUERY_APPLICATION_PROTOCOL_VERSION,
        request_id,
        created_at: created_at.parse().unwrap(),
        detail_level: DirectQueryDetailLevel::Summary,
        query: serde_json::json!({
            "schema": "healthmd.query_request",
            "schema_version": 1,
            "operation": {"type": "coverage"},
            "page": {"max_items": 25, "max_bytes": 65536, "cursor": "opaque-input"}
        }),
    };
    let has_history = matches!(
        reply,
        HistoryAccepted | HistoryWrongPeer | HistoryWrongSource | HistoryWrongScope | HistoryOpaque
    );
    if has_history {
        request.query["metrics"] = json!({"type":"explicit","metric_ids":["steps"]});
        request.query["sources"] = json!({"type":"all_available"});
        request.query["dates"] = json!({"type":"all_available"});
    }
    let query = client.query(
        request.clone(),
        Some(trust.installation_id.0),
        query_port,
        Duration::from_secs(5),
    );
    let peer = async {
        let (mut channel, reconnect) =
            connect_fake_mobile(query_port, 1, &trust.display_name, None, Some(&trust)).await;
        let mut query_capabilities = DirectQueryCapabilities::current();
        query_capabilities.maximum_page_items = if reply == RequestRefused { 0 } else { 10 };
        query_capabilities.maximum_page_bytes = 32_768;
        let mut peer = mobile_capabilities(
            &reconnect,
            PeerPlatform::Ios,
            vec![1, 3],
            Some(query_capabilities),
        );
        let enrolled = reply == HistoryAccepted;
        if enrolled {
            peer.export_history_observation_versions = Some(vec![1, 7]);
            peer.scoped_daily_note_versions = Some(vec![2, 1]);
            peer.wake = Some(healthmd_protocol::wire::WakeCapabilities { supported: true });
        }
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(peer.clone())))
            .await
            .unwrap();
        let hello_wire = channel.receive_plaintext_for_test().await.unwrap();
        let message: DirectMessage = serde_json::from_slice(&hello_wire).unwrap();
        assert_eq!(
            hello_wire,
            healthmd_protocol::encoding::canonical_json(&message).unwrap()
        );
        let DirectMessage::Hello(Unlabeled { value: cli }) = message else {
            panic!("expected CLI hello");
        };
        assert_eq!(cli.export_history_observation_versions, Some(vec![1]));
        assert_eq!(cli.scoped_daily_note_versions, enrolled.then_some(vec![1]));
        if enrolled {
            channel
                .send(&DirectMessage::WakeEnrollment(Unlabeled::from(
                    healthmd_protocol::wire::WakeEnrollment {
                        wake_id: "synthetic-hello-wake".into(),
                        wake_key: base64::engine::general_purpose::STANDARD.encode([4u8; 32]),
                    },
                )))
                .await
                .unwrap();
        }

        if reply == RequestRefused {
            assert!(matches!(
                channel.receive_plaintext_for_test().await,
                Err(ClientError::Connection(_))
            ));
            return;
        }
        let wire = channel.receive_plaintext_for_test().await.unwrap();
        let message: DirectMessage = serde_json::from_slice(&wire).unwrap();
        assert_eq!(
            wire,
            healthmd_protocol::encoding::canonical_json(&message).unwrap()
        );
        let DirectMessage::QueryRequest(Unlabeled { value: received }) = message else {
            panic!("expected query request");
        };
        assert_eq!(received.request_id, request_id);
        assert_eq!(
            received
                .query
                .pointer("/page/max_items")
                .and_then(serde_json::Value::as_u64),
            Some(10)
        );
        assert_eq!(
            received
                .query
                .pointer("/page/max_bytes")
                .and_then(serde_json::Value::as_u64),
            Some(32_768)
        );
        assert_eq!(
            received
                .query
                .pointer("/page/cursor")
                .and_then(serde_json::Value::as_str),
            Some("opaque-input")
        );
        if let Some(path) = env::var_os("HEALTHMD_TEST_DIRECT_V3_ENCRYPTED_WIRE") {
            use std::io::Write as _;

            let row = json!({
                "name": "authenticated_v1_reconnect_with_v3_query",
                "requestId": request_id,
                "createdAt": created_at,
                "detailLevel": request.detail_level,
                "query": request.query.to_string(),
                "peer": {"platform": peer.platform, "protocolVersions": peer.protocol_versions, "query": peer.query},
                "expected": {"wire": String::from_utf8(wire).unwrap(), "maximumItems":10, "maximumBytes":32_768},
            });
            let mut output = fs::File::create_new(path).unwrap();
            serde_json::to_writer(&mut output, &row).unwrap();
            output.write_all(b"\n").unwrap();
        }
        channel.send(&DirectMessage::Ping(Empty {})).await.unwrap();
        let pong: DirectMessage =
            serde_json::from_slice(&channel.receive_plaintext_for_test().await.unwrap()).unwrap();
        assert_eq!(pong, DirectMessage::Pong(Empty {}));
        if reply == WireMalformed {
            channel
                .send_plaintext_for_test(br#"{"queryResponse":{"_0":"#)
                .await
                .unwrap();
            return;
        }
        if reply == Rejection {
            channel
                .send(&DirectMessage::QueryRejected(Unlabeled::from(
                    healthmd_protocol::wire::DirectQueryFailure {
                        request_id,
                        code: "query_unavailable".into(),
                        message: "Synthetic peer explanation".into(),
                        retryable: true,
                    },
                )))
                .await
                .unwrap();
            return;
        }
        let mut response = json!({
            "schema": "healthmd.query_response", "schema_version": 1, "items": [],
            "coverage": {"status": "complete_empty", "days_considered": 0, "days_with_values": 0, "missing": []},
            "sources": [], "evidence": [], "next_cursor": "opaque-next", "limitations": [],
        });
        match reply {
            TypedInvalid => {
                response["items"] = json!([{"type":"workout","workout":{"details":[]}}])
            }
            HistoryRejected => {
                response["metadata"] = json!({"history_assessment": "invalid synthetic history"})
            }
            Oversized => response["metadata"] = json!({"synthetic": "x".repeat(32_768)}),
            _ => {}
        }
        if has_history {
            let fixture: serde_json::Value =
                serde_json::from_str(include_str!("test-fixtures/history-assessment-v1.json"))
                    .unwrap();
            let mut receipt = fixture["metadata"]["history_assessment"].clone();
            receipt["trusted_peer_installation_id"] = json!(client.identity.installation_id);
            receipt["source_installation_id"] = json!(reconnect.installation_id);
            match reply {
                HistoryWrongPeer => {
                    receipt["trusted_peer_installation_id"] = json!(SwiftUuid(Uuid::nil()))
                }
                HistoryWrongSource => {
                    receipt["source_installation_id"] = json!(SwiftUuid(Uuid::nil()))
                }
                HistoryWrongScope => {
                    receipt["logical_dates"] = json!({
                        "type":"exact","range":{"start_date":"2026-01-01","end_date":"2026-01-01"}
                    })
                }
                HistoryOpaque => receipt["schema_version"] = json!(2),
                _ => {}
            }
            response["metadata"] = json!({"history_assessment": receipt});
        }
        channel
            .send(&DirectMessage::QueryResponse(Unlabeled::from(
                DirectQueryResponse {
                    request_id: if reply == WrongId {
                        SwiftUuid(Uuid::nil())
                    } else {
                        request_id
                    },
                    response,
                },
            )))
            .await
            .unwrap();
    };
    let (result, ()) = tokio::join!(query, peer);
    match reply {
        RequestRefused => assert!(matches!(result, Err(ClientError::QueryUnsupported))),
        Rejection => assert!(
            matches!(result, Err(ClientError::QueryRejected { code, message, retryable: true })
            if code == "query_unavailable" && message == "the iPhone rejected the bounded query")
        ),
        Page | HistoryAccepted | HistoryOpaque => {
            let result = result.unwrap();
            assert_eq!(result.port, query_port);
            assert_eq!(result.response["next_cursor"], "opaque-next");
            if reply == HistoryAccepted {
                let receipt = &result.response["metadata"]["history_assessment"];
                assert_eq!(receipt["schema_version"], 1);
                assert_eq!(
                    receipt["trusted_peer_installation_id"],
                    json!(client.identity.installation_id)
                );
                assert_eq!(
                    receipt["source_installation_id"],
                    json!(trust.installation_id)
                );
            }
            if reply == HistoryOpaque {
                assert_eq!(
                    result.response["metadata"]["history_assessment"]["schema_version"],
                    2
                );
            }
        }
        _ => assert!(
            matches!(result, Err(ClientError::MalformedPacket)),
            "{reply:?}"
        ),
    }
}

#[tokio::test]
async fn fake_android_peer_pairs_v2_without_downgrading_to_v1() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let (port_sender, port_receiver) = oneshot::channel();
    let pair = client.pair(
        "123456",
        "12345678901234567890",
        0,
        Duration::from_secs(5),
        move |port| port_sender.send(port).unwrap(),
    );
    let peer = async {
        let port = port_receiver.await.unwrap();
        let (mut channel, trust) = connect_fake_mobile(
            port,
            2,
            "Hermetic Android",
            Some("12345678901234567890"),
            None,
        )
        .await;
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
                &trust,
                PeerPlatform::Android,
                vec![2],
                None,
            ))))
            .await
            .unwrap();
        let cli = receive_cli_hello(&mut channel).await;
        assert!(cli.protocol_versions.contains(&2));

        channel
            .send_v2(&v2::Envelope::new(v2::Message::SourceHello(
                v2::SourceHello {
                    source: v2::SourceIdentity {
                        installation_id: trust.installation_id.0,
                        platform: v2::SourcePlatform::Android,
                        display_name: trust.display_name.clone(),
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
                        maximum_control_bytes: 2 * 1_024 * 1_024,
                        maximum_chunk_bytes: 512 * 1_024,
                        preferred_partition_bytes: 48 * 1_024 * 1_024,
                    },
                },
            )))
            .await
            .unwrap();
        trust
    };
    let (paired, trust) = tokio::join!(pair, peer);
    let paired = paired.unwrap();
    assert_eq!(paired.source, SourceKind::Android);
    assert_eq!(paired.device.installation_id, trust.installation_id);
}

async fn respond_with_ios_status_enrolled(
    port: u16,
    trust: &FakeMobileTrust,
    app_active: bool,
    enrollment: Option<&healthmd_protocol::wire::WakeEnrollment>,
) {
    let (mut channel, reconnect) =
        connect_fake_mobile(port, 1, &trust.display_name, None, Some(trust)).await;
    let mut capabilities = mobile_capabilities(
        &reconnect,
        PeerPlatform::Ios,
        vec![1, 3],
        Some(DirectQueryCapabilities::current()),
    );
    capabilities.wake =
        enrollment.map(|_| healthmd_protocol::wire::WakeCapabilities { supported: true });
    channel
        .send(&DirectMessage::Hello(Unlabeled::from(capabilities)))
        .await
        .unwrap();
    let _ = receive_cli_hello(&mut channel).await;

    if let Some(enrollment) = enrollment {
        channel
            .send(&DirectMessage::WakeEnrollment(Unlabeled::from(
                enrollment.clone(),
            )))
            .await
            .unwrap();
    }
    // A rejected (malformed) enrollment makes the CLI close without a status request; only a
    // valid exchange continues to the status round trip.
    match channel.receive().await {
        Ok(SecurePayload::Message(message))
            if matches!(*message, DirectMessage::StatusRequest(_)) => {}
        _ => return,
    }
    channel
        .send(&DirectMessage::StatusResponse(Unlabeled::from(
            IphoneStatus {
                name: trust.display_name.clone(),
                app_active,
                protected_data_available: app_active,
                export_in_progress: false,
                can_trigger_raw_exports: app_active,
                can_trigger_file_exports: app_active,
                query_in_progress: Some(false),
                can_trigger_queries: Some(app_active),
                active_job_id: None,
                active_query_request_id: None,
                message: None,
            },
        )))
        .await
        .unwrap();
}

fn fake_enrollment(wake_id: &str) -> healthmd_protocol::wire::WakeEnrollment {
    healthmd_protocol::wire::WakeEnrollment {
        wake_id: wake_id.to_owned(),
        wake_key: base64::engine::general_purpose::STANDARD.encode([9_u8; 32]),
    }
}

#[tokio::test]
async fn wake_enrollment_round_trips_rotates_and_unpair_removes_it() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let device = trust.installation_id.0;
    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);

    let first = fake_enrollment("wake-opaque-one");
    let status = client.status(Some(device), port, Duration::from_secs(20));
    let peer = respond_with_ios_status_enrolled(port, &trust, true, Some(&first));
    let (status, ()) = tokio::join!(status, peer);
    assert!(status.is_ok());
    let stored = client
        .wake_credential(device)
        .await
        .unwrap()
        .expect("enrolled");
    assert_eq!(stored.wake_id, "wake-opaque-one");
    assert_eq!(stored.wake_key, vec![9_u8; 32]);
    let enrolled = client
        .wake_status_value(Some(device), WakeWindow::default())
        .await;
    assert_eq!(enrolled["enabled"], true);
    assert_eq!(enrolled["timeout_seconds"], 120);
    assert_eq!(enrolled["enrollment"]["state"], "available");
    assert_eq!(enrolled["enrollment"]["mode"], "enrolled");

    let second = fake_enrollment("wake-opaque-two");
    let status = client.status(Some(device), port, Duration::from_secs(20));
    let peer = respond_with_ios_status_enrolled(port, &trust, true, Some(&second));
    let (status, ()) = tokio::join!(status, peer);
    assert!(status.is_ok());
    assert_eq!(
        client
            .wake_credential(device)
            .await
            .unwrap()
            .unwrap()
            .wake_id,
        "wake-opaque-two",
        "a later enrollment must rotate the stored material"
    );

    client.unpair(device).await.unwrap();
    assert!(client.wake_credential(device).await.unwrap().is_none());
    let wait_only = client
        .wake_status_value(Some(device), WakeWindow::default())
        .await;
    assert_eq!(wait_only["enrollment"]["state"], "unavailable");
    assert_eq!(wait_only["enrollment"]["mode"], "wait_only");
}

#[tokio::test]
async fn wake_status_reports_enrollment_per_device() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let enrolled_trust = pair_fake_ios(&client).await;
    let enrolled_device = enrolled_trust.installation_id.0;
    let plain_trust = pair_fake_ios(&client).await;
    let plain_device = plain_trust.installation_id.0;
    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);

    let status = client.status(Some(enrolled_device), port, Duration::from_secs(20));
    let enrollment = fake_enrollment("wake-per-device");
    let peer = respond_with_ios_status_enrolled(port, &enrolled_trust, true, Some(&enrollment));
    let (status, ()) = tokio::join!(status, peer);
    assert!(status.is_ok());

    // Only the device that enrolled reports push wake; the second paired device honestly
    // reports wait-only, and an ambiguous no-selection also cannot claim enrollment.
    let enrolled = client
        .wake_status_value(Some(enrolled_device), WakeWindow::default())
        .await;
    assert_eq!(enrolled["enrollment"]["state"], "available");
    assert_eq!(enrolled["enrollment"]["mode"], "enrolled");
    let wait_only = client
        .wake_status_value(Some(plain_device), WakeWindow::default())
        .await;
    assert_eq!(wait_only["enrollment"]["state"], "unavailable");
    assert_eq!(wait_only["enrollment"]["mode"], "wait_only");
    let ambiguous = client.wake_status_value(None, WakeWindow::default()).await;
    assert_eq!(ambiguous["enrollment"]["state"], "unavailable");
    assert_eq!(ambiguous["enrollment"]["mode"], "wait_only");
}

#[tokio::test]
async fn wake_enrollment_without_advertised_support_fails_closed() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let device = trust.installation_id.0;
    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);

    // The phone does NOT advertise wake, but sends the enrollment anyway: the CLI expects the
    // status response next and must fail closed instead of storing anything.
    let rogue = async {
        let (mut channel, reconnect) =
            connect_fake_mobile(port, 1, &trust.display_name, None, Some(&trust)).await;
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
                &reconnect,
                PeerPlatform::Ios,
                vec![1, 3],
                Some(DirectQueryCapabilities::current()),
            ))))
            .await
            .unwrap();
        let _ = receive_cli_hello(&mut channel).await;

        channel
            .send(&DirectMessage::WakeEnrollment(Unlabeled::from(
                fake_enrollment("wake-rogue"),
            )))
            .await
            .unwrap();
        // Hold the socket open so the CLI deterministically reads the stray enrollment instead
        // of racing a connection close on slower runners.
        let _ = tokio::time::timeout(Duration::from_secs(10), channel.receive()).await;
    };
    let status = client.status(Some(device), port, Duration::from_secs(20));
    let (status, ()) = tokio::join!(status, rogue);
    // The status exchange can never complete: the stray enrollment is not the expected status
    // response, so the request fails closed and nothing is ever persisted.
    assert!(status.is_err());
    assert!(client.wake_credential(device).await.unwrap().is_none());
}

#[tokio::test]
async fn malformed_wake_enrollment_is_rejected_without_persisting() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let device = trust.installation_id.0;
    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);

    let mut short_key = fake_enrollment("wake-short");
    short_key.wake_key = base64::engine::general_purpose::STANDARD.encode([1_u8; 8]);
    let status = client.status(Some(device), port, Duration::from_secs(20));
    let peer = respond_with_ios_status_enrolled(port, &trust, true, Some(&short_key));
    let (status, ()) = tokio::join!(status, peer);
    assert!(matches!(status, Err(ClientError::UnexpectedMessage)));
    assert!(client.wake_credential(device).await.unwrap().is_none());
}

#[tokio::test]
async fn wake_window_retries_an_inactive_peer_until_it_is_active() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);
    let cancellation = tokio_util::sync::CancellationToken::new();
    let mut progress = Vec::new();
    let wait = client.wait_for_active_source(
        Some(trust.installation_id.0),
        port,
        WakeWindow::from_seconds(3),
        false,
        &cancellation,
        |update| progress.push(update),
    );
    let peer = async {
        respond_with_ios_status(port, &trust, false).await;
        respond_with_ios_status(port, &trust, true).await;
    };
    let (result, ()) = tokio::join!(wait, peer);
    result.unwrap();
    assert_eq!(progress.len(), 1);
    assert_eq!(progress[0].timeout_seconds, 3);
    assert!(!progress[0].message.contains("health"));
}

#[tokio::test]
async fn wake_window_retries_an_inactive_android_peer_until_it_is_active() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_android(&client).await;
    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);
    let cancellation = tokio_util::sync::CancellationToken::new();
    let mut progress = Vec::new();
    let wait = client.wait_for_active_source(
        Some(trust.installation_id.0),
        port,
        WakeWindow::from_seconds(3),
        false,
        &cancellation,
        |update| progress.push(update),
    );
    let peer = async {
        respond_with_android_status(port, &trust, false).await;
        respond_with_android_status(port, &trust, true).await;
    };
    let (result, ()) = tokio::join!(wait, peer);
    result.unwrap();
    assert_eq!(progress.len(), 1);
    assert!(progress[0].message.contains("Android"));
}

#[tokio::test]
async fn wake_window_retries_an_unreachable_peer_until_it_is_active() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);
    let cancellation = tokio_util::sync::CancellationToken::new();
    let mut progress = Vec::new();
    let started = std::time::Instant::now();
    let wait = client.wait_for_active_source(
        Some(trust.installation_id.0),
        port,
        WakeWindow::from_seconds(3),
        false,
        &cancellation,
        |update| progress.push(update),
    );
    let peer = async {
        tokio::time::sleep(Duration::from_millis(400)).await;
        respond_with_ios_status(port, &trust, true).await;
    };
    let (result, ()) = tokio::join!(wait, peer);
    result.unwrap();
    assert!(started.elapsed() >= Duration::from_millis(250));
    assert_eq!(progress.len(), 1);
    assert_eq!(progress[0].elapsed_seconds, 0);
}

#[tokio::test]
async fn wake_window_expiry_is_bounded_when_the_peer_is_unreachable() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    // Let the client reserve its own ephemeral listener atomically. A separate
    // probe either races another test when dropped or prevents this bind on
    // platforms that do not permit the two sockets to share the port.
    let started = std::time::Instant::now();
    let result = client
        .wait_for_active_source(
            Some(trust.installation_id.0),
            0,
            WakeWindow::from_seconds(1),
            false,
            &tokio_util::sync::CancellationToken::new(),
            |_| {},
        )
        .await;
    assert!(
        matches!(result, Err(ClientError::TimedOut)),
        "unexpected wake result: {result:?}"
    );
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[tokio::test]
async fn wake_window_deadline_covers_authenticated_status_exchange() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);
    let wait = async {
        let started = std::time::Instant::now();
        let result = client
            .wait_for_active_source(
                Some(trust.installation_id.0),
                port,
                WakeWindow::from_seconds(1),
                false,
                &tokio_util::sync::CancellationToken::new(),
                |_| {},
            )
            .await;
        (result, started.elapsed())
    };
    let peer = async {
        let (_channel, _) =
            connect_fake_mobile(port, 1, &trust.display_name, None, Some(&trust)).await;
        tokio::time::sleep(Duration::from_millis(1_500)).await;
    };
    let ((result, elapsed), ()) = tokio::join!(wait, peer);
    assert!(matches!(result, Err(ClientError::TimedOut)));
    assert!(elapsed < Duration::from_millis(1_400));
}

#[tokio::test]
async fn wake_window_cancellation_is_not_phone_side_cancellation() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let trust = pair_fake_ios(&client).await;
    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);
    let cancellation = tokio_util::sync::CancellationToken::new();
    let cancel = cancellation.clone();
    let trigger = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        cancel.cancel();
    });
    let result = client
        .wait_for_active_source(
            Some(trust.installation_id.0),
            port,
            WakeWindow::from_seconds(3),
            false,
            &cancellation,
            |_| {},
        )
        .await;
    trigger.await.unwrap();
    assert!(matches!(result, Err(ClientError::WaitCancelled)));
}

#[tokio::test]
async fn disabled_wake_window_performs_no_network_preflight() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let result = client
        .wait_for_active_source(
            None,
            0,
            WakeWindow::from_seconds(0),
            false,
            &tokio_util::sync::CancellationToken::new(),
            |_| panic!("disabled wake must not report progress"),
        )
        .await;
    result.unwrap();
}

fn private_direct_test_runner() -> PrivateAndroidRunner {
    #[cfg(unix)]
    if let Some(bundle) = env::var_os("HEALTHMD_WAKE_TEST_BUNDLE") {
        let pin = env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
        return PrivateAndroidRunner::from_installed_bundle(bundle.as_ref(), &pin).unwrap();
    }
    let node = std::path::PathBuf::from(env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    let package =
        std::path::PathBuf::from(env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
    let pins = measure_test_pins(&node, &package).unwrap();
    PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap()
}

#[tokio::test]
#[ignore = "requires an explicitly pinned Node installation and synthetic localhost peers"]
async fn synthetic_private_pairing_projects_fresh_native_receipts() {
    let runner = private_direct_test_runner();
    for (platform, selector) in [
        (SourceKind::Ios, 1),
        (SourceKind::Ios, 3),
        (SourceKind::Android, 2),
        (SourceKind::Android, 3),
    ] {
        let temporary = TempDir::new().unwrap();
        let client = test_client(&temporary);
        assert!(client.paired_devices().await.unwrap().is_empty());
        let (result, trust) = match platform {
            SourceKind::Ios => pair_fake_ios_with_receipt(&client, selector).await,
            SourceKind::Android => pair_fake_android_with_receipt(&client, selector).await,
        };
        assert_eq!(result.source, platform);
        assert_eq!(result.device.installation_id, trust.installation_id);
        let addresses = [
            PairingReceiptAddress {
                address: "192.0.2.14",
                interface: "Synthetic é \"LAN\"",
                tailscale: false,
            },
            PairingReceiptAddress {
                address: "192.0.2.18",
                interface: "Synthetic tunnel",
                tailscale: true,
            },
        ];
        let rendered = runner
            .project_pairing_receipt(&result, &addresses)
            .await
            .unwrap();
        let rendered: serde_json::Value = serde_json::from_str(&rendered).unwrap();
        assert_eq!(rendered["device"]["name"], trust.display_name);
        assert_eq!(rendered["device"]["platform"], platform.wire_name());
        assert_eq!(rendered["listener"]["port"], result.port);
        assert_eq!(rendered["listener"]["addresses"], json!(addresses));
        let persisted = client.paired_devices().await.unwrap();
        assert_eq!(persisted.len(), 1);
        assert_eq!(persisted[0].installation_id, result.device.installation_id);
        assert_eq!(persisted[0].display_name, result.device.display_name);
        assert_eq!(persisted[0].platform, result.device.platform);
        assert!(
            persisted[0].reconnect_secret == trust.reconnect_secret,
            "native reconnect secret changed"
        );
    }
}

#[tokio::test]
#[ignore = "requires an explicitly pinned Node installation and synthetic localhost peers"]
async fn synthetic_private_wake_matches_native_paired_readiness() {
    let runner = private_direct_test_runner();
    for platform in [PeerPlatform::Ios, PeerPlatform::Android] {
        let temporary = TempDir::new().unwrap();
        let client = test_client(&temporary);
        let trust = if platform == PeerPlatform::Android {
            pair_fake_android(&client).await
        } else {
            pair_fake_ios(&client).await
        };
        let mut traces = Vec::new();
        for use_runner in [false, true] {
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let cancellation = CancellationToken::new();
            let mut progress = Vec::new();
            let wait =
                SYNTHETIC_RESUME_LISTENER.scope(std::cell::RefCell::new(Some(listener)), async {
                    let device = Some(trust.installation_id.0);
                    let window = WakeWindow::from_seconds(5);
                    if use_runner {
                        client
                            .wait_for_active_source_with_private_runner(
                                &runner,
                                device,
                                port,
                                window,
                                true,
                                &cancellation,
                                |event| progress.push(event),
                            )
                            .await
                    } else {
                        client
                            .wait_for_active_source(
                                device,
                                port,
                                window,
                                true,
                                &cancellation,
                                |event| progress.push(event),
                            )
                            .await
                    }
                });
            let peer = async {
                for active in [false, true] {
                    if platform == PeerPlatform::Android {
                        respond_with_android_status(port, &trust, active).await;
                    } else {
                        respond_with_ios_status(port, &trust, active).await;
                    }
                }
            };
            let (result, ()) =
                tokio::time::timeout(Duration::from_secs(40), async { tokio::join!(wait, peer) })
                    .await
                    .unwrap();
            result.unwrap();
            traces.push(progress);
        }
        assert_eq!(traces[0], traces[1]);
        assert_eq!(traces[0].len(), 1);
    }
}

#[tokio::test]
#[ignore = "requires an explicitly pinned Node installation and synthetic localhost peers"]
async fn synthetic_private_wake_preserves_timeout_and_local_cancel() {
    let runner = private_direct_test_runner();
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let device = Some(pair_fake_ios(&client).await.installation_id.0);
    for cancel in [false, true] {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let cancellation = CancellationToken::new();
        let mut progress = 0;
        let wait = client.wait_for_active_source_with_private_runner(
            &runner,
            device,
            port,
            WakeWindow::from_seconds(1),
            false,
            &cancellation,
            |_| {
                progress += 1;
                if cancel {
                    cancellation.cancel();
                }
            },
        );
        let error = SYNTHETIC_RESUME_LISTENER
            .scope(std::cell::RefCell::new(Some(listener)), wait)
            .await
            .unwrap_err();
        assert!(progress > 0);
        if cancel {
            assert!(matches!(error, ClientError::WaitCancelled));
        } else {
            assert!(matches!(error, ClientError::TimedOut));
        }
    }
}

#[tokio::test]
#[ignore = "requires an explicitly pinned Node executable and synthetic localhost peers"]
async fn synthetic_private_wake_refuses_unapproved_child_requests() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let device = Some(pair_fake_ios(&client).await.installation_id.0);
    let node = std::path::PathBuf::from(env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    let package = temporary.path().join("preview");
    let entry = package.join("dist/desktop/internal/private-direct-v2-runner.mjs");
    fs::create_dir_all(entry.parent().unwrap()).unwrap();
    fs::write(package.join("package.json"), "{}").unwrap();

    for frame in [
        Some(json!({"outcome":"ready"})),
        Some(json!({"method":"requestWake"})),
        Some(json!({"method":"readiness","timeoutMillis":2001})),
        None,
    ] {
        let action = frame.map_or_else(
            || "process.exit(17);".to_owned(),
            |frame| format!("send({frame});"),
        );
        let script = format!(
            r#"
import {{ createHash }} from 'node:crypto';
import {{ createInterface }} from 'node:readline';
const reader = createInterface({{ input: process.stdin }});
const lines = reader[Symbol.asyncIterator]();
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
await lines.next();
createHash('sha256').digest();
send({{version:1, loadedLibraries:process.report.getReport().sharedObjects}});
await lines.next();
send({{method:'clock'}});
await lines.next();
{action}
reader.close();
"#
        );
        fs::write(&entry, script).unwrap();
        let pins = measure_test_pins(&node, &package).unwrap();
        let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let cancellation = CancellationToken::new();
        let wait = client.wait_for_active_source_with_private_runner(
            &runner,
            device,
            address.port(),
            WakeWindow::from_seconds(1),
            false,
            &cancellation,
            |_| panic!("an unapproved wake request cannot emit progress"),
        );
        let result = SYNTHETIC_RESUME_LISTENER
            .scope(std::cell::RefCell::new(Some(listener)), wait)
            .await;
        assert!(matches!(result, Err(ClientError::UnexpectedMessage)));
        TcpListener::bind(address).await.unwrap();
    }
}

#[test]
fn explicit_cancellation_is_durable_before_the_wake_listener_opens() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let source_id = Uuid::new_v4();
    let request = ExportRequest {
        protocol_version: 1,
        job_id: SwiftUuid(Uuid::new_v4()),
        created_at: Utc::now(),
        date_selection: DateSelection::AllAvailable(Empty {}),
        settings_policy: SettingsPolicy::RequestedDatesOnly,
        profile_reference: None,
        response_mode: healthmd_protocol::models::ResponseMode::RawJson,
        raw_profile: Some(RawProfile::CanonicalSourceRecordsV1),
        canonical_selection: None,
        destination: None,
    };
    let mut record = JobRecord::new(request);
    record.peer_binding = Some(PeerBinding {
        source_installation_id: SwiftUuid(source_id),
        destination_installation_id: client.identity.installation_id,
    });
    let job_id = record.request.job_id.0;
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    jobs.save(&record).unwrap();

    let wrong_device = Uuid::new_v4();
    assert!(matches!(
        client.request_job_cancellation(job_id, Some(wrong_device)),
        Err(ClientError::DeviceNotPaired(id)) if id == wrong_device
    ));
    assert!(!jobs.cancellation_requested(job_id));

    client
        .request_job_cancellation(job_id, Some(source_id))
        .unwrap();
    assert!(jobs.cancellation_requested(job_id));
    assert_eq!(
        client.job_record(job_id).unwrap().state,
        JobState::CancellationPending
    );
}

#[test]
fn explicit_android_cancellation_is_durable_before_the_wake_listener_opens() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let created_at = Utc::now();
    let source_id = Uuid::new_v4();
    let request = v2::ExportRequest {
        job_id: Uuid::new_v4(),
        created_at,
        expires_at: created_at + chrono::Duration::seconds(JOB_LIFETIME_SECONDS),
        source_installation_id: source_id,
        date_selection: v2::DateSelection::Exact {
            start_date: "2026-07-01".into(),
            end_date: "2026-07-01".into(),
        },
        product: v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
            provider_id: "health_connect".into(),
            format: v2::RawSnapshotFormat::Json,
            scope: v2::RawSnapshotScope::AllAuthorizedSupportedData,
            include_exercise_routes: false,
        },
        destination: None,
    };
    let job_id = request.job_id;
    let jobs = V2JobStore::new(client.layout.clone()).unwrap();
    jobs.save(&V2JobRecord::new(request, None)).unwrap();

    client
        .request_android_job_cancellation(job_id, Some(source_id))
        .unwrap();
    assert!(jobs.cancellation_requested(job_id));
    assert_eq!(
        client.v2_job_record(job_id).unwrap().state,
        JobState::CancellationPending
    );
}

#[tokio::test]
async fn ios_only_pairing_rejects_android_and_removes_new_trust() {
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let (port_sender, port_receiver) = oneshot::channel();
    let pair = client.pair_ios(
        "123456",
        "12345678901234567890",
        0,
        Duration::from_secs(5),
        move |port| port_sender.send(port).unwrap(),
    );
    let peer = async {
        let port = port_receiver.await.unwrap();
        let (mut channel, trust) = connect_fake_mobile(
            port,
            2,
            "Unexpected Android",
            Some("12345678901234567890"),
            None,
        )
        .await;
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
                &trust,
                PeerPlatform::Android,
                vec![2],
                None,
            ))))
            .await
            .unwrap();
        let _ = receive_cli_hello(&mut channel).await;
    };
    let (result, ()) = tokio::join!(pair, peer);
    assert!(matches!(result, Err(ClientError::Authentication(_))));
    assert!(client.paired_devices().await.unwrap().is_empty());
}

#[tokio::test]
async fn unknown_platform_reconnect_cannot_upgrade_its_neutral_history_hello() {
    for file_mode in [false, true] {
        let temporary = TempDir::new().unwrap();
        let client = test_client(&temporary);
        let trust = pair_fake_ios(&client).await;
        let mut saved = client.load_trust().await.unwrap();
        saved.trusted_clients[0].platform = None;
        client.trust_store.save(&saved).await.unwrap();

        let destination = temporary.path().join("vault");
        fs::create_dir(&destination).unwrap();
        let (request, accepted) =
            rebound_history_acceptance_fixture(&client, &trust, file_mode, &destination);
        let jobs = JobStore::new(client.layout.clone()).unwrap();
        jobs.save(&JobRecord::new(request.clone())).unwrap();
        let listener = bind_listener(0).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let receiver = async {
            let mut connection = client
                .accept_compatible(
                    &listener,
                    None,
                    Some(trust.installation_id.0),
                    Duration::from_secs(5),
                )
                .await
                .unwrap();
            assert_eq!(connection.device.platform, None);
            let (peer, _, selected_history_version) = exchange_hello(
                &mut connection.channel,
                client.identity.installation_id,
                connection.device.platform,
            )
            .await
            .unwrap();
            validate_iphone_peer(&connection.channel, &peer).unwrap();
            assert_eq!(selected_history_version.history_observation_version, None);
            if file_mode {
                client
                    .process_file_export(
                        &mut connection.channel,
                        selected_history_version,
                        &request,
                        &jobs,
                        262_144,
                        Duration::from_secs(5),
                    )
                    .await
                    .map(|_| ())
            } else {
                client
                    .process_raw_export(
                        &mut connection.channel,
                        selected_history_version.history_observation_version,
                        &request,
                        &jobs,
                        262_144,
                        Duration::from_secs(5),
                    )
                    .await
                    .map(|_| ())
            }
        };
        let peer = async {
            let (mut channel, reconnect) =
                connect_fake_mobile(port, 3, &trust.display_name, None, Some(&trust)).await;
            let mut capabilities =
                mobile_capabilities(&reconnect, PeerPlatform::Ios, vec![1, 3], None);
            capabilities.export_history_observation_versions = Some(vec![1]);
            channel
                .send(&DirectMessage::Hello(Unlabeled::from(capabilities)))
                .await
                .unwrap();
            let local = receive_cli_hello(&mut channel).await;
            assert_eq!(local.export_history_observation_versions, None);

            channel
                .send(&DirectMessage::ExportAccepted(Unlabeled::from(accepted)))
                .await
                .unwrap();
        };
        let (result, ()) = tokio::join!(receiver, peer);
        assert!(
            matches!(result, Err(ClientError::UnexpectedMessage)),
            "{result:?}"
        );
        let record = jobs.load(request.job_id.0).unwrap();
        assert_eq!(record.total_days, None);
        assert_eq!(record.committed_bytes, 0);
        assert!(
            !client
                .layout
                .corpus_sessions_dir()
                .join(request.job_id.0.to_string())
                .exists()
        );
        assert_eq!(fs::read_dir(destination).unwrap().count(), 0);
    }
}

fn rebound_history_acceptance_fixture(
    client: &DirectClient<MemoryCredentials>,
    trust: &FakeMobileTrust,
    file_mode: bool,
    destination: &std::path::Path,
) -> (ExportRequest, healthmd_protocol::models::ExportAccepted) {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../tests/fixtures/export-history-direct-job-v1.json"
    ))
    .unwrap();
    let mut request: ExportRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    request.created_at = Utc::now().with_nanosecond(0).unwrap();
    if file_mode {
        request.response_mode = healthmd_protocol::models::ResponseMode::WriteFiles;
        request.raw_profile = None;
        request.destination = Some(healthmd_protocol::models::ExportDestination {
            root_path: destination.to_str().unwrap().to_owned(),
        });
    }
    let mut accepted = fixture["accepted"].clone();
    accepted["peerBinding"]["sourceInstallationID"] = serde_json::json!(trust.installation_id);
    accepted["peerBinding"]["destinationInstallationID"] =
        serde_json::json!(client.identity.installation_id);
    accepted["historyObservation"]["source_installation_id"] =
        serde_json::json!(trust.installation_id.0.to_string());
    accepted["historyObservation"]["destination_installation_id"] =
        serde_json::json!(client.identity.installation_id.0.to_string());
    accepted["historyObservation"]["request_binding_sha256"] = serde_json::json!(
        healthmd_protocol::transfer::request_fingerprint(&request)
            .unwrap()
            .sha256
    );
    let accepted: healthmd_protocol::models::ExportAccepted =
        serde_json::from_value(accepted).unwrap();
    (request, accepted)
}

#[tokio::test]
async fn synthetic_resume_listener_rejects_port_mismatch_and_reuse() {
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let different_port = if port == 1 { 2 } else { 1 };
    SYNTHETIC_RESUME_LISTENER
        .scope(std::cell::RefCell::new(Some(listener)), async {
            assert!(matches!(
                bind_listener(different_port).await,
                Err(ClientError::Connection(message))
                    if message == "synthetic resume listener address mismatch"
            ));
            assert!(matches!(
                bind_listener(port).await,
                Err(ClientError::Connection(message))
                    if message == "synthetic resume listener already consumed"
            ));
        })
        .await;
}

async fn authenticate_synthetic_android_source(
    stream: TcpStream,
    owner_id: SwiftUuid,
    trust: &FakeMobileTrust,
    additional_format: Option<v2::ArtifactFormat>,
) -> Result<SecureChannel, ClientError> {
    let (mut channel, reconnect) =
        try_authenticate_fake_mobile(stream, 2, &trust.display_name, None, Some(trust)).await?;
    assert_eq!(channel.peer_installation_id, owner_id.0);
    channel
        .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
            &reconnect,
            PeerPlatform::Android,
            vec![2],
            None,
        ))))
        .await?;
    let hello = receive_cli_hello(&mut channel).await;
    assert_eq!(hello.installation_id, owner_id);
    let mut source = android_source_hello(&reconnect);
    source.products[0].formats.extend(additional_format);
    channel
        .send_v2(&v2::Envelope::new(v2::Message::SourceHello(source)))
        .await?;
    Ok(channel)
}

async fn android_raw_export_peer(
    stream: TcpStream,
    owner_id: SwiftUuid,
    trust: &FakeMobileTrust,
    request: &v2::ExportRequest,
) -> Result<SecureChannel, ClientError> {
    let additional_format = matches!(
        request.product,
        v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
            format: v2::RawSnapshotFormat::Ndjson,
            ..
        }
    )
    .then_some(v2::ArtifactFormat::Ndjson);
    let mut channel =
        authenticate_synthetic_android_source(stream, owner_id, trust, additional_format).await?;
    let v2::Message::ExportRequest(received) = channel.receive_v2().await?.message else {
        panic!("expected the original Android export request");
    };
    assert_eq!(&received, request);
    assert_eq!(
        v2::request_fingerprint(&received).unwrap(),
        v2::request_fingerprint(request).unwrap()
    );
    Ok(channel)
}

async fn bind_synthetic_android_listener() -> (TcpListener, TcpStream, u16) {
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let address = listener.local_addr().unwrap();
    // The peer connects before handoff and never retries a released address.
    let stream = TcpStream::connect(address).await.unwrap();
    (listener, stream, address.port())
}

async fn reconcile_retained_android_acknowledgement(
    client: &DirectClient<MemoryCredentials>,
    trust: &FakeMobileTrust,
    request: &v2::ExportRequest,
    confirm: bool,
) -> Result<AndroidExportResult, ClientError> {
    let (listener, stream, port) = bind_synthetic_android_listener().await;
    let resume = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.resume_android(
            request.job_id,
            Some(trust.installation_id.0),
            port,
            Duration::from_secs(5),
        ),
    );
    let peer = async {
        let mut channel =
            android_raw_export_peer(stream, client.identity.installation_id, trust, request)
                .await
                .expect("synthetic Android source must connect");
        if confirm {
            channel
                .send_v2(&v2::Envelope::new(v2::Message::CompletionConfirmed(
                    v2::JobPayload {
                        job_id: request.job_id,
                    },
                )))
                .await
                .unwrap();
            // No transfer or regenerated final acknowledgement may follow confirmation.
            assert!(matches!(
                channel.receive_v2_payload().await,
                Err(ClientError::Connection(_))
            ));
        }
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(resume, peer)
    })
    .await
    .expect("bounded synthetic Android resume");
    if let Ok(result) = &result {
        assert_eq!(result.port, port);
    }
    result
}

fn assert_unchanged_android_resume_artifact(
    path: &std::path::Path,
    expected: &[u8],
    before: &fs::Metadata,
) {
    assert_eq!(fs::read(path).unwrap(), expected);
    let after = fs::symlink_metadata(path).unwrap();
    assert!(after.is_file());
    assert_eq!(after.len(), before.len());
    assert_eq!(after.modified().unwrap(), before.modified().unwrap());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;

        assert_eq!(after.dev(), before.dev());
        assert_eq!(after.ino(), before.ino());
        assert_eq!(after.mode(), before.mode());
    }
}

#[tokio::test]
#[allow(clippy::too_many_lines)]
async fn android_raw_resume_reconciles_retained_final_acknowledgement() {
    let temporary = TempDir::new().unwrap();
    let credentials = MemoryCredentials::default();
    let client = test_client_with_credentials(&temporary, credentials.clone());
    let now = Utc::now().with_nanosecond(0).unwrap();
    let trust = FakeMobileTrust {
        installation_id: SwiftUuid(Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcde)),
        display_name: "Synthetic Android source".into(),
        reconnect_secret: vec![0xa7; 32],
    };
    let mut state = TrustState::empty(client.identity.installation_id);
    state
        .save_client(TrustedClient {
            installation_id: trust.installation_id,
            display_name: trust.display_name.clone(),
            platform: Some(PeerPlatform::Android),
            reconnect_secret: trust.reconnect_secret.clone(),
            paired_at: now,
            last_connected_at: now,
            wake: None,
        })
        .unwrap();
    client.trust_store.save(&state).await.unwrap();

    let job_id = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcdf);
    let fixture = raw_snapshot_fixture(
        now,
        trust.installation_id.0,
        client.identity.installation_id.0,
        job_id,
    );
    assert_eq!(fixture.manifest.byte_count, 1242);
    assert_eq!(
        fixture.manifest.sha256,
        "549c33f82103a799e92bfdaeac6f25970633994fcc3f3a2cf19b1ff3b2a275e8"
    );
    let jobs = V2JobStore::new(client.layout.clone()).unwrap();
    jobs.save(&V2JobRecord::new(fixture.request.clone(), None))
        .unwrap();
    let spool = client
        .layout
        .v2_artifact_spools_dir()
        .join(job_id.to_string());
    let artifact_path = client
        .layout
        .v2_response_spools_dir()
        .join(job_id.to_string())
        .join("android-raw-snapshot.json");
    let sibling = client
        .layout
        .v2_artifact_spools_dir()
        .join("unrelated-synthetic");
    {
        let mut receiver = V2ArtifactReceiver::new(client.layout.clone(), jobs);
        receiver
            .prepare(
                fixture.request.clone(),
                fixture.accepted.clone(),
                fixture.session.clone(),
            )
            .unwrap();
        receiver.store_manifest(fixture.manifest.clone()).unwrap();
        assert_eq!(
            receiver
                .disposition(v2::TransferOpen {
                    session: fixture.session.clone(),
                    partition: fixture.partition,
                })
                .unwrap()
                .disposition,
            v2::TransferDispositionKind::Needed
        );
        receiver.receive_binary_frame(&fixture.frame).unwrap();
        receiver.commit_partition(&fixture.complete).unwrap();
        let acknowledgement = receiver.finalize(&fixture.finalize).unwrap();
        assert!(acknowledgement.accepted);
        assert_eq!(
            acknowledgement.response_byte_count,
            Some(fixture.manifest.byte_count)
        );
        assert_eq!(
            acknowledgement.response_sha256.as_ref(),
            Some(&fixture.manifest.sha256)
        );
    }
    fs::create_dir(&sibling).unwrap();
    fs::write(
        sibling.join("sentinel"),
        b"preserve unrelated synthetic spool",
    )
    .unwrap();
    let awaiting = client.v2_job_record(job_id).unwrap();
    assert_eq!(awaiting.state, JobState::AwaitingPeerAcknowledgement);
    assert_eq!(awaiting.request, fixture.request);
    assert_eq!(
        awaiting.peer_binding.as_ref(),
        Some(&fixture.accepted.peer_binding)
    );
    assert_eq!(awaiting.session_id, Some(fixture.session.session_id));
    assert_eq!(awaiting.committed_partitions, 1);
    assert_eq!(awaiting.committed_bytes, fixture.manifest.byte_count);
    let descriptor = awaiting.response_artifact.as_ref().unwrap();
    assert_eq!(descriptor.path, artifact_path.to_str().unwrap());
    assert_eq!(descriptor.byte_count, fixture.manifest.byte_count);
    assert_eq!(descriptor.sha256, fixture.manifest.sha256);
    assert_eq!(
        descriptor.product_id,
        v2::ProductId::AndroidProviderNativeSnapshotV1
    );
    assert_eq!(descriptor.status, "success");
    let metadata = fs::symlink_metadata(&artifact_path).unwrap();
    assert_unchanged_android_resume_artifact(&artifact_path, &fixture.snapshot, &metadata);
    let spool_contents = fs::read_dir(&spool).unwrap().count();
    assert!(spool_contents > 0);

    assert!(matches!(
        reconcile_retained_android_acknowledgement(&client, &trust, &fixture.request, false).await,
        Err(ClientError::ExportPaused(paused_job)) if paused_job == job_id
    ));
    assert_eq!(client.v2_job_record(job_id).unwrap(), awaiting);
    assert_eq!(fs::read_dir(&spool).unwrap().count(), spool_contents);
    assert_unchanged_android_resume_artifact(&artifact_path, &fixture.snapshot, &metadata);

    let result =
        reconcile_retained_android_acknowledgement(&client, &trust, &fixture.request, true)
            .await
            .unwrap();
    assert_eq!(result.receipt.path, artifact_path);
    assert_eq!(result.receipt.byte_count, descriptor.byte_count);
    assert_eq!(result.receipt.sha256, descriptor.sha256);
    assert_eq!(result.receipt.product_id, descriptor.product_id);
    assert_eq!(result.receipt.status, descriptor.status);
    assert_unchanged_android_resume_artifact(&artifact_path, &fixture.snapshot, &metadata);
    assert!(!spool.try_exists().unwrap());
    assert_eq!(
        fs::read(sibling.join("sentinel")).unwrap(),
        b"preserve unrelated synthetic spool"
    );

    let mut expected = awaiting.clone();
    let completed = client.v2_job_record(job_id).unwrap();
    assert!(completed.updated_at >= awaiting.updated_at);
    expected.state = JobState::Completed;
    expected.updated_at = completed.updated_at;
    expected.message = Some("Android confirmed direct export completion.".into());
    assert_eq!(completed, expected);
    let credential_state = credentials.0.lock().expect("memory credential lock");
    // Each reconnect selects the peer, authenticates it, then checks its recorded platform.
    // Setup and each successful handshake save memory-only trust.
    assert_eq!(
        (
            credential_state.reads,
            credential_state.writes,
            credential_state.deletes
        ),
        (6, 3, 0)
    );
}

#[tokio::test]
#[allow(clippy::too_many_lines)]
async fn android_export_rejection_preserves_reason_and_terminal_state() {
    for (generated, malformed) in [(false, false), (true, false), (true, true)] {
        let temporary = TempDir::new().unwrap();
        let client = test_client(&temporary);
        let trust = pair_fake_android(&client).await;
        let destination = temporary.path().join("destination");
        std::fs::create_dir(&destination).unwrap();
        let created_at = Utc::now().with_nanosecond(0).unwrap();
        let request = v2::ExportRequest {
            job_id: Uuid::new_v4(),
            created_at,
            expires_at: created_at + chrono::Duration::seconds(JOB_LIFETIME_SECONDS),
            source_installation_id: trust.installation_id.0,
            date_selection: v2::DateSelection::Exact {
                start_date: "2026-07-01".into(),
                end_date: "2026-07-01".into(),
            },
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
                display_name: "destination".into(),
            }),
        };
        let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);
        let export = client.export_android(
            request.clone(),
            generated.then(|| destination.clone()),
            Some(trust.installation_id.0),
            port,
            Duration::from_secs(5),
        );
        let peer = async {
            let (mut channel, reconnect) =
                connect_fake_mobile(port, 2, &trust.display_name, None, Some(&trust)).await;
            channel
                .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
                    &reconnect,
                    PeerPlatform::Android,
                    vec![2],
                    None,
                ))))
                .await
                .unwrap();
            let _ = receive_cli_hello(&mut channel).await;
            let mut hello = android_source_hello(&reconnect);
            if generated {
                hello.products[0].product_id = v2::ProductId::GeneratedFilesV1;
            }
            channel
                .send_v2(&v2::Envelope::new(v2::Message::SourceHello(hello)))
                .await
                .unwrap();
            assert_eq!(
                channel.receive_v2().await.unwrap().message,
                v2::Message::ExportRequest(request.clone())
            );
            channel
                .send_v2(&v2::Envelope::new(v2::Message::ExportRejected(
                    v2::ExportFailure {
                        job_id: Some(request.job_id),
                        code: v2::ErrorCode::QuotaExhausted,
                        phase: v2::ExportPhase::Preparing,
                        retryable: false,
                        public_message: if malformed {
                            "x".repeat(513)
                        } else {
                            "synthetic-private-peer-message".into()
                        },
                        details: std::collections::BTreeMap::from([(
                            "private".into(),
                            vec!["synthetic-private-detail".into()],
                        )]),
                    },
                )))
                .await
                .unwrap();
        };
        let (result, ()) = tokio::join!(export, peer);
        let error = result.unwrap_err();
        assert_eq!(std::fs::read_dir(&destination).unwrap().count(), 0);
        if malformed {
            assert!(matches!(error, ClientError::InvalidTransfer(_)));
            let record = client.v2_job_record(request.job_id).unwrap();
            assert_eq!(record.state, JobState::Paused);
            assert!(record.failure.is_none());
            assert_eq!(record.committed_bytes, 0);
            assert_eq!(record.committed_partitions, 0);
            continue;
        }
        assert!(matches!(
            error,
            ClientError::ExportRejected(crate::ExportRejection {
                code: v2::ErrorCode::QuotaExhausted,
                phase: v2::ExportPhase::Preparing,
                retryable: false,
            })
        ));
        assert!(!error.to_string().contains("synthetic-private"));
        let record = client.v2_job_record(request.job_id).unwrap();
        assert_eq!(record.state, JobState::Failed);
        assert_eq!(record.committed_bytes, 0);
        assert_eq!(record.committed_partitions, 0);
        let failure = record.failure.unwrap();
        assert_eq!(failure.code, v2::ErrorCode::QuotaExhausted);
        assert_eq!(failure.phase, v2::ExportPhase::Preparing);
        assert!(!failure.retryable);
        assert!(failure.details.is_empty());
        assert!(!failure.public_message.contains("synthetic-private"));
        assert_eq!(std::fs::read_dir(&destination).unwrap().count(), 0);
        assert!(matches!(
            client
                .resume_android(
                    request.job_id,
                    Some(trust.installation_id.0),
                    port,
                    Duration::from_secs(1)
                )
                .await,
            Err(ClientError::JobNotResumable(_, _))
        ));
    }
}

#[test]
fn synthetic_cli_hello_projection_oracle() {
    let installation_id =
        SwiftUuid(Uuid::parse_str("abcdefab-cdef-4abc-8def-abcdefabcdef").unwrap());
    let offers = [
        (vec![1], None, None, None),
        (vec![2], Some(vec![]), Some(vec![2]), Some(false)),
        (vec![3, 1], Some(vec![2]), Some(vec![1]), Some(true)),
        (
            vec![2, 3, 3, 99],
            Some(vec![99, 1]),
            Some(vec![99, 1]),
            None,
        ),
        (vec![], Some(vec![1]), Some(vec![]), Some(false)),
        (vec![4, -1], Some(vec![1]), None, Some(true)),
    ];
    let mut cases = Vec::new();
    for trusted in [None, Some(PeerPlatform::Ios), Some(PeerPlatform::Android)] {
        for (versions, history, notes, wake) in &offers {
            let mut peer = PeerCapabilities::portable_cli(installation_id);
            peer.platform = PeerPlatform::Ios;
            peer.protocol_versions.clone_from(versions);
            peer.export_history_observation_versions.clone_from(history);
            peer.scoped_daily_note_versions.clone_from(notes);
            peer.wake =
                wake.map(|supported| healthmd_protocol::wire::WakeCapabilities { supported });
            let mut local = PeerCapabilities::portable_cli_for_source(installation_id, trusted);
            if notes.as_ref().is_some_and(|offered| offered.contains(&1)) {
                local.scoped_daily_note_versions = Some(vec![1]);
            }
            let protocol = local.negotiated_protocol_version(&peer);
            let history = local.negotiated_export_history_observation_version(&peer);
            let notes = local.negotiated_scoped_daily_note_version(&peer);
            let wire = healthmd_protocol::encoding::canonical_json(&DirectMessage::Hello(
                Unlabeled::from(local),
            ))
            .unwrap();
            cases.push(json!({
                "installationId": installation_id.to_string().to_ascii_lowercase(),
                "trustedPlatform": trusted,
                "peer": peer,
                "expected": {
                    "wire": String::from_utf8(wire).unwrap(),
                    "protocolVersion": protocol,
                    "historyObservationVersion": history,
                    "scopedDailyNoteVersion": notes,
                    "expectsWakeEnrollment": *wake == Some(true),
                },
            }));
        }
    }
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_CLI_HELLO_ORACLE") {
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .unwrap();
        serde_json::to_writer(file, &cases).unwrap();
    }
}

#[tokio::test]
async fn note_hello_offer_is_conditional_for_ios_and_strict_android_peers() {
    let mut cases = Vec::new();
    for platform in [PeerPlatform::Ios, PeerPlatform::Android] {
        for versions in [
            None,
            Some(vec![]),
            Some(vec![1]),
            Some(vec![2]),
            Some(vec![1, 2]),
        ] {
            let temporary = TempDir::new().unwrap();
            let client = test_client(&temporary);
            let (sender, receiver) = oneshot::channel();
            let pair = client.pair(
                "123456",
                "12345678901234567890",
                0,
                Duration::from_secs(5),
                move |port| sender.send(port).unwrap(),
            );
            let peer = async {
                let port = receiver.await.unwrap();
                let pairing = if platform == PeerPlatform::Ios { 3 } else { 2 };
                let (mut channel, trust) = connect_fake_mobile(
                    port,
                    pairing,
                    "Scoped note source",
                    Some("12345678901234567890"),
                    None,
                )
                .await;
                let mut capabilities = mobile_capabilities(
                    &trust,
                    platform,
                    if platform == PeerPlatform::Ios {
                        vec![1, 3]
                    } else {
                        vec![2]
                    },
                    None,
                );
                capabilities.scoped_daily_note_versions = versions.clone();
                channel
                    .send(&DirectMessage::Hello(Unlabeled::from(capabilities.clone())))
                    .await
                    .unwrap();
                let wire = channel.receive_plaintext_for_test().await.unwrap();
                let DirectMessage::Hello(Unlabeled { value: cli }) =
                    serde_json::from_slice(&wire).unwrap()
                else {
                    panic!("expected CLI hello");
                };
                cases.push(json!({
                    "installationId": cli.installation_id,
                    "trustedPlatform": null,
                    "peer": capabilities,
                    "wire": String::from_utf8(wire).unwrap(),
                }));
                let expected = versions
                    .as_ref()
                    .is_some_and(|v| v.contains(&1))
                    .then(|| vec![1]);
                assert_eq!(cli.scoped_daily_note_versions, expected);
                if expected.is_none() {
                    let encoded = serde_json::to_value(&cli).unwrap();
                    assert!(encoded.get("scopedDailyNoteVersions").is_none());
                    if platform == PeerPlatform::Android {
                        let known = [
                            "protocolVersions",
                            "platform",
                            "installationID",
                            "supportedRawProfiles",
                            "supportsDurableJobs",
                            "supportsCanonicalExtraction",
                            "transfer",
                            "query",
                            "wake",
                        ];
                        assert!(
                            encoded
                                .as_object()
                                .unwrap()
                                .keys()
                                .all(|key| known.contains(&key.as_str()))
                        );
                    }
                }
                if platform == PeerPlatform::Android {
                    channel
                        .send_v2(&v2::Envelope::new(v2::Message::SourceHello(
                            android_source_hello(&trust),
                        )))
                        .await
                        .unwrap();
                }
            };
            let (paired, ()) = tokio::join!(pair, peer);
            paired.unwrap();
        }
    }
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_CLI_HELLO_ENCRYPTED_ORACLE") {
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .unwrap();
        serde_json::to_writer(file, &cases).unwrap();
    }
}

#[tokio::test]
#[allow(clippy::too_many_lines)]
async fn public_ios_file_export_negotiates_and_returns_a_truthful_missing_note_skip() {
    check_ios_scoped_note_export(None).await;
}

#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_legacy_resume_preserves_marker_and_cached_receipt() {
    let launches = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let mut runner = private_direct_test_runner();
    runner.events = Some(TestRunnerEvents {
        launches: Arc::clone(&launches),
        idle_after_chunk: Arc::new(tokio::sync::Notify::new()),
        require_partial: false,
    });
    check_ios_scoped_note_export(Some((runner, Arc::clone(&launches)))).await;
    assert_eq!(launches.load(std::sync::atomic::Ordering::Relaxed), 3);
}

async fn check_ios_scoped_note_export(
    private: Option<(PrivateAndroidRunner, Arc<std::sync::atomic::AtomicUsize>)>,
) {
    check_ios_scoped_note_case(private, None).await;
}

#[allow(clippy::too_many_lines)]
async fn check_ios_scoped_note_case(
    private: Option<(PrivateAndroidRunner, Arc<std::sync::atomic::AtomicUsize>)>,
    observed: Option<bool>,
) {
    use healthmd_protocol::{
        models as ios,
        notes::ScopedDailyNotePolicy,
        transfer::{encode_binary_chunk, request_fingerprint, sha256_hex},
    };
    let temporary = TempDir::new().unwrap();
    let client = test_client(&temporary);
    let (client, launches) = if let Some((runner, launches)) = private {
        (client.with_private_legacy_recovery(runner), Some(launches))
    } else {
        (client, None)
    };
    let trust = pair_fake_ios(&client).await;
    let destination = temporary.path().join("vault");
    fs::create_dir(&destination).unwrap();
    let existing_note = observed == Some(true);
    let note_path = "Daily/2026-07-23.md";
    if existing_note {
        fs::create_dir(destination.join("Daily")).unwrap();
        fs::write(
            destination.join(note_path),
            crate::test_support::personal_journal(),
        )
        .unwrap();
    }
    let request = ios::ExportRequest {
        protocol_version: 1,
        job_id: SwiftUuid(Uuid::new_v4()),
        created_at: Utc::now().with_nanosecond(0).unwrap(),
        date_selection: ios::DateSelection::Exact(ios::ExactDateSelection {
            start: "2026-07-23".into(),
            end: "2026-07-23".into(),
        }),
        settings_policy: ios::SettingsPolicy::CurrentIphoneSettings,
        profile_reference: None,
        response_mode: ios::ResponseMode::WriteFiles,
        raw_profile: None,
        canonical_selection: None,
        destination: Some(ios::ExportDestination {
            root_path: destination.to_string_lossy().into(),
        }),
    };
    let job_id = request.job_id.0;
    if let Some(launches) = &launches {
        let jobs = JobStore::new(client.layout.clone()).unwrap();
        let mut record = JobRecord::new(request.clone());
        record.peer_binding = Some(PeerBinding {
            source_installation_id: trust.installation_id,
            destination_installation_id: client.identity.installation_id,
        });
        record.state = JobState::Paused;
        jobs.save(&record).unwrap();
        jobs.request_cancellation(job_id).unwrap();
        let refused = SYNTHETIC_RESUME_LISTENER
            .scope(
                std::cell::RefCell::new(None),
                client.resume_files(
                    job_id,
                    Some(trust.installation_id.0),
                    0,
                    Duration::from_secs(5),
                ),
            )
            .await;
        assert!(matches!(refused, Err(ClientError::JobNotResumable(id, _)) if id == job_id));
        assert_eq!(launches.load(std::sync::atomic::Ordering::Relaxed), 0);
        assert_eq!(jobs.load(job_id).unwrap(), record);
        assert!(jobs.cancellation_requested(job_id));
        jobs.clear_cancellation_request(job_id);

        let mut raw = request.clone();
        raw.job_id = SwiftUuid(Uuid::new_v4());
        raw.response_mode = ResponseMode::RawJson;
        raw.raw_profile = Some(RawProfile::CanonicalSourceRecordsV1);
        raw.destination = None;
        let mut raw_record = JobRecord::new(raw);
        raw_record.state = JobState::Paused;
        raw_record.peer_binding = record.peer_binding;
        let raw_id = raw_record.request.job_id.0;
        jobs.save(&raw_record).unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let paused = SYNTHETIC_RESUME_LISTENER
            .scope(
                std::cell::RefCell::new(Some(listener)),
                client.resume_raw(
                    raw_id,
                    Some(trust.installation_id.0),
                    port,
                    Duration::from_millis(50),
                ),
            )
            .await;
        assert!(matches!(paused, Err(ClientError::ExportPaused(id)) if id == raw_id));
        assert_eq!(jobs.load(raw_id).unwrap().state, JobState::Paused);
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let session_timeout = Duration::from_secs(5);
    #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
    let session_timeout = if super::v1_session_shadow::SESSION_SHADOW
        .try_with(|_| ())
        .is_ok()
        || observed.is_some()
    {
        Duration::from_secs(45)
    } else {
        session_timeout
    };
    let export = SYNTHETIC_RESUME_LISTENER.scope(std::cell::RefCell::new(Some(listener)), async {
        if launches.is_some() {
            client
                .resume_files(job_id, Some(trust.installation_id.0), port, session_timeout)
                .await
        } else {
            client
                .export_files(
                    request.clone(),
                    Some(trust.installation_id.0),
                    port,
                    session_timeout,
                )
                .await
        }
    });
    let peer = async {
        let (mut channel, reconnect) =
            connect_fake_mobile(port, 1, &trust.display_name, None, Some(&trust)).await;
        let mut capabilities = mobile_capabilities(&reconnect, PeerPlatform::Ios, vec![1, 3], None);
        capabilities.scoped_daily_note_versions = Some(vec![1]);
        if observed.is_some() {
            capabilities.export_history_observation_versions = Some(vec![1]);
        }
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(capabilities)))
            .await
            .unwrap();
        let cli = receive_cli_hello(&mut channel).await;
        assert_eq!(cli.scoped_daily_note_versions, Some(vec![1]));
        if observed.is_some() {
            assert_eq!(cli.export_history_observation_versions, Some(vec![1]));
        }
        // The sealed observers verify the package before Rust sends this request.
        let request_timeout = Duration::from_secs(5);
        #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
        let request_timeout = if v3_query_shadow::TRANSFER_SHADOW.try_with(|_| ()).is_ok()
            || v3_query_shadow::EXPORT_WIRE_SHADOW.try_with(|_| ()).is_ok()
        {
            Duration::from_secs(35)
        } else {
            request_timeout
        };
        let DirectMessage::ExportRequest(Unlabeled { value: received }) =
            receive_message(&mut channel, request_timeout)
                .await
                .unwrap()
        else {
            panic!("expected export request")
        };
        assert_eq!(received, request);
        let binding = ios::PeerBinding {
            source_installation_id: reconnect.installation_id,
            destination_installation_id: cli.installation_id,
        };
        let mut accepted = ios::ExportAccepted {
            job_id: request.job_id,
            accepted_at: request.created_at,
            peer_binding: binding.clone(),
            resolved_date_identifiers: vec!["2026-07-23".into()],
            source_device_name: "Synthetic iPhone".into(),
            source_time_zone_identifier: "UTC".into(),
            resolved_canonical_selection: None,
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
        if observed.is_some() {
            let fixture: serde_json::Value = serde_json::from_str(include_str!(
                "../tests/fixtures/export-history-direct-job-v1.json"
            ))
            .unwrap();
            accepted.resolved_canonical_selection =
                serde_json::from_value(fixture["accepted"]["resolvedCanonicalSelection"].clone())
                    .unwrap();
            let mut history = fixture["accepted"]["historyObservation"].clone();
            history["operation_id"] = json!(job_id);
            history["source_installation_id"] =
                json!(session.peer_binding.source_installation_id.0);
            history["destination_installation_id"] =
                json!(session.peer_binding.destination_installation_id.0);
            history["request_binding_sha256"] = json!(session.request_fingerprint.sha256);
            history["time_zone_identifier"] = json!("UTC");
            history["requested_start"] = json!("2026-07-23T00:00:00.000000000Z");
            history["requested_end"] = json!("2026-07-23T00:00:00.000000000Z");
            history["all_available"] = json!(false);
            accepted.history_observation = Some(serde_json::from_value(history).unwrap());
        }
        let data = crate::test_support::scoped_note_patch(false).into_bytes();
        let digest = sha256_hex(&data);
        let file_id = SwiftUuid(Uuid::new_v4());
        let manifest = ios::FileManifest {
            job_id: request.job_id,
            file_id,
            relative_path: note_path.into(),
            byte_count: i64::try_from(data.len()).unwrap(),
            sha256: digest.clone(),
            write_mode: ios::FileWriteMode::MergeMarkdownPreservingPreamble,
            scoped_note_policy: Some(ScopedDailyNotePolicy {
                version: 1,
                record_profile: "apple-v11".into(),
                owner_date: "2026-07-23".into(),
                calendar_timezone: "UTC".into(),
                create_if_missing: false,
                inject_sections: true,
            }),
        };
        let transfer_id = SwiftUuid(Uuid::new_v4());
        let partition = ios::TransferPartition {
            index: 0,
            transfer_id,
            source_dates: vec![file_id.0.to_string()],
            byte_count: manifest.byte_count,
            chunk_count: 1,
            sha256: digest.clone(),
            previous_sha256: None,
            item_segment: Some(ios::TransferItemSegment {
                item_id: file_id.0.to_string(),
                offset: 0,
                item_byte_count: manifest.byte_count,
                is_final_segment: true,
            }),
        };
        for message in [
            DirectMessage::ExportAccepted(Unlabeled::from(accepted)),
            DirectMessage::TransferSession(Unlabeled::from(session.clone())),
            DirectMessage::FileManifest(Unlabeled::from(manifest)),
            DirectMessage::TransferOpen(Unlabeled::from(ios::TransferOpen {
                session: session.clone(),
                partition,
            })),
        ] {
            channel.send(&message).await.unwrap();
        }
        assert!(matches!(
            receive_message(&mut channel, session_timeout)
                .await
                .unwrap(),
            DirectMessage::TransferDisposition(_)
        ));
        let chunk = ios::TransferChunk {
            transfer_id,
            sequence: 1,
            data: data.clone(),
            sha256: digest.clone(),
        };
        channel
            .send_binary_transfer_frame(&encode_binary_chunk(&chunk).unwrap())
            .await
            .unwrap();
        assert!(matches!(
            receive_message(&mut channel, Duration::from_secs(5))
                .await
                .unwrap(),
            DirectMessage::TransferChunkAcknowledgement(_)
        ));
        channel
            .send(&DirectMessage::TransferPartitionComplete(Unlabeled::from(
                ios::TransferPartitionComplete {
                    session_id: session.session_id,
                    job_id: request.job_id,
                    partition_index: 0,
                    transfer_id,
                    partition_sha256: digest.clone(),
                },
            )))
            .await
            .unwrap();
        assert!(matches!(
            receive_message(&mut channel, Duration::from_secs(5))
                .await
                .unwrap(),
            DirectMessage::TransferPartitionAcknowledgement(_)
        ));
        channel
            .send(&DirectMessage::TransferFinalize(Unlabeled::from(
                ios::TransferFinalize {
                    session_id: session.session_id,
                    job_id: request.job_id,
                    request_fingerprint: session.request_fingerprint.clone(),
                    total_partitions: 1,
                    total_bytes: i64::try_from(data.len()).unwrap(),
                    final_partition_sha256: Some(digest),
                    outcome: Some(ios::ExportOutcome {
                        status: "success".into(),
                        success_count: 1,
                        total_count: 1,
                        failed_date_identifiers: vec![],
                    }),
                },
            )))
            .await
            .unwrap();
        let DirectMessage::TransferFinalAcknowledgement(Unlabeled { value: ack }) =
            receive_message(&mut channel, session_timeout)
                .await
                .unwrap()
        else {
            panic!("expected final acknowledgement")
        };
        assert!(ack.accepted);
        let jobs = JobStore::new(client.layout.clone()).unwrap();
        let artifact = jobs.load(job_id).unwrap().response_artifact.unwrap();
        let durable = fs::read(
            client
                .layout
                .response_spools_dir()
                .join(job_id.to_string())
                .join(artifact.relative_path),
        )
        .unwrap();
        assert_eq!(
            ack.response_byte_count,
            Some(i64::try_from(durable.len()).unwrap())
        );
        assert_eq!(
            ack.response_sha256.as_deref(),
            Some(sha256_hex(&durable).as_str())
        );
        channel
            .send(&DirectMessage::CompletionConfirmed(ios::JobIdPayload {
                job_id: request.job_id,
            }))
            .await
            .unwrap();
    };
    let (result, ()) = tokio::join!(export, peer);
    let receipt = result.unwrap().receipt;
    assert_eq!(receipt.payload.files_written, i64::from(existing_note));
    assert_eq!(
        receipt.payload.relative_paths,
        if existing_note {
            vec![note_path]
        } else {
            vec![]
        }
    );
    assert_eq!(
        receipt.payload.skipped_relative_paths,
        if existing_note {
            vec![]
        } else {
            vec![note_path]
        }
    );
    assert_eq!(destination.join("Daily").exists(), existing_note);
    if observed.is_some() {
        let sidecar = receipt.payload.history_sidecar.as_ref().unwrap();
        let published = fs::read(destination.join(&sidecar.relative_path)).unwrap();
        assert_eq!(sidecar.sha256, sha256_hex(&published));
        assert_eq!(sidecar.byte_count, i64::try_from(published.len()).unwrap());
        let retained = fs::read(
            receipt
                .response_path
                .with_file_name("file-history-receipt.json"),
        )
        .unwrap();
        assert_eq!(retained, published);
        let parsed: healthmd_protocol::history::ExportHistoryFileReceipt =
            serde_json::from_slice(&published).unwrap();
        assert_eq!(parsed.artifacts().len(), usize::from(existing_note));
        if let Some(committed) = parsed.artifacts().first() {
            let bytes = fs::read(destination.join(note_path)).unwrap();
            assert_eq!(committed.committed_sha256, sha256_hex(&bytes));
            assert_ne!(committed.generated_sha256, committed.committed_sha256);
        }
    }
    if launches.is_some() {
        let cached = SYNTHETIC_RESUME_LISTENER
            .scope(
                std::cell::RefCell::new(None),
                client.resume_files(job_id, Some(trust.installation_id.0), 0, Duration::ZERO),
            )
            .await
            .unwrap();
        assert_eq!(cached.receipt.payload, receipt.payload);
    }
}

#[tokio::test]
async fn public_android_file_export_negotiates_and_returns_a_truthful_missing_note_skip() {
    use crate::test_support::NoteCase;
    Box::pin(check_android_scoped_note_precommit(
        NoteCase::SkipMissing,
        ScopedNoteTestRoute::Native,
        false,
    ))
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an immutable installed TypeScript preview, trusted manifest pin and a synthetic Android peer"]
async fn synthetic_installed_android_scoped_note_precommit_and_skip_replay() {
    use crate::test_support::NoteCase;

    assert!(std::env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").is_some());
    for (case, refuse) in [
        (NoteCase::SkipMissing, false),
        (NoteCase::CreateMissing, false),
        (NoteCase::Existing, false),
        (NoteCase::CreateMissing, true),
    ] {
        Box::pin(check_android_scoped_note_precommit(
            case,
            ScopedNoteTestRoute::Private,
            refuse,
        ))
        .await;
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an immutable installed TypeScript preview and a synthetic Android peer"]
async fn synthetic_native_android_scoped_note_verifies_comparison_and_native_fallback() {
    use crate::test_support::NoteCase;

    for (case, crossed) in [
        (NoteCase::SkipMissing, false),
        (NoteCase::CreateMissing, false),
        (NoteCase::Existing, false),
        (NoteCase::CreateMissing, true),
    ] {
        Box::pin(check_android_scoped_note_precommit(
            case,
            ScopedNoteTestRoute::NativeCompared { crossed },
            false,
        ))
        .await;
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed TypeScript preview and a synthetic Android peer"]
async fn synthetic_android_private_resume_requires_the_exact_locked_record() {
    for crossed in [false, true] {
        Box::pin(check_android_scoped_note_precommit(
            crate::test_support::NoteCase::CreateMissing,
            ScopedNoteTestRoute::PrivateResume { crossed },
            true,
        ))
        .await;
    }
}

#[derive(Clone, Copy)]
enum ScopedNoteTestRoute {
    Native,
    #[cfg(unix)]
    Private,
    #[cfg(unix)]
    PrivateResume {
        crossed: bool,
    },
    #[cfg(unix)]
    NativeCompared {
        crossed: bool,
    },
}

#[allow(clippy::too_many_lines)]
async fn check_android_scoped_note_precommit(
    case: crate::test_support::NoteCase,
    route: ScopedNoteTestRoute,
    exercise_refusal: bool,
) {
    use super::android_runner::{
        SYNTHETIC_ACCEPTED_GENERATED_COMPARISONS, SYNTHETIC_ACCEPTED_SCOPED_STAGES,
        SYNTHETIC_CROSSED_SCOPED_STAGE, SYNTHETIC_FINALIZATION_INVENTORY_READS,
        SYNTHETIC_GENERATED_COMMIT_COUNTS,
    };
    use crate::test_support::NoteCase;
    use healthmd_protocol::{notes::ScopedDailyNotePolicy, transfer::sha256_hex};
    use std::cell::Cell;
    const NOTE: &str = "Daily/2026-07-23.md";
    #[cfg(unix)]
    let (private, native_comparison, cross_native) = match route {
        ScopedNoteTestRoute::Native => (false, false, false),
        ScopedNoteTestRoute::Private | ScopedNoteTestRoute::PrivateResume { .. } => {
            (true, false, false)
        }
        ScopedNoteTestRoute::NativeCompared { crossed } => (false, true, crossed),
    };
    #[cfg(not(unix))]
    let (private, native_comparison, cross_native) = match route {
        ScopedNoteTestRoute::Native => (false, false, false),
    };
    let observes = private || native_comparison;
    let skipped = case == NoteCase::SkipMissing;
    let temporary = TempDir::new().unwrap();
    let credentials = MemoryCredentials::default();
    let pairing_client = test_client_with_credentials(&temporary, credentials.clone());
    let trust = pair_fake_android(&pairing_client).await;
    let owner = pairing_client.identity.installation_id;
    let layout = pairing_client.layout.clone();
    drop(pairing_client);
    let destination = temporary.path().join("vault");
    fs::create_dir(&destination).unwrap();
    let note = destination.join(NOTE);
    let original = if case == NoteCase::Existing {
        crate::test_support::personal_journal()
    } else {
        String::new()
    };
    if case == NoteCase::Existing {
        fs::create_dir(note.parent().unwrap()).unwrap();
        fs::write(&note, &original).unwrap();
    }
    let policy = ScopedDailyNotePolicy {
        version: 1,
        record_profile: "android-sleep-v6".into(),
        owner_date: "2026-07-23".into(),
        calendar_timezone: "UTC".into(),
        create_if_missing: case == NoteCase::CreateMissing,
        inject_sections: case != NoteCase::Existing,
    };
    let mut patch = crate::test_support::scoped_note_patch(true);
    if !policy.inject_sections {
        patch.truncate(patch.find("## Activity").unwrap());
    }
    let rendered =
        crate::markdown::merge_personal_note_for_policy(&original, &patch, &policy).unwrap();
    let now = Utc::now().with_nanosecond(0).unwrap();
    let request = v2::ExportRequest {
        job_id: Uuid::new_v4(),
        created_at: now,
        expires_at: now + chrono::Duration::days(7),
        source_installation_id: trust.installation_id.0,
        date_selection: v2::DateSelection::Exact {
            start_date: "2026-07-23".into(),
            end_date: "2026-07-23".into(),
        },
        product: v2::ExportProduct::GeneratedFilesV1 {
            settings_policy: v2::SettingsPolicy::SavedDeviceSettings,
            profile_reference: None,
        },
        destination: Some(v2::DestinationBinding {
            binding_sha256: GeneratedDestination::open(&destination)
                .unwrap()
                .binding_sha256()
                .unwrap(),
            display_name: "Synthetic vault".into(),
        }),
    };
    let binding = v2::PeerBinding {
        source_installation_id: trust.installation_id.0,
        destination_installation_id: owner.0,
    };
    let accepted = v2::ExportAccepted {
        job_id: request.job_id,
        accepted_at: now,
        peer_binding: binding.clone(),
        product_id: v2::ProductId::GeneratedFilesV1,
        resolved_range: v2::ResolvedRange {
            start_date: "2026-07-23".into(),
            end_date: "2026-07-23".into(),
            time_zone_id: "UTC".into(),
        },
        provider_id: None,
        settings_snapshot_sha256: Some("2".repeat(64)),
        request_fingerprint: v2::request_fingerprint(&request).unwrap(),
    };
    let session = v2::TransferSession {
        session_id: Uuid::new_v4(),
        job_id: request.job_id,
        request_fingerprint: v2::request_fingerprint(&request).unwrap(),
        peer_binding: binding,
        partition_target_bytes: 48 * 1024 * 1024,
        created_at: now,
    };
    let data = patch.into_bytes();
    let digest = sha256_hex(&data);
    let artifact_id = Uuid::new_v4();
    let manifest = v2::ArtifactManifest {
        job_id: request.job_id,
        artifact_id,
        kind: v2::ArtifactKind::GeneratedFile,
        schema: v2::ArtifactSchema {
            id: "healthmd.generated-files".into(),
            major: 1,
        },
        media_type: "text/markdown; charset=utf-8".into(),
        byte_count: u64::try_from(data.len()).unwrap(),
        sha256: digest.clone(),
        logical_checksum_sha256: None,
        relative_path: Some(NOTE.into()),
        write_mode: Some(v2::FileWriteMode::MergeMarkdownPreservingPreamble),
        scoped_note_policy: Some(policy),
        snapshot_status: None,
        provider_id: None,
    };
    let transfer_id = Uuid::new_v4();
    let partition = v2::TransferPartition {
        index: 0,
        transfer_id,
        artifact_id,
        artifact_offset: 0,
        byte_count: manifest.byte_count,
        chunk_count: 1,
        sha256: digest.clone(),
        previous_sha256: None,
    };
    let finalize = v2::Envelope::new(v2::Message::TransferFinalize(v2::TransferFinalize {
        session_id: session.session_id,
        job_id: request.job_id,
        request_fingerprint: session.request_fingerprint.clone(),
        total_partitions: 1,
        total_bytes: u64::try_from(data.len()).unwrap(),
        final_partition_sha256: Some(digest),
    }));
    let spool = layout
        .v2_artifact_spools_dir()
        .join(request.job_id.to_string());
    let stage = spool.join(format!("commit-{artifact_id}.stage"));
    let source = spool.join(format!("artifact-{artifact_id}.bin"));
    let journal_path = spool.join("receiver-journal.json");
    let receipt_path = layout
        .v2_response_spools_dir()
        .join(request.job_id.to_string())
        .join("file-receipt.json");

    struct RetainedStage {
        job: V2JobRecord,
        journal: Vec<u8>,
        stage: fs::Metadata,
        source: fs::Metadata,
    }
    let mut retained: Option<RetainedStage> = None;
    for refuse in [exercise_refusal, false]
        .into_iter()
        .take(1 + usize::from(exercise_refusal))
    {
        let client = test_client_with_credentials(&temporary, credentials.clone());
        let client = match route {
            ScopedNoteTestRoute::Native => client,
            #[cfg(unix)]
            ScopedNoteTestRoute::Private | ScopedNoteTestRoute::PrivateResume { .. } => {
                client.with_private_android_runner(private_direct_test_runner())
            }
            #[cfg(unix)]
            ScopedNoteTestRoute::NativeCompared { .. } => client
                .with_native_android_scoped_note_comparison(private_direct_test_runner(), |_| {}),
        };
        assert_eq!(client.identity.installation_id, owner);
        let retry = retained.is_some();
        if let Some(held) = &retained {
            assert_eq!(client.v2_job_record(request.job_id).unwrap(), held.job);
            assert_eq!(fs::read(&journal_path).unwrap(), held.journal);
        }
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let limit = Duration::from_secs(if observes { 30 } else { 5 });
        #[cfg(unix)]
        let private_retry = match (route, &retained) {
            (ScopedNoteTestRoute::PrivateResume { crossed }, Some(held)) => {
                let mut expected = held.job.clone();
                if crossed {
                    expected.message = Some("Synthetic stale record".into());
                }
                Some((expected, crossed))
            }
            _ => None,
        };
        let export = Box::pin(SYNTHETIC_RESUME_LISTENER.scope(
            std::cell::RefCell::new(Some(listener)),
            async {
                #[cfg(unix)]
                if let Some((expected, _)) = &private_retry {
                    return client
                        .resume_android_with_private_transfer(
                            &private_direct_test_runner(),
                            expected,
                            Some(trust.installation_id.0),
                            port,
                            limit,
                            || {},
                        )
                        .await;
                }
                if retry {
                    client
                        .resume_android(request.job_id, Some(trust.installation_id.0), port, limit)
                        .await
                } else {
                    client
                        .export_android(
                            request.clone(),
                            Some(destination.clone()),
                            Some(trust.installation_id.0),
                            port,
                            limit,
                        )
                        .await
                }
            },
        ));
        let peer = Box::pin(async {
            let (mut channel, reconnect) =
                connect_fake_mobile(port, 2, &trust.display_name, None, Some(&trust)).await;
            let mut capabilities =
                mobile_capabilities(&reconnect, PeerPlatform::Android, vec![2], None);
            capabilities.scoped_daily_note_versions = Some(vec![1]);
            channel
                .send(&DirectMessage::Hello(Unlabeled::from(capabilities)))
                .await
                .unwrap();
            let cli = receive_cli_hello(&mut channel).await;
            assert_eq!(cli.installation_id, owner);
            assert_eq!(cli.scoped_daily_note_versions, Some(vec![1]));
            let mut source_hello = android_source_hello(&reconnect);
            source_hello.products.push(v2::ProductCapability {
                product_id: v2::ProductId::GeneratedFilesV1,
                artifact_schema: v2::ArtifactSchema {
                    id: "healthmd.generated-files".into(),
                    major: 1,
                },
                formats: vec![v2::ArtifactFormat::Markdown],
                providers: vec![],
                settings_policies: vec![v2::SettingsPolicy::SavedDeviceSettings],
                supports_resume: true,
            });
            channel
                .send_v2(&v2::Envelope::new(v2::Message::SourceHello(source_hello)))
                .await
                .unwrap();
            let v2::Message::ExportRequest(received) = channel.receive_v2().await.unwrap().message
            else {
                panic!("expected export request")
            };
            assert_eq!(received, request);
            open_android_raw_session(&mut channel, &accepted, &session, &manifest).await;
            offer_android_raw_partition(
                &mut channel,
                &session,
                &partition,
                if retry {
                    v2::TransferDispositionKind::AlreadyCommitted
                } else {
                    v2::TransferDispositionKind::Needed
                },
            )
            .await;
            if !retry {
                send_android_raw_partition_chunks(&mut channel, &session, &partition, &data).await;
            }
            channel.send_v2(&finalize).await.unwrap();
            if refuse {
                assert!(matches!(
                    channel.receive_v2_payload().await,
                    Err(ClientError::Connection(_))
                ));
                return;
            }
            let v2::Message::TransferFinalAcknowledgement(ack) =
                channel.receive_v2().await.unwrap().message
            else {
                panic!("expected final acknowledgement");
            };
            assert!(ack.accepted);
            if let Some(held) = &retained {
                assert_unchanged_android_resume_artifact(&stage, rendered.as_bytes(), &held.stage);
                assert_unchanged_android_resume_artifact(&source, &data, &held.source);
            }
            let saved = client.v2_job_record(request.job_id).unwrap();
            assert_eq!(saved.state, JobState::AwaitingPeerAcknowledgement);
            let published = saved.response_artifact.unwrap();
            assert_eq!(ack.response_byte_count, Some(published.byte_count));
            assert_eq!(
                ack.response_sha256.as_deref(),
                Some(published.sha256.as_str())
            );
            if observes {
                let installed = (!skipped).then(|| fs::symlink_metadata(&note).unwrap());
                channel.send_v2(&finalize).await.unwrap();
                assert_eq!(
                    channel.receive_v2().await.unwrap().message,
                    v2::Message::TransferFinalAcknowledgement(ack)
                );
                if let Some(installed) = installed {
                    assert_unchanged_android_resume_artifact(
                        &note,
                        rendered.as_bytes(),
                        &installed,
                    );
                } else {
                    assert!(!destination.join("Daily").exists());
                }
            }
            channel
                .send_v2(&v2::Envelope::new(v2::Message::CompletionConfirmed(
                    v2::JobPayload {
                        job_id: request.job_id,
                    },
                )))
                .await
                .unwrap();
        });
        let journey = Box::pin(async {
            tokio::time::timeout(limit + Duration::from_secs(5), async {
                tokio::join!(export, peer)
            })
            .await
            .expect("bounded synthetic scoped-note transfer")
        });
        let measured = async {
            let result = if refuse || cross_native {
                SYNTHETIC_CROSSED_SCOPED_STAGE
                    .scope(Cell::new(true), async {
                        let result = journey.await;
                        assert!(!SYNTHETIC_CROSSED_SCOPED_STAGE.with(Cell::get));
                        result
                    })
                    .await
            } else {
                journey.await
            };
            let private_transfer = private;
            #[cfg(unix)]
            let private_transfer =
                private_transfer && !private_retry.as_ref().is_some_and(|(_, crossed)| *crossed);
            let compared = private_transfer && !skipped && !refuse;
            assert_eq!(
                SYNTHETIC_ACCEPTED_SCOPED_STAGES.with(Cell::get),
                usize::from(compared || native_comparison && !skipped && !cross_native)
            );
            assert_eq!(
                SYNTHETIC_ACCEPTED_GENERATED_COMPARISONS.with(Cell::get),
                if compared { 2 } else { 0 }
            );
            assert_eq!(
                SYNTHETIC_GENERATED_COMMIT_COUNTS.with(Cell::get),
                if compared { (1, 1) } else { (0, 0) }
            );
            let inventory_reads = if private_transfer {
                if refuse { 1 } else { 2 }
            } else {
                0
            };
            assert_eq!(
                SYNTHETIC_FINALIZATION_INVENTORY_READS.with(Cell::get),
                inventory_reads
            );
            result
        };
        let (result, ()) = Box::pin(SYNTHETIC_ACCEPTED_SCOPED_STAGES.scope(
            Cell::new(0),
            SYNTHETIC_FINALIZATION_INVENTORY_READS.scope(
                Cell::new(0),
                SYNTHETIC_GENERATED_COMMIT_COUNTS.scope(
                    Cell::new((0, 0)),
                    SYNTHETIC_ACCEPTED_GENERATED_COMPARISONS.scope(Cell::new(0), measured),
                ),
            ),
        ))
        .await;
        if refuse {
            assert!(matches!(result, Err(ClientError::ExportPaused(id)) if id == request.job_id));
            let held = client.v2_job_record(request.job_id).unwrap();
            assert_eq!(held.state, JobState::Paused);
            assert_eq!(held.committed_partitions, 1);
            assert_eq!(held.committed_bytes, manifest.byte_count);
            assert!(held.response_artifact.is_none() && !receipt_path.exists());
            assert!(!destination.join("Daily").exists());
            let journal = fs::read(&journal_path).unwrap();
            let decoded: serde_json::Value = serde_json::from_slice(&journal).unwrap();
            let plans = decoded["commit_plans"].as_object().unwrap();
            assert_eq!(plans.len(), 1);
            let plan = &plans[&artifact_id.to_string()];
            assert_eq!(plan["committed"], false);
            assert_eq!(plan["after_sha256"], sha256_hex(rendered.as_bytes()));
            assert_eq!(fs::read(&stage).unwrap(), rendered.as_bytes());
            assert_eq!(fs::read(&source).unwrap(), data);
            retained = Some(RetainedStage {
                job: held,
                journal,
                stage: fs::symlink_metadata(&stage).unwrap(),
                source: fs::symlink_metadata(&source).unwrap(),
            });
            continue;
        }
        assert_eq!(
            client.v2_job_record(request.job_id).unwrap().state,
            JobState::Completed
        );
        let receipt = result.unwrap().receipt;
        assert!(!spool.exists());
        let value: serde_json::Value =
            serde_json::from_slice(&fs::read(receipt.path).unwrap()).unwrap();
        if skipped {
            assert_eq!(value["files_written"], 0);
            assert_eq!(value["relative_paths"], json!([]));
            assert_eq!(value["skipped_relative_paths"], json!([NOTE]));
            assert!(!destination.join("Daily").exists());
        } else {
            assert_eq!(value["files_written"], 1);
            assert_eq!(value["relative_paths"], json!([NOTE]));
            assert!(value.get("skipped_relative_paths").is_none());
            assert_eq!(fs::read(&note).unwrap(), rendered.as_bytes());
        }
    }
}

async fn open_android_raw_session(
    channel: &mut SecureChannel,
    accepted: &v2::ExportAccepted,
    session: &v2::TransferSession,
    manifest: &v2::ArtifactManifest,
) {
    for message in [
        v2::Message::ExportAccepted(accepted.clone()),
        v2::Message::TransferSession(session.clone()),
        v2::Message::ArtifactManifest(manifest.clone()),
    ] {
        channel.send_v2(&v2::Envelope::new(message)).await.unwrap();
    }
}

async fn offer_android_raw_partition(
    channel: &mut SecureChannel,
    session: &v2::TransferSession,
    partition: &v2::TransferPartition,
    disposition: v2::TransferDispositionKind,
) {
    channel
        .send_v2(&v2::Envelope::new(v2::Message::TransferOpen(
            v2::TransferOpen {
                session: session.clone(),
                partition: partition.clone(),
            },
        )))
        .await
        .unwrap();
    assert_eq!(
        channel.receive_v2().await.unwrap().message,
        v2::Message::TransferDisposition(v2::TransferDisposition {
            session_id: session.session_id,
            job_id: session.job_id,
            partition_index: partition.index,
            partition_sha256: partition.sha256.clone(),
            disposition,
            message: None,
        })
    );
}

const SYNTHETIC_RAW_CHUNK_BYTES: usize = healthmd_protocol::TRANSFER_FRAME_BYTES;

async fn write_android_raw_chunk(
    channel: &mut SecureChannel,
    transfer_id: Uuid,
    sequence: u32,
    bytes: &[u8],
) -> v2::Message {
    let sha256 = healthmd_protocol::transfer::sha256_hex(bytes);
    let chunk = healthmd_protocol::models::TransferChunk {
        transfer_id: SwiftUuid(transfer_id),
        sequence: i64::from(sequence),
        data: bytes.to_vec(),
        sha256: sha256.clone(),
    };
    let frame = healthmd_protocol::transfer::encode_binary_chunk(&chunk).unwrap();
    channel.send_binary_transfer_frame(&frame).await.unwrap();
    v2::Message::TransferChunkAcknowledgement(v2::TransferChunkAcknowledgement {
        transfer_id,
        sequence,
        accepted: true,
        sha256,
        message: None,
    })
}

async fn send_android_raw_partition_through_completion(
    channel: &mut SecureChannel,
    session: &v2::TransferSession,
    partition: &v2::TransferPartition,
    bytes: &[u8],
) {
    assert_eq!(
        partition.chunk_count as usize,
        bytes.len().div_ceil(SYNTHETIC_RAW_CHUNK_BYTES)
    );
    for (index, bytes) in bytes.chunks(SYNTHETIC_RAW_CHUNK_BYTES).enumerate() {
        let sequence = u32::try_from(index + 1).unwrap();
        let expected =
            write_android_raw_chunk(channel, partition.transfer_id, sequence, bytes).await;
        assert_eq!(channel.receive_v2().await.unwrap().message, expected);
    }
    channel
        .send_v2(&v2::Envelope::new(v2::Message::TransferPartitionComplete(
            v2::TransferPartitionComplete {
                session_id: session.session_id,
                job_id: session.job_id,
                partition_index: partition.index,
                transfer_id: partition.transfer_id,
                partition_sha256: partition.sha256.clone(),
            },
        )))
        .await
        .unwrap();
}

async fn send_android_raw_partition_chunks(
    channel: &mut SecureChannel,
    session: &v2::TransferSession,
    partition: &v2::TransferPartition,
    bytes: &[u8],
) {
    send_android_raw_partition_through_completion(channel, session, partition, bytes).await;
    assert_eq!(
        channel.receive_v2().await.unwrap().message,
        v2::Message::TransferPartitionAcknowledgement(v2::TransferPartitionAcknowledgement {
            session_id: session.session_id,
            job_id: session.job_id,
            partition_index: partition.index,
            transfer_id: partition.transfer_id,
            partition_sha256: partition.sha256.clone(),
            accepted: true,
            message: None,
        })
    );
}

#[derive(serde::Deserialize)]
struct PausedAndroidRawJournal {
    version: u16,
    request: v2::ExportRequest,
    accepted: v2::ExportAccepted,
    session: v2::TransferSession,
    manifests: std::collections::BTreeMap<Uuid, v2::ArtifactManifest>,
    committed_partitions: Vec<v2::TransferPartition>,
}

// This capability exists only in the closed synthetic owner. No caller supplies the root, job,
// partition, request, or seal to the installed preview's eventual zero-argument methods.
struct PausedAndroidRawSeal {
    layout_root: std::path::PathBuf,
    owner: SwiftUuid,
    record: V2JobRecord,
    journal: Vec<u8>,
    partition_sha256: String,
}

fn read_paused_raw_file(path: &std::path::Path, maximum: u64) -> Result<Vec<u8>, ClientError> {
    let info = fs::symlink_metadata(path).map_err(|_| ClientError::InvalidJob)?;
    if !info.is_file() {
        return Err(ClientError::InvalidJob);
    }
    crate::limits::read_bounded(
        path,
        maximum,
        "private paused Android raw file exceeds scope",
    )
    .map_err(|_| ClientError::InvalidJob)
}

fn read_fixed_interrupted_android_raw_job(
    client: &DirectClient<MemoryCredentials>,
    job_id: Uuid,
    format: v2::RawSnapshotFormat,
    committed_bytes: u64,
) -> Result<(serde_json::Value, PausedAndroidRawSeal), ClientError> {
    let record = client.v2_job_record(job_id)?;
    let owner = client.identity.installation_id;
    let v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
        provider_id,
        format: retained_format,
        ..
    } = &record.request.product
    else {
        return Err(ClientError::InvalidJob);
    };
    if record.version != 2
        || record.state != JobState::Paused
        || record.committed_partitions != 1
        || record.committed_bytes != committed_bytes
        || record.response_artifact.is_some()
        || record.failure.is_some()
        || provider_id != "health_connect"
        || *retained_format != format
    {
        return Err(ClientError::InvalidJob);
    }

    let spool = client
        .layout
        .v2_artifact_spools_dir()
        .join(job_id.to_string());
    let journal_bytes = read_paused_raw_file(
        &spool.join("receiver-journal.json"),
        crate::limits::MAXIMUM_DURABLE_JSON_BYTES,
    )?;
    let journal: PausedAndroidRawJournal =
        serde_json::from_slice(&journal_bytes).map_err(|_| ClientError::InvalidJob)?;
    let [partition] = journal.committed_partitions.as_slice() else {
        return Err(ClientError::InvalidJob);
    };
    let manifest = journal
        .manifests
        .get(&partition.artifact_id)
        .ok_or(ClientError::InvalidJob)?;
    let fingerprint =
        v2::request_fingerprint(&record.request).map_err(|_| ClientError::InvalidJob)?;
    if journal.version != 3
        || journal.request != record.request
        || journal.accepted.job_id != job_id
        || journal.session.job_id != job_id
        || record.session_id != Some(journal.session.session_id)
        || record.peer_binding.as_ref() != Some(&journal.session.peer_binding)
        || journal.session.peer_binding != journal.accepted.peer_binding
        || journal.session.peer_binding.destination_installation_id != owner.0
        || journal.session.peer_binding.source_installation_id
            != record.request.source_installation_id
        || journal.accepted.request_fingerprint != fingerprint
        || journal.session.request_fingerprint != fingerprint
    {
        return Err(ClientError::InvalidJob);
    }
    let media_type = match format {
        v2::RawSnapshotFormat::Json => "application/vnd.healthmd.raw-snapshot+json",
        v2::RawSnapshotFormat::Ndjson => "application/x-ndjson",
    };
    if journal.manifests.len() != 1
        || journal.accepted.product_id != record.request.product.product_id()
        || journal.accepted.provider_id.as_deref() != Some(provider_id.as_str())
        || manifest.job_id != job_id
        || manifest.artifact_id != partition.artifact_id
        || manifest.kind != v2::ArtifactKind::RawSnapshot
        || manifest.schema.id != "healthmd.raw-snapshot"
        || manifest.schema.major != 1
        || manifest.provider_id.as_deref() != Some(provider_id.as_str())
        || manifest.media_type != media_type
        || partition.index != 0
        || partition.artifact_offset != 0
        || partition.byte_count != record.committed_bytes
        || partition.chunk_count
            != partition
                .byte_count
                .div_ceil(SYNTHETIC_RAW_CHUNK_BYTES as u64)
        || partition.previous_sha256.is_some()
        || partition.transfer_id.is_nil()
    {
        return Err(ClientError::InvalidJob);
    }
    let bytes = read_paused_raw_file(
        &spool.join("partition-00000000.bin"),
        record.committed_bytes,
    )?;
    if u64::try_from(bytes.len()).ok() != Some(record.committed_bytes)
        || healthmd_protocol::transfer::sha256_hex(&bytes) != partition.sha256
    {
        return Err(ClientError::InvalidJob);
    }

    // The values come from the native record and receiver-written journal, after validation.
    let view = json!({
        "version": 1,
        "stage": record.state,
        "committedPartitions": record.committed_partitions,
        "committedBytes": record.committed_bytes.to_string(),
        "jobRecordVersion": record.version,
        "productId": record.request.product.product_id(),
        "format": format,
        "artifactSchema": manifest.schema.id,
        "artifactSchemaMajor": manifest.schema.major,
    });
    let seal = PausedAndroidRawSeal {
        layout_root: client.layout.root.clone(),
        owner,
        record,
        journal: journal_bytes,
        partition_sha256: partition.sha256.clone(),
    };
    Ok((view, seal))
}

impl PausedAndroidRawSeal {
    fn revalidate(&self, client: &DirectClient<MemoryCredentials>) -> Result<(), ClientError> {
        if client.layout.root != self.layout_root || client.identity.installation_id != self.owner {
            return Err(ClientError::InvalidJob);
        }
        let job_id = self.record.request.job_id;
        let spool = client
            .layout
            .v2_artifact_spools_dir()
            .join(job_id.to_string());
        if read_paused_raw_file(
            &spool.join("receiver-journal.json"),
            crate::limits::MAXIMUM_DURABLE_JSON_BYTES,
        )? != self.journal
        {
            return Err(ClientError::InvalidJob);
        }
        let partition = read_paused_raw_file(
            &spool.join("partition-00000000.bin"),
            self.record.committed_bytes,
        )?;
        if healthmd_protocol::transfer::sha256_hex(&partition) != self.partition_sha256
            || client.v2_job_record(job_id)? != self.record
        {
            return Err(ClientError::InvalidJob);
        }
        Ok(())
    }

    async fn resume(
        &self,
        client: &DirectClient<MemoryCredentials>,
        port: u16,
        planner: Option<&PrivateAndroidRunner>,
        timeout: Duration,
    ) -> Result<AndroidExportResult, ClientError> {
        self.revalidate(client)?;
        if let Some(planner) = planner {
            return client
                .resume_android_with_private_recovery(
                    planner,
                    self.record.request.job_id,
                    Some(self.record.request.source_installation_id),
                    port,
                    timeout,
                )
                .await;
        }
        client
            .resume_android(
                self.record.request.job_id,
                Some(self.record.request.source_installation_id),
                port,
                Duration::from_secs(5),
            )
            .await
    }
}

#[derive(Clone, Copy)]
enum InterruptedAndroidJobAction {
    Resume,
    Cancel,
}

#[derive(Clone, Copy)]
enum RawResumeFixture {
    AllAuthorized,
    Selected,
    Partial,
    KotlinDirectPartial,
    Large,
}

#[derive(Clone, Copy)]
enum RawResumeObservation {
    Confirmed,
    ConfirmedSaturated,
    #[cfg(unix)]
    ConfirmedStorageDenied,
    #[cfg(unix)]
    BeforePublication,
    #[cfg(unix)]
    BeforePublicationSaturated,
    #[cfg(unix)]
    BeforePublicationRefused,
    #[cfg(unix)]
    BeforePublicationStorageDenied,
    #[cfg(unix)]
    BeforePublicationTimeout,
    #[cfg(unix)]
    BeforePublicationCancelled,
}

#[cfg(unix)]
struct RawResumeComparison {
    receiver: tokio::sync::mpsc::Receiver<super::SyntheticRawSnapshotComparison>,
    expected: super::SyntheticRawSnapshotComparison,
    before_publication: bool,
    runs_candidate_before_publication: bool,
    stalled: Option<StalledRawComparison>,
}

#[cfg(unix)]
struct StalledRawComparison {
    ready: Arc<tokio::sync::Notify>,
    reaped: tokio::sync::mpsc::Receiver<bool>,
    cancel: bool,
}

struct PrivateRawResume {
    planner: PrivateAndroidRunner,
    transfer: PrivateAndroidRunner,
    launches: Arc<std::sync::atomic::AtomicUsize>,
    #[cfg(unix)]
    comparison: Option<RawResumeComparison>,
}

#[tokio::test]
async fn android_raw_resume_transfers_only_uncommitted_partition_after_disconnect() {
    check_interrupted_android_raw_job(
        InterruptedAndroidJobAction::Resume,
        v2::RawSnapshotFormat::Json,
        RawResumeFixture::AllAuthorized,
        None,
    )
    .await;
}

#[tokio::test]
async fn android_raw_cancel_purges_interrupted_transfer_only_after_exact_peer_acknowledgement() {
    check_interrupted_android_raw_job(
        InterruptedAndroidJobAction::Cancel,
        v2::RawSnapshotFormat::Json,
        RawResumeFixture::AllAuthorized,
        None,
    )
    .await;
}

#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_resume_preserves_the_committed_frontier() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Json,
        RawResumeFixture::AllAuthorized,
        RawResumeObservation::Confirmed,
    )
    .await;
}

#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_resume_ndjson_preserves_the_committed_frontier() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::AllAuthorized,
        RawResumeObservation::Confirmed,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_resume_selected_json_preserves_the_committed_frontier() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Json,
        RawResumeFixture::Selected,
        RawResumeObservation::Confirmed,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_resume_selected_ndjson_preserves_the_committed_frontier() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Selected,
        RawResumeObservation::Confirmed,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_resume_with_full_observer_preserves_native_receipt() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Selected,
        RawResumeObservation::ConfirmedSaturated,
    )
    .await;
}

#[tokio::test]
async fn android_partial_raw_resume_publishes_the_native_partial_receipt() {
    for format in [v2::RawSnapshotFormat::Json, v2::RawSnapshotFormat::Ndjson] {
        check_interrupted_android_raw_job(
            InterruptedAndroidJobAction::Resume,
            format,
            RawResumeFixture::Partial,
            None,
        )
        .await;
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_resume_partial_json_preserves_the_native_partial_receipt() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Json,
        RawResumeFixture::Partial,
        RawResumeObservation::Confirmed,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_resume_partial_ndjson_preserves_the_native_partial_receipt() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Partial,
        RawResumeObservation::Confirmed,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_resume_matches_kotlin_direct_captures_in_both_phases() {
    for format in [v2::RawSnapshotFormat::Json, v2::RawSnapshotFormat::Ndjson] {
        for observation in [
            RawResumeObservation::BeforePublication,
            RawResumeObservation::Confirmed,
        ] {
            check_synthetic_private_raw_resume(
                format,
                RawResumeFixture::KotlinDirectPartial,
                observation,
            )
            .await;
        }
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_resume_confirmed_quota_denial_preserves_partial_receipt() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Partial,
        RawResumeObservation::ConfirmedStorageDenied,
    )
    .await;
}

#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_large_raw_resume_streams_only_the_uncommitted_partition() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Large,
        RawResumeObservation::Confirmed,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_before_publication_matches_complete_json() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Json,
        RawResumeFixture::AllAuthorized,
        RawResumeObservation::BeforePublication,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_before_publication_matches_partial_ndjson() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Partial,
        RawResumeObservation::BeforePublication,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_raw_before_publication_with_full_observer_keeps_native_commit() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Partial,
        RawResumeObservation::BeforePublicationSaturated,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed synthetic runner that refuses the snapshot comparison"]
async fn synthetic_refused_raw_before_publication_keeps_native_commit() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Partial,
        RawResumeObservation::BeforePublicationRefused,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_large_raw_before_publication_streams_the_exact_snapshot() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Large,
        RawResumeObservation::BeforePublication,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a pinned TypeScript runner and synthetic localhost peers"]
async fn synthetic_private_large_raw_before_publication_quota_denial_keeps_native_commit() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Large,
        RawResumeObservation::BeforePublicationStorageDenied,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed synthetic runner that refuses the snapshot comparison"]
async fn synthetic_refused_large_raw_before_publication_keeps_native_commit() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Large,
        RawResumeObservation::BeforePublicationRefused,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed runner that stalls only the raw snapshot comparison"]
async fn synthetic_stalled_raw_before_publication_timeout_keeps_native_commit() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Partial,
        RawResumeObservation::BeforePublicationTimeout,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed runner that stalls only the raw snapshot comparison"]
async fn synthetic_stalled_raw_before_publication_cancel_preserves_native_protocol() {
    check_synthetic_private_raw_resume(
        v2::RawSnapshotFormat::Ndjson,
        RawResumeFixture::Partial,
        RawResumeObservation::BeforePublicationCancelled,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed TypeScript runner and synthetic localhost peer"]
async fn synthetic_private_raw_cold_finalize_and_ack_replay_preserve_publication() {
    Box::pin(check_private_raw_cold_finalize(
        v2::RawSnapshotFormat::Json,
        false,
    ))
    .await;
    Box::pin(check_private_raw_cold_finalize(
        v2::RawSnapshotFormat::Ndjson,
        true,
    ))
    .await;
}

#[cfg(unix)]
#[allow(clippy::too_many_lines)]
async fn check_private_raw_cold_finalize(format: v2::RawSnapshotFormat, cross_first_receipt: bool) {
    use super::android_runner::{
        SYNTHETIC_CROSSED_CHUNK_APPEND, SYNTHETIC_CROSSED_EXPORT_ACCEPTANCE,
        SYNTHETIC_CROSSED_EXPORT_PROGRESS, SYNTHETIC_CROSSED_FINALIZATION_RECEIPT,
        SYNTHETIC_CROSSED_MANIFEST_FACTS, SYNTHETIC_CROSSED_PARTITION_COMMIT,
        SYNTHETIC_CROSSED_PARTITION_OBSERVATION, SYNTHETIC_CROSSED_SESSION_FACTS,
    };
    use healthmd_protocol::transfer::sha256_hex;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::sync::mpsc::error::TryRecvError;
    use v2::TransferDispositionKind::{AlreadyCommitted, Needed};

    let temporary = TempDir::new().unwrap();
    let credentials = MemoryCredentials::default();
    let client = test_client_with_credentials(&temporary, credentials.clone());
    let owner = client.identity.installation_id;
    let now = Utc::now().with_nanosecond(0).unwrap();
    let trust = FakeMobileTrust {
        installation_id: SwiftUuid(Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abced)),
        display_name: "Synthetic Android source".into(),
        reconnect_secret: vec![0xa7; 32],
    };
    let mut trusted = TrustState::empty(owner);
    trusted
        .save_client(TrustedClient {
            installation_id: trust.installation_id,
            display_name: trust.display_name.clone(),
            platform: Some(PeerPlatform::Android),
            reconnect_secret: trust.reconnect_secret.clone(),
            paired_at: now,
            last_connected_at: now,
            wake: None,
        })
        .unwrap();
    client.trust_store.save(&trusted).await.unwrap();

    let (job_id, filename, expected_status) = match format {
        v2::RawSnapshotFormat::Json => (
            Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcee),
            "android-raw-snapshot.json",
            "success",
        ),
        v2::RawSnapshotFormat::Ndjson => (
            Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcf3),
            "android-raw-snapshot.ndjson",
            "partial_success",
        ),
    };
    let build_fixture = match format {
        v2::RawSnapshotFormat::Json => raw_snapshot_fixture_with_format,
        v2::RawSnapshotFormat::Ndjson => partial_raw_resume_fixture,
    };
    let fixture = build_fixture(now, trust.installation_id.0, owner.0, job_id, format);
    let request = &fixture.request;
    let session = &fixture.session;
    let cut = fixture.snapshot.len() / 2;
    let (first_bytes, last_bytes) = fixture.snapshot.split_at(cut);
    let first = v2::TransferPartition {
        byte_count: cut as u64,
        sha256: sha256_hex(first_bytes),
        ..fixture.partition
    };
    let last = v2::TransferPartition {
        index: 1,
        artifact_offset: cut as u64,
        transfer_id: Uuid::new_v4(),
        byte_count: last_bytes.len() as u64,
        sha256: sha256_hex(last_bytes),
        previous_sha256: Some(first.sha256.clone()),
        ..first.clone()
    };
    let finalize = v2::TransferFinalize {
        total_partitions: 2,
        final_partition_sha256: Some(last.sha256.clone()),
        ..fixture.finalize
    };
    let artifact = client
        .layout
        .v2_response_spools_dir()
        .join(job_id.to_string())
        .join(filename);
    let spool = client
        .layout
        .v2_artifact_spools_dir()
        .join(job_id.to_string());
    let paths = [
        spool.join("partition-00000000.bin"),
        spool.join("partition-00000001.bin"),
    ];

    let client = if cross_first_receipt {
        client.with_private_android_runner(private_direct_test_runner())
    } else {
        client
    };
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Attempt {
        CrossAcceptance,
        CrossProgress,
        CrossManifest,
        CrossChunk,
        Transfer,
    }
    let attempts: &[Attempt] = if cross_first_receipt {
        &[
            Attempt::CrossAcceptance,
            Attempt::CrossProgress,
            Attempt::CrossManifest,
            Attempt::CrossChunk,
            Attempt::Transfer,
        ]
    } else {
        &[Attempt::Transfer]
    };
    for (attempt_index, &attempt) in attempts.iter().enumerate() {
        let (listener, stream, port) = bind_synthetic_android_listener().await;
        let initial =
            SYNTHETIC_RESUME_LISTENER.scope(std::cell::RefCell::new(Some(listener)), async {
                let timeout = Duration::from_secs(15);
                if attempt_index > 0 {
                    client
                        .resume_android(job_id, Some(trust.installation_id.0), port, timeout)
                        .await
                } else {
                    client
                        .export_android(
                            request.clone(),
                            None,
                            Some(trust.installation_id.0),
                            port,
                            timeout,
                        )
                        .await
                }
            });
        let progress = |committed_bytes| {
            v2::Envelope::new(v2::Message::ExportProgress(v2::ExportProgress {
                job_id,
                phase: v2::ExportPhase::Transferring,
                completed_units: 1,
                total_units: 2,
                committed_bytes,
                message: "Synthetic transfer progress.".into(),
            }))
        };
        let initial = async {
            if attempt == Attempt::CrossAcceptance {
                SYNTHETIC_CROSSED_EXPORT_ACCEPTANCE
                    .scope(job_id, initial)
                    .await
            } else if attempt == Attempt::CrossProgress {
                SYNTHETIC_CROSSED_EXPORT_PROGRESS
                    .scope(job_id, initial)
                    .await
            } else if attempt == Attempt::CrossManifest {
                SYNTHETIC_CROSSED_MANIFEST_FACTS
                    .scope(fixture.manifest.artifact_id, initial)
                    .await
            } else if attempt == Attempt::CrossChunk {
                SYNTHETIC_CROSSED_CHUNK_APPEND
                    .scope(first.transfer_id, initial)
                    .await
            } else if cross_first_receipt {
                SYNTHETIC_CROSSED_PARTITION_COMMIT
                    .scope((job_id, last.index), initial)
                    .await
            } else {
                initial.await
            }
        };
        let send_partitions = async {
            let mut channel = android_raw_export_peer(stream, owner, &trust, request)
                .await
                .expect("synthetic Android source must connect");
            if matches!(attempt, Attempt::CrossAcceptance | Attempt::CrossProgress) {
                let frame = if attempt == Attempt::CrossAcceptance {
                    v2::Envelope::new(v2::Message::ExportAccepted(fixture.accepted.clone()))
                } else {
                    progress(0)
                };
                channel.send_v2(&frame).await.unwrap();
                // A bypass would leave the transfer active and answer this ping.
                match channel
                    .send_v2(&v2::Envelope::new(v2::Message::Ping(v2::Empty {})))
                    .await
                {
                    Ok(()) => assert!(matches!(
                        channel.receive_v2().await,
                        Err(ClientError::Connection(_))
                    )),
                    Err(error) => assert!(matches!(error, ClientError::Connection(_))),
                }
                return;
            }
            open_android_raw_session(&mut channel, &fixture.accepted, session, &fixture.manifest)
                .await;
            if attempt != Attempt::Transfer {
                if attempt == Attempt::CrossChunk {
                    offer_android_raw_partition(&mut channel, session, &first, Needed).await;
                    write_android_raw_chunk(&mut channel, first.transfer_id, 1, first_bytes).await;
                }
                assert!(matches!(
                    channel.receive_v2().await,
                    Err(ClientError::Connection(_))
                ));
                return;
            }
            for (partition, bytes) in [(&first, first_bytes), (&last, last_bytes)] {
                offer_android_raw_partition(&mut channel, session, partition, Needed).await;
                if cross_first_receipt && partition.index == last.index {
                    send_android_raw_partition_through_completion(
                        &mut channel,
                        session,
                        partition,
                        bytes,
                    )
                    .await;
                    assert!(matches!(
                        channel.receive_v2().await,
                        Err(ClientError::Connection(_))
                    ));
                } else {
                    send_android_raw_partition_chunks(&mut channel, session, partition, bytes)
                        .await;
                    if cross_first_receipt {
                        channel
                            .send_v2(&progress(fixture.manifest.byte_count))
                            .await
                            .unwrap();
                        channel.send_v2(&progress(0)).await.unwrap();
                        channel
                            .send_v2(&v2::Envelope::new(v2::Message::Ping(v2::Empty {})))
                            .await
                            .unwrap();
                        assert!(matches!(
                            channel.receive_v2().await.unwrap().message,
                            v2::Message::Pong(_)
                        ));
                        let record = client.v2_job_record(job_id).unwrap();
                        assert_eq!(
                            (record.committed_partitions, record.committed_bytes),
                            (1, fixture.manifest.byte_count)
                        );
                        assert_eq!(record.state, JobState::Transferring);
                    }
                }
            }
        };
        let (initial, ()) = tokio::time::timeout(Duration::from_secs(20), async {
            tokio::join!(initial, send_partitions)
        })
        .await
        .unwrap();
        assert!(matches!(initial, Err(ClientError::ExportPaused(id)) if id == job_id));
        if attempt != Attempt::Transfer {
            let paused = client.v2_job_record(job_id).unwrap();
            assert_eq!(paused.state, JobState::Paused);
            assert_eq!(
                (paused.committed_partitions, paused.committed_bytes),
                (0, 0)
            );
            assert!(paused.response_artifact.is_none());
            if matches!(attempt, Attempt::CrossAcceptance | Attempt::CrossProgress) {
                assert!(paused.session_id.is_none());
                assert!(!spool.try_exists().unwrap());
                assert!(!artifact.try_exists().unwrap());
                continue;
            }
            let journal: PausedAndroidRawJournal =
                serde_json::from_slice(&fs::read(spool.join("receiver-journal.json")).unwrap())
                    .unwrap();
            if attempt == Attempt::CrossManifest {
                assert!(journal.manifests.is_empty());
                assert!(!spool.join("pending.partition").try_exists().unwrap());
            } else {
                assert_eq!(
                    journal.manifests.get(&fixture.manifest.artifact_id),
                    Some(&fixture.manifest)
                );
                assert_eq!(
                    fs::read(spool.join("pending.partition")).unwrap(),
                    first_bytes
                );
            }
            assert!(paths.iter().all(|path| !path.try_exists().unwrap()));
            assert!(!artifact.try_exists().unwrap());
        }
    }
    let paused = client.v2_job_record(job_id).unwrap();
    assert_eq!(paused.state, JobState::Paused);
    assert_eq!(paused.committed_partitions, 2);
    assert_eq!(paused.committed_bytes, fixture.manifest.byte_count);
    assert!(paused.response_artifact.is_none());
    assert!(!artifact.try_exists().unwrap());
    assert_eq!(fs::read(&paths[0]).unwrap(), first_bytes);
    assert_eq!(fs::read(&paths[1]).unwrap(), last_bytes);
    let partition_metadata =
        std::array::from_fn::<_, 2, _>(|i| fs::symlink_metadata(&paths[i]).unwrap());
    drop(client);

    if cross_first_receipt {
        let journal_path = spool.join("receiver-journal.json");
        let saved_journal = fs::read(&journal_path).unwrap();
        let client = test_client_with_credentials(&temporary, credentials.clone())
            .with_private_android_runner(private_direct_test_runner());
        let (listener, stream, port) = bind_synthetic_android_listener().await;
        let resume = SYNTHETIC_RESUME_LISTENER.scope(
            std::cell::RefCell::new(Some(listener)),
            SYNTHETIC_CROSSED_SESSION_FACTS.scope(
                job_id,
                client.resume_android(
                    job_id,
                    Some(trust.installation_id.0),
                    port,
                    Duration::from_secs(15),
                ),
            ),
        );
        let peer = async {
            let mut channel = android_raw_export_peer(stream, owner, &trust, request)
                .await
                .unwrap();
            channel
                .send_v2(&v2::Envelope::new(v2::Message::ExportAccepted(
                    fixture.accepted.clone(),
                )))
                .await
                .unwrap();
            channel
                .send_v2(&v2::Envelope::new(v2::Message::TransferSession(
                    session.clone(),
                )))
                .await
                .unwrap();
            assert!(matches!(
                channel.receive_v2().await,
                Err(ClientError::Connection(_))
            ));
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(20), async {
            tokio::join!(resume, peer)
        })
        .await
        .unwrap();
        assert!(matches!(result, Err(ClientError::ExportPaused(id)) if id == job_id));
        assert_eq!(fs::read(journal_path).unwrap(), saved_journal);
        assert_eq!(
            client.v2_job_record(job_id).unwrap().state,
            JobState::Paused
        );
        for ((path, metadata), bytes) in paths
            .iter()
            .zip(&partition_metadata)
            .zip([first_bytes, last_bytes])
        {
            assert_unchanged_android_resume_artifact(path, bytes, metadata);
        }
        assert!(!artifact.try_exists().unwrap());
    }

    let launches = Arc::new(AtomicUsize::new(0));
    let pinned_runner = || {
        let mut runner = private_direct_test_runner();
        runner.events = Some(TestRunnerEvents {
            launches: Arc::clone(&launches),
            idle_after_chunk: Arc::new(tokio::sync::Notify::new()),
            require_partial: false,
        });
        runner
    };
    let planner = pinned_runner();
    let (observer, mut comparison) = tokio::sync::mpsc::channel(1);
    let native_ack = v2::Message::TransferFinalAcknowledgement(v2::TransferFinalAcknowledgement {
        session_id: session.session_id,
        job_id,
        accepted: true,
        total_partitions: 2,
        total_bytes: fixture.manifest.byte_count,
        final_partition_sha256: Some(last.sha256.clone()),
        response_byte_count: Some(fixture.manifest.byte_count),
        response_sha256: Some(fixture.manifest.sha256.clone()),
        message: Some("Android export validated and committed.".into()),
    });

    let mut published = None;
    let phases = [(true, false), (false, false), (false, true)];
    for (cross_partition, confirm) in phases
        .into_iter()
        .filter(|(cross, _)| !cross || cross_first_receipt)
    {
        let cross_receipt = cross_first_receipt && !cross_partition && !confirm;
        let client = test_client_with_credentials(&temporary, credentials.clone())
            .with_private_android_runner(
                pinned_runner().with_synthetic_raw_prepublication_comparison(observer.clone()),
            );
        assert_eq!(client.identity.installation_id, owner);
        let (listener, stream, port) = bind_synthetic_android_listener().await;
        let resume = SYNTHETIC_RESUME_LISTENER.scope(
            std::cell::RefCell::new(Some(listener)),
            client.resume_android_with_private_recovery(
                &planner,
                job_id,
                Some(trust.installation_id.0),
                port,
                Duration::from_secs(20),
            ),
        );
        let resume = async {
            if cross_partition {
                SYNTHETIC_CROSSED_PARTITION_OBSERVATION
                    .scope(job_id, resume)
                    .await
            } else if cross_receipt {
                SYNTHETIC_CROSSED_FINALIZATION_RECEIPT
                    .scope(job_id, resume)
                    .await
            } else {
                resume.await
            }
        };
        let peer = async {
            let mut channel = android_raw_export_peer(stream, owner, &trust, request)
                .await
                .expect("synthetic Android source must connect");
            open_android_raw_session(&mut channel, &fixture.accepted, session, &fixture.manifest)
                .await;
            if cross_partition {
                channel
                    .send_v2(&v2::Envelope::new(v2::Message::TransferOpen(
                        v2::TransferOpen {
                            session: session.clone(),
                            partition: first.clone(),
                        },
                    )))
                    .await
                    .unwrap();
                assert!(matches!(
                    channel.receive_v2().await,
                    Err(ClientError::Connection(_))
                ));
                return;
            }
            for ((partition, bytes), (path, before)) in [(&first, first_bytes), (&last, last_bytes)]
                .into_iter()
                .zip(paths.iter().zip(&partition_metadata))
            {
                offer_android_raw_partition(&mut channel, session, partition, AlreadyCommitted)
                    .await;
                assert_unchanged_android_resume_artifact(path, bytes, before);
            }
            let before_finalize = client.v2_job_record(job_id).unwrap();
            assert_eq!(
                before_finalize.state,
                if confirm {
                    JobState::AwaitingPeerAcknowledgement
                } else {
                    JobState::Preparing
                }
            );
            if let Some((previous, metadata)) = &published {
                assert_eq!(&before_finalize.response_artifact, previous);
                assert_unchanged_android_resume_artifact(&artifact, &fixture.snapshot, metadata);
            } else {
                assert!(before_finalize.response_artifact.is_none());
                assert!(!artifact.try_exists().unwrap());
            }
            assert_eq!(comparison.try_recv(), Err(TryRecvError::Empty));
            channel
                .send_v2(&v2::Envelope::new(v2::Message::TransferFinalize(
                    finalize.clone(),
                )))
                .await
                .unwrap();
            if cross_receipt {
                assert!(matches!(
                    channel.receive_v2().await,
                    Err(ClientError::Connection(_))
                ));
            } else {
                assert_eq!(channel.receive_v2().await.unwrap().message, native_ack);
            }
            if confirm {
                assert_eq!(comparison.try_recv(), Err(TryRecvError::Empty));
                channel
                    .send_v2(&v2::Envelope::new(v2::Message::CompletionConfirmed(
                        v2::JobPayload { job_id },
                    )))
                    .await
                    .unwrap();
            } else {
                assert_eq!(
                    comparison.try_recv(),
                    Ok(super::SyntheticRawSnapshotComparison::Matched)
                );
                assert_eq!(comparison.try_recv(), Err(TryRecvError::Empty));
            }
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(30), async {
            tokio::join!(resume, peer)
        })
        .await
        .unwrap();
        let durable = client.v2_job_record(job_id).unwrap();
        if cross_partition {
            assert!(matches!(result, Err(ClientError::ExportPaused(id)) if id == job_id));
            assert_eq!(durable.state, JobState::Paused);
            assert_eq!(durable.committed_partitions, 2);
            assert_eq!(durable.committed_bytes, fixture.manifest.byte_count);
            assert!(durable.response_artifact.is_none());
            assert!(!artifact.try_exists().unwrap());
            for ((_, bytes), (path, before)) in [(&first, first_bytes), (&last, last_bytes)]
                .into_iter()
                .zip(paths.iter().zip(&partition_metadata))
            {
                assert_unchanged_android_resume_artifact(path, bytes, before);
            }
            assert_eq!(comparison.try_recv(), Err(TryRecvError::Empty));
            assert_eq!(launches.load(Ordering::Relaxed), 2);
            continue;
        }
        let descriptor = durable.response_artifact.as_ref().unwrap();
        assert_eq!(descriptor.status, expected_status);
        assert_eq!(descriptor.sha256, fixture.manifest.sha256);
        assert_eq!(descriptor.byte_count, fixture.manifest.byte_count);
        if let Some((previous, metadata)) = &published {
            let result = result.unwrap();
            assert_eq!(result.port, port);
            assert_eq!(result.receipt.path, artifact);
            assert_eq!(result.receipt.status, expected_status);
            assert_eq!(&durable.response_artifact, previous);
            assert_eq!(durable.state, JobState::Completed);
            assert!(!spool.try_exists().unwrap());
            assert_unchanged_android_resume_artifact(&artifact, &fixture.snapshot, metadata);
            assert_eq!(
                launches.load(Ordering::Relaxed),
                5 + 2 * usize::from(cross_first_receipt)
            );
        } else {
            assert!(matches!(result, Err(ClientError::ExportPaused(id)) if id == job_id));
            assert_eq!(durable.state, JobState::AwaitingPeerAcknowledgement);
            assert_eq!(fs::read(&artifact).unwrap(), fixture.snapshot);
            assert_eq!(
                launches.load(Ordering::Relaxed),
                3 + 2 * usize::from(cross_first_receipt)
            );
            published = Some((
                durable.response_artifact,
                fs::symlink_metadata(&artifact).unwrap(),
            ));
        }
    }
    if cross_first_receipt {
        let rejected_id = Uuid::new_v4();
        let rejected_request = v2::ExportRequest {
            job_id: rejected_id,
            ..request.clone()
        };
        let client = test_client_with_credentials(&temporary, credentials)
            .with_private_android_runner(private_direct_test_runner());
        let (listener, stream, port) = bind_synthetic_android_listener().await;
        let export = SYNTHETIC_RESUME_LISTENER.scope(
            std::cell::RefCell::new(Some(listener)),
            client.export_android(
                rejected_request.clone(),
                None,
                Some(trust.installation_id.0),
                port,
                Duration::from_secs(15),
            ),
        );
        let refusal = v2::ExportFailure {
            job_id: Some(rejected_id),
            code: v2::ErrorCode::InternalFailure,
            phase: v2::ExportPhase::Reading,
            retryable: true,
            public_message: "Synthetic source refusal.".into(),
            details: std::collections::BTreeMap::from([(
                "synthetic".into(),
                vec!["discard".into()],
            )]),
        };
        let peer = async {
            let mut channel = android_raw_export_peer(stream, owner, &trust, &rejected_request)
                .await
                .unwrap();
            channel
                .send_v2(&v2::Envelope::new(v2::Message::ExportRejected(
                    refusal.clone(),
                )))
                .await
                .unwrap();
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(20), async {
            tokio::join!(export, peer)
        })
        .await
        .unwrap();
        assert!(matches!(result, Err(ClientError::ExportRejected(rejection))
            if rejection.code == refusal.code && rejection.phase == refusal.phase && rejection.retryable));
        let record = client.v2_job_record(rejected_id).unwrap();
        assert_eq!(record.state, JobState::Failed);
        assert!(record.response_artifact.is_none());
        let expected = v2::ExportFailure {
            public_message: "Android rejected the direct export.".into(),
            details: Default::default(),
            ..refusal
        };
        assert_eq!(record.failure, Some(expected));
        assert_eq!(
            client.v2_job_record(job_id).unwrap().state,
            JobState::Completed
        );

        Box::pin(check_private_raw_cancellation(
            &client, now, &trust, owner, format,
        ))
        .await;
        assert_eq!(
            client.v2_job_record(job_id).unwrap().state,
            JobState::Completed
        );
    }
}

#[cfg(unix)]
async fn check_private_raw_cancellation(
    client: &DirectClient<MemoryCredentials>,
    now: chrono::DateTime<Utc>,
    trust: &FakeMobileTrust,
    owner: SwiftUuid,
    format: v2::RawSnapshotFormat,
) {
    let cancelled_id = Uuid::new_v4();
    let cancelled =
        partial_raw_resume_fixture(now, trust.installation_id.0, owner.0, cancelled_id, format);
    let cancellation_store = V2JobStore::new(client.layout.clone()).unwrap();
    let cancelled_spool = client
        .layout
        .v2_artifact_spools_dir()
        .join(cancelled_id.to_string());
    let (listener, stream, port) = bind_synthetic_android_listener().await;
    let export = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.export_android(
            cancelled.request.clone(),
            None,
            Some(trust.installation_id.0),
            port,
            Duration::from_secs(15),
        ),
    );
    let peer = async {
        let mut channel = android_raw_export_peer(stream, owner, trust, &cancelled.request)
            .await
            .unwrap();
        open_android_raw_session(
            &mut channel,
            &cancelled.accepted,
            &cancelled.session,
            &cancelled.manifest,
        )
        .await;
        offer_android_raw_partition(
            &mut channel,
            &cancelled.session,
            &cancelled.partition,
            v2::TransferDispositionKind::Needed,
        )
        .await;
        send_android_raw_partition_chunks(
            &mut channel,
            &cancelled.session,
            &cancelled.partition,
            &cancelled.snapshot,
        )
        .await;
        cancellation_store
            .request_cancellation(cancelled_id)
            .unwrap();
        assert_eq!(
            channel.receive_v2().await.unwrap().message,
            v2::Message::Cancel(v2::JobPayload {
                job_id: cancelled_id
            }),
        );
        assert!(cancellation_store.cancellation_requested(cancelled_id));
        assert_eq!(
            fs::read(cancelled_spool.join("partition-00000000.bin")).unwrap(),
            cancelled.snapshot
        );
        assert_eq!(
            client.v2_job_record(cancelled_id).unwrap().state,
            JobState::Transferring
        );
        channel
            .send_v2(&v2::Envelope::new(v2::Message::CancelAcknowledged(
                v2::JobPayload {
                    job_id: cancelled_id,
                },
            )))
            .await
            .unwrap();
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(20), async {
        tokio::join!(export, peer)
    })
    .await
    .unwrap();
    assert!(matches!(result, Err(ClientError::Cancelled)));
    let cancelled_record = client.v2_job_record(cancelled_id).unwrap();
    assert_eq!(cancelled_record.state, JobState::Cancelled);
    assert_eq!(cancelled_record.committed_partitions, 1);
    assert_eq!(
        cancelled_record.committed_bytes,
        cancelled.manifest.byte_count
    );
    assert!(!cancellation_store.cancellation_requested(cancelled_id));
    assert!(!cancelled_spool.try_exists().unwrap());
}

#[cfg(all(windows, target_arch = "x86_64"))]
struct WindowsRawWitness {
    runner: PrivateExportResultRunner,
    send: tokio::sync::mpsc::Sender<SyntheticRawSnapshotComparison>,
    receive:
        std::cell::RefCell<Option<tokio::sync::mpsc::Receiver<SyntheticRawSnapshotComparison>>>,
    before_send: tokio::sync::mpsc::Sender<SyntheticRawSnapshotComparison>,
    before_receive: std::cell::RefCell<tokio::sync::mpsc::Receiver<SyntheticRawSnapshotComparison>>,
    expected: SyntheticRawSnapshotComparison,
}

#[cfg(all(windows, target_arch = "x86_64"))]
tokio::task_local! {
    static WINDOWS_KOTLIN_RAW_OBSERVER: WindowsRawWitness;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the exact Windows NTFS slot and protected launcher"]
async fn windows_native_raw_resume_compares_in_both_phases_and_preserves_native_fallback() {
    let root = std::path::PathBuf::from(
        std::env::var_os("HEALTHMD_TEST_WINDOWS_KOTLIN_RAW_SLOT").unwrap(),
    );
    let archive = std::env::var("HEALTHMD_TEST_WINDOWS_KOTLIN_RAW_ARCHIVE").unwrap();
    let manifest = std::env::var("HEALTHMD_TEST_WINDOWS_KOTLIN_RAW_MANIFEST").unwrap();
    for (format, valid_slot) in [
        (v2::RawSnapshotFormat::Json, true),
        (v2::RawSnapshotFormat::Ndjson, true),
        (v2::RawSnapshotFormat::Json, false),
    ] {
        let wrong = "0".repeat(64);
        let runner = PrivateExportResultRunner::from_installed_slot(
            &root,
            &archive,
            if valid_slot { &manifest } else { &wrong },
        )
        .unwrap();
        let (send, receive) = tokio::sync::mpsc::channel(1);
        let (before_send, before_receive) = tokio::sync::mpsc::channel(1);
        let expected = if valid_slot {
            SyntheticRawSnapshotComparison::Matched
        } else {
            SyntheticRawSnapshotComparison::Unavailable
        };
        WINDOWS_KOTLIN_RAW_OBSERVER
            .scope(
                WindowsRawWitness {
                    runner,
                    send,
                    receive: std::cell::RefCell::new(Some(receive)),
                    before_send,
                    before_receive: std::cell::RefCell::new(before_receive),
                    expected,
                },
                check_interrupted_android_raw_job(
                    InterruptedAndroidJobAction::Resume,
                    format,
                    RawResumeFixture::KotlinDirectPartial,
                    None,
                ),
            )
            .await;
    }
}

async fn check_synthetic_private_raw_resume(
    format: v2::RawSnapshotFormat,
    shape: RawResumeFixture,
    observation: RawResumeObservation,
) {
    #[cfg(not(unix))]
    let _ = observation;
    let launches = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let pinned_runner = || {
        let mut runner = private_direct_test_runner();
        runner.events = Some(TestRunnerEvents {
            launches: Arc::clone(&launches),
            idle_after_chunk: Arc::new(tokio::sync::Notify::new()),
            require_partial: false,
        });
        runner
    };
    let planner = pinned_runner();
    let transfer = pinned_runner();
    #[cfg(unix)]
    let (transfer, comparison) = {
        let (sender, receiver) = tokio::sync::mpsc::channel(1);
        let saturated = matches!(
            observation,
            RawResumeObservation::ConfirmedSaturated
                | RawResumeObservation::BeforePublicationSaturated
        );
        let before_publication = matches!(
            observation,
            RawResumeObservation::BeforePublication
                | RawResumeObservation::BeforePublicationSaturated
                | RawResumeObservation::BeforePublicationRefused
                | RawResumeObservation::BeforePublicationStorageDenied
                | RawResumeObservation::BeforePublicationTimeout
                | RawResumeObservation::BeforePublicationCancelled
        );
        let storage_denied = matches!(
            observation,
            RawResumeObservation::BeforePublicationStorageDenied
                | RawResumeObservation::ConfirmedStorageDenied
        );
        let (reaped, reaping) = tokio::sync::mpsc::channel(1);
        let stalled = matches!(
            observation,
            RawResumeObservation::BeforePublicationTimeout
                | RawResumeObservation::BeforePublicationCancelled
        )
        .then(|| StalledRawComparison {
            ready: Arc::new(tokio::sync::Notify::new()),
            reaped: reaping,
            cancel: matches!(
                observation,
                RawResumeObservation::BeforePublicationCancelled
            ),
        });
        let expected = if saturated
            || stalled.is_some()
            || storage_denied
            || matches!(observation, RawResumeObservation::BeforePublicationRefused)
        {
            super::SyntheticRawSnapshotComparison::Unavailable
        } else {
            super::SyntheticRawSnapshotComparison::Matched
        };
        if saturated {
            sender.try_send(expected).unwrap();
        }
        let mut transfer = if before_publication {
            let mut transfer = transfer.with_synthetic_raw_prepublication_comparison(sender);
            transfer.raw_comparison_events = stalled
                .as_ref()
                .map(|events| (Arc::clone(&events.ready), reaped));
            transfer
        } else {
            transfer.with_synthetic_raw_snapshot_comparison(sender)
        };
        transfer.deny_raw_snapshot_comparison_storage = storage_denied;
        (
            transfer,
            RawResumeComparison {
                receiver,
                expected,
                before_publication,
                runs_candidate_before_publication: before_publication
                    && !saturated
                    && !storage_denied,
                stalled,
            },
        )
    };
    check_interrupted_android_raw_job(
        InterruptedAndroidJobAction::Resume,
        format,
        shape,
        Some(PrivateRawResume {
            planner,
            transfer,
            launches,
            #[cfg(unix)]
            comparison: Some(comparison),
        }),
    )
    .await;
}

#[allow(clippy::too_many_lines)]
async fn check_interrupted_android_raw_job(
    action: InterruptedAndroidJobAction,
    format: v2::RawSnapshotFormat,
    shape: RawResumeFixture,
    private: Option<PrivateRawResume>,
) {
    use healthmd_protocol::transfer::sha256_hex;
    use std::sync::atomic::Ordering;
    use v2::TransferDispositionKind::{AlreadyCommitted, Needed};

    #[cfg(unix)]
    let mut private = private;
    #[cfg(unix)]
    let mut comparison = private
        .as_mut()
        .and_then(|fixture| fixture.comparison.take());
    let temporary = TempDir::new().unwrap();
    let credentials = MemoryCredentials::default();
    let client = test_client_with_credentials(&temporary, credentials.clone());
    let owner_id = client.identity.installation_id;
    let identity_file = client.layout.identity_path();
    let identity_bytes = fs::read(&identity_file).unwrap();
    let now = Utc::now().with_nanosecond(0).unwrap();
    let trust = FakeMobileTrust {
        installation_id: SwiftUuid(Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abced)),
        display_name: "Synthetic Android source".into(),
        reconnect_secret: vec![0xa7; 32],
    };
    let mut trusted = TrustState::empty(owner_id);
    trusted
        .save_client(TrustedClient {
            installation_id: trust.installation_id,
            display_name: trust.display_name.clone(),
            platform: Some(PeerPlatform::Android),
            reconnect_secret: trust.reconnect_secret.clone(),
            paired_at: now,
            last_connected_at: now,
            wake: None,
        })
        .unwrap();
    client.trust_store.save(&trusted).await.unwrap();

    let expected_status = if matches!(
        shape,
        RawResumeFixture::Partial | RawResumeFixture::KotlinDirectPartial
    ) {
        "partial_success"
    } else {
        "success"
    };
    let large = matches!(shape, RawResumeFixture::Large);
    let job_id = Uuid::from_u128(match shape {
        RawResumeFixture::AllAuthorized => 0x01234567_89ab_4cde_8012_3456789abcee,
        RawResumeFixture::Selected => 0x01234567_89ab_4cde_8012_3456789abcf1,
        RawResumeFixture::Large => 0x01234567_89ab_4cde_8012_3456789abcf2,
        RawResumeFixture::Partial => 0x01234567_89ab_4cde_8012_3456789abcf3,
        RawResumeFixture::KotlinDirectPartial => 0x01234567_89ab_4cde_8012_3456789abcf4,
    });
    let build_fixture = match shape {
        RawResumeFixture::Selected => selected_raw_resume_fixture,
        RawResumeFixture::Partial => partial_raw_resume_fixture,
        RawResumeFixture::KotlinDirectPartial => kotlin_direct_raw_fixture,
        RawResumeFixture::AllAuthorized | RawResumeFixture::Large => {
            raw_snapshot_fixture_with_format
        }
    };
    let mut fixture = build_fixture(now, trust.installation_id.0, owner_id.0, job_id, format);
    if large {
        let source_file = temporary.path().join("pinned-synthetic-source.ndjson");
        write_large_raw_resume_fixture(&source_file, &mut fixture);
        fixture.snapshot = fs::read(&source_file).unwrap();
        fixture.session.partition_target_bytes = 48 * 1024 * 1024;
    }
    let request = &fixture.request;
    let accepted = &fixture.accepted;
    let session = &fixture.session;
    let manifest = &fixture.manifest;
    let (byte_count, artifact_pin, first_pin, remaining_pin, filename) = match (format, shape) {
        (v2::RawSnapshotFormat::Json, RawResumeFixture::AllAuthorized) => (
            1242,
            "549c33f82103a799e92bfdaeac6f25970633994fcc3f3a2cf19b1ff3b2a275e8",
            "46349408f1ba8364d6d9aec06edb5136ebdb2c94d5b07e53b1683c43a7d5e9a1",
            "9e0079d191d5ef5a92da074b3e4931d5e08f727bbc77458ca755367273c61829",
            "android-raw-snapshot.json",
        ),
        (v2::RawSnapshotFormat::Ndjson, RawResumeFixture::AllAuthorized) => (
            1256,
            "a4796753e0636c6cc26b49bea30f1d383c4bf7acd35e8eec20c7b6106f628ee4",
            "2fa2ed84bb14f39919abb7782ff09549643c0f9155e34aa123b36d0b108eed4e",
            "552775b8654a5790887313d7a9d95b3a4beaca0f3ae338faeebd306db0b1fa4a",
            "android-raw-snapshot.ndjson",
        ),
        (v2::RawSnapshotFormat::Json, RawResumeFixture::Selected) => (
            1924,
            "cef53cf220c8cb3b1a977be2d002031e35ea834688fd4eed097b0a292f0877bc",
            "637af46c832d36ebe07a0dda9403435a320f757a286ffc7815078af014d1a17a",
            "8fb1412e0261e2bd6160092a81a81e9355ace9c766ad58b8140339ccedbb146e",
            "android-raw-snapshot.json",
        ),
        (v2::RawSnapshotFormat::Ndjson, RawResumeFixture::Selected) => (
            1966,
            "7da05b4ba20c6152469698d74f61eb15ef5178f02cedd9f4560b0d92bd78b806",
            "bd27ebcb0eaf55fcd275e45f318c6532e59b762588172fcbba4c794d1fdb61ca",
            "850786ef63a9bd3075d65aad3ddc74774e1d00b7a6f5e1f4aa7738475c534262",
            "android-raw-snapshot.ndjson",
        ),
        (v2::RawSnapshotFormat::Json, RawResumeFixture::Partial) => (
            2075,
            "f631100a1c52937566d01d6d151d0f3fd9bf468aab38d2a975164b8b45f9d623",
            "7c50b6290b57366f6bb9eca689523e799c1abefd42238f5ddfb3e49e05c3ff69",
            "85dc247ccac44e4bcb642ed2ea2c3593f8b2b99b9e3aa83cd1192cc80ee670b8",
            "android-raw-snapshot.json",
        ),
        (v2::RawSnapshotFormat::Ndjson, RawResumeFixture::Partial) => (
            2143,
            "1ce39f9f78e094bed042bf71e9e42549d6b92b50f5c7f8f4464d388acbfae116",
            "90ad878a33d883f26bbdd8d5ed266798ac2e4a549119d74ac9f640144015dd0b",
            "5baf9d1400ee7150c6e3be97bf043e1cc3e6a103a4e23f8bb8a6fce80f61a775",
            "android-raw-snapshot.ndjson",
        ),
        (v2::RawSnapshotFormat::Json, RawResumeFixture::KotlinDirectPartial) => (
            19_984,
            "c31e5c89c607a572310cde42e0a302a858da513e217306c225353a5b1192a830",
            "c0d70c5806fd62e7cad3e94f3822f378932d97c4a9b8fea545a85c75346ee298",
            "214eef518a437864809591dca2275636497c880a789d585fe90d21c44b8bb82f",
            "android-raw-snapshot.json",
        ),
        (v2::RawSnapshotFormat::Ndjson, RawResumeFixture::KotlinDirectPartial) => (
            20_077,
            "c1a620646617af4bd2138064c257ebf07bc7cfc2a1f1eeb0f4e1b50bbd311a66",
            "26a8c1dc740031d207d07e5caa64fb39d9ff89cf69daa6d749b2dc350408bec2",
            "a441f52e41fe8a3cb50b5070de274c9e963f1fe07b7c7a0e69d7d2d896eaab32",
            "android-raw-snapshot.ndjson",
        ),
        (v2::RawSnapshotFormat::Ndjson, RawResumeFixture::Large) => (
            67_175_659,
            "967610e49d234b3b6554fbe9332cc4fb5b2b85a8f6e7c1d56e75acfd50db11b3",
            "309a2927bc4cbfcb3d1c7911be22a960f7b3fca9b33792fb0992dbdc779d80d2",
            "2bf20f5c9be7320f8539f75f5b2330e5d585a0b80d7a2f71e30b7f3cf26d5d55",
            "android-raw-snapshot.ndjson",
        ),
        (v2::RawSnapshotFormat::Json, RawResumeFixture::Large) => unreachable!(),
    };
    assert_eq!(fixture.snapshot.len() as u64, byte_count);
    assert_eq!(sha256_hex(&fixture.snapshot), artifact_pin);
    let frontier = byte_count / 2;
    let (first_bytes, remaining_bytes) = fixture
        .snapshot
        .split_at(usize::try_from(frontier).unwrap());
    let first = v2::TransferPartition {
        byte_count: frontier,
        chunk_count: u64::try_from(first_bytes.len().div_ceil(SYNTHETIC_RAW_CHUNK_BYTES)).unwrap(),
        sha256: first_pin.into(),
        ..fixture.partition
    };
    let remaining = v2::TransferPartition {
        index: 1,
        artifact_offset: frontier,
        byte_count: byte_count - frontier,
        chunk_count: u64::try_from(remaining_bytes.len().div_ceil(SYNTHETIC_RAW_CHUNK_BYTES))
            .unwrap(),
        transfer_id: Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcef),
        sha256: remaining_pin.into(),
        previous_sha256: Some(first.sha256.clone()),
        ..first.clone()
    };

    let spool = client
        .layout
        .v2_artifact_spools_dir()
        .join(job_id.to_string());
    let sibling = client
        .layout
        .v2_artifact_spools_dir()
        .join("unrelated-synthetic");
    fs::create_dir(&sibling).unwrap();
    fs::write(
        sibling.join("sentinel"),
        b"preserve unrelated synthetic spool",
    )
    .unwrap();
    let journal_path = spool.join("receiver-journal.json");
    let first_path = spool.join("partition-00000000.bin");
    let second_path = spool.join("partition-00000001.bin");
    let pending = spool.join("pending.partition");
    let artifact = client
        .layout
        .v2_response_spools_dir()
        .join(job_id.to_string())
        .join(filename);
    assert!(matches!(
        client.v2_job_record(job_id),
        Err(ClientError::JobNotFound)
    ));

    let (listener, stream, port) = bind_synthetic_android_listener().await;
    let initial_seconds = if large { 120 } else { 5 };
    let private_seconds = if large { 180 } else { 18 };
    let initial = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.export_android(
            request.clone(),
            None,
            Some(trust.installation_id.0),
            port,
            Duration::from_secs(initial_seconds),
        ),
    );
    let disconnect = async {
        let mut channel = android_raw_export_peer(stream, owner_id, &trust, request).await?;
        open_android_raw_session(&mut channel, accepted, session, manifest).await;
        offer_android_raw_partition(&mut channel, session, &first, Needed).await;
        send_android_raw_partition_chunks(&mut channel, session, &first, first_bytes).await;
        assert_eq!(
            client.v2_job_record(job_id).unwrap().state,
            JobState::Transferring
        );
        offer_android_raw_partition(&mut channel, session, &remaining, Needed).await;
        assert_eq!(fs::metadata(&pending).unwrap().len(), 0);
        drop(channel);
        Ok::<(), ClientError>(())
    };
    let (initial_result, source_result) =
        tokio::time::timeout(Duration::from_secs(initial_seconds + 5), async {
            tokio::join!(initial, disconnect)
        })
        .await
        .expect("bounded initial Android transfer");
    assert!(
        source_result.is_ok()
            && matches!(initial_result, Err(ClientError::ExportPaused(id)) if id == job_id),
        "initial synthetic raw transfer: receiver={initial_result:?}, source={source_result:?}"
    );
    let paused = client.v2_job_record(job_id).unwrap();
    assert_eq!(paused.request, *request);
    assert_eq!(paused.state, JobState::Paused);
    assert_eq!(paused.committed_partitions, 1);
    assert_eq!(paused.committed_bytes, frontier);
    assert_eq!(paused.session_id, Some(session.session_id));
    assert_eq!(paused.peer_binding.as_ref(), Some(&session.peer_binding));
    assert!(paused.response_artifact.is_none());
    assert!(!artifact.try_exists().unwrap());
    assert!(!second_path.try_exists().unwrap());
    assert_eq!(fs::metadata(&pending).unwrap().len(), 0);
    let metadata = fs::symlink_metadata(&first_path).unwrap();
    assert_unchanged_android_resume_artifact(&first_path, first_bytes, &metadata);
    let journal: serde_json::Value =
        serde_json::from_slice(&fs::read(&journal_path).unwrap()).unwrap();
    assert_eq!(journal["version"], 3);
    assert_eq!(journal["request"], json!(request));
    assert_eq!(journal["accepted"], json!(accepted));
    assert_eq!(journal["session"], json!(session));
    assert_eq!(
        journal["manifests"][manifest.artifact_id.to_string().as_str()],
        json!(manifest)
    );
    assert_eq!(journal["committed_partitions"], json!([&first]));

    drop(client);
    let client = test_client_with_credentials(&temporary, credentials.clone());
    #[cfg(all(windows, target_arch = "x86_64"))]
    let client = match WINDOWS_KOTLIN_RAW_OBSERVER.try_with(|witness| {
        (
            witness.runner.clone(),
            witness.send.clone(),
            witness.before_send.clone(),
        )
    }) {
        Ok((runner, observer, before)) => client
            .with_windows_kotlin_raw_comparison(runner.clone(), observer)
            .with_windows_kotlin_raw_prepublication_comparison(runner, before),
        Err(_) => client,
    };
    let (client, planner, launches) = if let Some(private) = private {
        (
            client.with_private_android_runner(private.transfer),
            Some(private.planner),
            Some(private.launches),
        )
    } else {
        (client, None, None)
    };
    assert_eq!(client.identity.installation_id, owner_id);
    assert_eq!(client.v2_job_record(job_id).unwrap(), paused);
    if matches!(action, InterruptedAndroidJobAction::Cancel) {
        check_cancelled_interrupted_android_job(&client, &credentials, &trust, &paused).await;
        assert_eq!(
            fs::read(sibling.join("sentinel")).unwrap(),
            b"preserve unrelated synthetic spool"
        );
        assert_eq!(fs::read(identity_file).unwrap(), identity_bytes);
        return;
    }

    let (view, seal) =
        read_fixed_interrupted_android_raw_job(&client, job_id, format, frontier).unwrap();
    assert_eq!(
        view,
        json!({
            "version": 1,
            "stage": "paused",
            "committedPartitions": 1,
            "committedBytes": frontier.to_string(),
            "jobRecordVersion": 2,
            "productId": "android_provider_native_snapshot_v1",
            "format": format,
            "artifactSchema": "healthmd.raw-snapshot",
            "artifactSchemaMajor": 1,
        })
    );
    let record_path = client
        .layout
        .v2_jobs_dir()
        .join(job_id.to_string())
        .join("record.json");
    let before_record = fs::read(&record_path).unwrap();
    let read_counts = || {
        let state = credentials.0.lock().expect("memory credential lock");
        (state.reads, state.writes, state.deletes)
    };
    let before_counts = read_counts();
    let before_journal = fs::read(&journal_path).unwrap();

    // Change only a valid synthetic retained transfer identity. The nine-field view is
    // unaffected, so this specifically exercises refusal of a stale private journal seal.
    let mut changed_journal = journal.clone();
    changed_journal["committed_partitions"][0]["transfer_id"] =
        json!("01234567-89ab-4cde-8012-3456789abcf0");
    let changed_bytes = healthmd_protocol::encoding::canonical_json(&changed_journal).unwrap();
    assert_ne!(changed_bytes, before_journal);
    fs::write(&journal_path, &changed_bytes).unwrap();
    let (changed_view, _) =
        read_fixed_interrupted_android_raw_job(&client, job_id, format, frontier).unwrap();
    assert_eq!(changed_view, view);
    // The empty compiled-test listener scope bars any real bind even on a failed admission.
    let refused = SYNTHETIC_RESUME_LISTENER
        .scope(
            std::cell::RefCell::new(None),
            seal.resume(
                &client,
                0,
                planner.as_ref(),
                Duration::from_secs(private_seconds),
            ),
        )
        .await;
    assert!(matches!(refused, Err(ClientError::InvalidJob)));
    if let Some(launches) = &launches {
        assert_eq!(launches.load(Ordering::Relaxed), 0);
    }
    assert_eq!(read_counts(), before_counts);
    assert_eq!(fs::read(&record_path).unwrap(), before_record);
    assert_eq!(fs::read(&journal_path).unwrap(), changed_bytes);
    assert_eq!(fs::read(&pending).unwrap(), b"");
    assert!(!artifact.try_exists().unwrap());
    assert_unchanged_android_resume_artifact(&first_path, first_bytes, &metadata);

    fs::write(&journal_path, &before_journal).unwrap();
    assert_eq!(fs::read(&journal_path).unwrap(), before_journal);
    let (listener, stream, port) = bind_synthetic_android_listener().await;
    let resume = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        seal.resume(
            &client,
            port,
            planner.as_ref(),
            Duration::from_secs(private_seconds),
        ),
    );
    let finish = async {
        let mut channel = android_raw_export_peer(stream, owner_id, &trust, request).await?;
        open_android_raw_session(&mut channel, accepted, session, manifest).await;
        offer_android_raw_partition(&mut channel, session, &first, AlreadyCommitted).await;
        let reopened = client.v2_job_record(job_id).unwrap();
        assert_eq!(reopened.state, JobState::Preparing);
        assert_eq!(reopened.committed_partitions, 1);
        assert_eq!(reopened.committed_bytes, frontier);
        assert!(reopened.response_artifact.is_none());
        assert!(!pending.try_exists().unwrap());
        assert_unchanged_android_resume_artifact(&first_path, first_bytes, &metadata);
        offer_android_raw_partition(&mut channel, session, &remaining, Needed).await;
        send_android_raw_partition_chunks(&mut channel, session, &remaining, remaining_bytes).await;
        assert_eq!(fs::read(&second_path).unwrap(), remaining_bytes);
        assert_unchanged_android_resume_artifact(&first_path, first_bytes, &metadata);

        assert!(!artifact.try_exists().unwrap());
        assert!(
            client
                .v2_job_record(job_id)
                .unwrap()
                .response_artifact
                .is_none()
        );
        let finalize = v2::TransferFinalize {
            total_partitions: 2,
            final_partition_sha256: Some(remaining.sha256.clone()),
            ..fixture.finalize.clone()
        };
        channel
            .send_v2(&v2::Envelope::new(v2::Message::TransferFinalize(finalize)))
            .await
            .unwrap();
        #[cfg(unix)]
        if let Some(stalled) = comparison.as_mut().and_then(|value| value.stalled.as_mut()) {
            tokio::time::timeout(Duration::from_secs(7), stalled.ready.notified())
                .await
                .unwrap();
            assert!(!artifact.try_exists().unwrap());
            assert_eq!(
                fs::read_dir(client.layout.root.join(".storage-reservations"))
                    .unwrap()
                    .count(),
                1
            );
            if stalled.cancel {
                V2JobStore::new(client.layout.clone())
                    .unwrap()
                    .request_cancellation(job_id)
                    .unwrap();
            }
            let wait = Duration::from_secs(if stalled.cancel { 3 } else { 10 });
            assert_eq!(
                tokio::time::timeout(wait, stalled.reaped.recv())
                    .await
                    .unwrap(),
                Some(stalled.cancel)
            );
        }
        assert_eq!(
            channel.receive_v2().await.unwrap().message,
            v2::Message::TransferFinalAcknowledgement(v2::TransferFinalAcknowledgement {
                session_id: session.session_id,
                job_id,
                accepted: true,
                total_partitions: 2,
                total_bytes: byte_count,
                final_partition_sha256: Some(remaining.sha256.clone()),
                response_byte_count: Some(byte_count),
                response_sha256: Some(manifest.sha256.clone()),
                message: Some("Android export validated and committed.".into()),
            })
        );
        #[cfg(all(windows, target_arch = "x86_64"))]
        let _ = WINDOWS_KOTLIN_RAW_OBSERVER.try_with(|witness| {
            assert_eq!(witness.send.capacity(), witness.send.max_capacity());
            let mut before = witness.before_receive.borrow_mut();
            assert_eq!(before.try_recv(), Ok(witness.expected));
            assert_eq!(
                before.try_recv(),
                Err(tokio::sync::mpsc::error::TryRecvError::Empty)
            );
        });
        let awaiting = client.v2_job_record(job_id).unwrap();
        assert_eq!(awaiting.state, JobState::AwaitingPeerAcknowledgement);
        assert_eq!(awaiting.committed_bytes, byte_count);
        assert_eq!(awaiting.committed_partitions, 2);
        let published = awaiting.response_artifact.as_ref().unwrap();
        assert_eq!(published.status, expected_status);
        assert_eq!(published.sha256, manifest.sha256);
        assert_eq!(published.byte_count, byte_count);
        assert_eq!(fs::read(&artifact).unwrap(), fixture.snapshot);
        let recovered: serde_json::Value =
            serde_json::from_slice(&fs::read(&journal_path).unwrap()).unwrap();
        assert_eq!(
            recovered["committed_partitions"],
            json!([&first, &remaining])
        );
        for key in ["version", "request", "accepted", "session", "manifests"] {
            assert_eq!(recovered[key], journal[key]);
        }
        #[cfg(unix)]
        if let Some(comparison) = &mut comparison {
            if comparison.before_publication {
                assert_eq!(comparison.receiver.try_recv(), Ok(comparison.expected));
                assert_eq!(
                    comparison.receiver.try_recv(),
                    Err(tokio::sync::mpsc::error::TryRecvError::Empty)
                );
                assert_eq!(
                    fs::read_dir(client.layout.root.join(".storage-reservations"))
                        .unwrap()
                        .count(),
                    0
                );
            } else if comparison.expected == super::SyntheticRawSnapshotComparison::Matched {
                assert_eq!(comparison.receiver.capacity(), 1);
            }
        }
        #[cfg(unix)]
        if comparison
            .as_ref()
            .and_then(|value| value.stalled.as_ref())
            .is_some_and(|stalled| stalled.cancel)
        {
            assert_eq!(
                channel.receive_v2().await.unwrap().message,
                v2::Message::Cancel(v2::JobPayload { job_id })
            );
            channel
                .send_v2(&v2::Envelope::new(v2::Message::CancelAcknowledged(
                    v2::JobPayload { job_id },
                )))
                .await
                .unwrap();
            return Ok(awaiting);
        }
        channel
            .send_v2(&v2::Envelope::new(v2::Message::CompletionConfirmed(
                v2::JobPayload { job_id },
            )))
            .await
            .unwrap();
        Ok::<_, ClientError>(awaiting)
    };
    let resume_limit = if planner.is_some() {
        private_seconds + 22
    } else {
        10
    };
    let (result, source_result) = tokio::time::timeout(Duration::from_secs(resume_limit), async {
        tokio::join!(resume, finish)
    })
    .await
    .expect("bounded resumed Android transfer");
    let awaiting = source_result.unwrap_or_else(|error| {
        panic!("resumed synthetic raw transfer: receiver={result:?}, source={error:?}")
    });
    #[cfg(unix)]
    if comparison
        .as_ref()
        .and_then(|value| value.stalled.as_ref())
        .is_some_and(|stalled| stalled.cancel)
    {
        assert!(matches!(result, Err(ClientError::Cancelled)));
        assert_eq!(launches.unwrap().load(Ordering::Relaxed), 3);
        let cancelled = client.v2_job_record(job_id).unwrap();
        assert_eq!(cancelled.state, JobState::Cancelled);
        // Native cancellation removes the input spool and retains an already
        // published response until the job's normal expiry.
        assert_eq!(cancelled.response_artifact, awaiting.response_artifact);
        assert_eq!(fs::read(&artifact).unwrap(), fixture.snapshot);
        assert!(!spool.try_exists().unwrap());
        assert_eq!(
            fs::read(sibling.join("sentinel")).unwrap(),
            b"preserve unrelated synthetic spool"
        );
        assert_eq!(fs::read(identity_file).unwrap(), identity_bytes);
        assert!(
            !V2JobStore::new(client.layout.clone())
                .unwrap()
                .cancellation_requested(job_id)
        );
        return;
    }
    let result = result.unwrap();
    if let Some(launches) = launches {
        #[cfg(unix)]
        let expected_launches = 2 + usize::from(
            comparison
                .as_ref()
                .is_some_and(|comparison| comparison.runs_candidate_before_publication),
        );
        #[cfg(not(unix))]
        let expected_launches = 2;
        assert_eq!(launches.load(Ordering::Relaxed), expected_launches);
    }
    assert_eq!(result.port, port);
    assert_eq!(result.receipt.path, artifact);
    assert_eq!(result.receipt.byte_count, byte_count);
    assert_eq!(result.receipt.sha256, manifest.sha256);
    assert_eq!(result.receipt.status, expected_status);
    assert_eq!(
        result.receipt.product_id,
        v2::ProductId::AndroidProviderNativeSnapshotV1
    );
    assert_eq!(fs::read(&artifact).unwrap(), fixture.snapshot);
    let mut completed = client.v2_job_record(job_id).unwrap();
    assert_eq!(completed.state, JobState::Completed);
    assert_eq!(
        completed.message.as_deref(),
        Some("Android confirmed direct export completion.")
    );
    completed.state = awaiting.state;
    completed.updated_at = awaiting.updated_at;
    completed.message = awaiting.message.clone();
    assert_eq!(completed, awaiting);
    assert!(!spool.try_exists().unwrap());
    assert_eq!(
        fs::read(sibling.join("sentinel")).unwrap(),
        b"preserve unrelated synthetic spool"
    );
    assert_eq!(fs::read(identity_file).unwrap(), identity_bytes);
    #[cfg(all(windows, target_arch = "x86_64"))]
    if let Ok((mut events, expected)) = WINDOWS_KOTLIN_RAW_OBSERVER.try_with(|witness| {
        (
            witness.receive.borrow_mut().take().unwrap(),
            witness.expected,
        )
    }) {
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(45), events.recv())
                .await
                .unwrap(),
            Some(expected),
        );
        let cached = client
            .resume_android(
                job_id,
                Some(trust.installation_id.0),
                0,
                Duration::from_secs(5),
            )
            .await
            .unwrap();
        assert_eq!(cached.receipt, result.receipt);
        WINDOWS_KOTLIN_RAW_OBSERVER.with(|witness| {
            assert_eq!(witness.send.capacity(), witness.send.max_capacity());
            assert_eq!(
                witness.before_send.capacity(),
                witness.before_send.max_capacity()
            );
        });
        assert_eq!(
            events.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        );
    }
    #[cfg(unix)]
    if let Some(mut comparison) = comparison.filter(|comparison| !comparison.before_publication) {
        let comparison_seconds = if large { 190 } else { 20 };
        // Keep the synthetic response directory owned until the detached observer reads it.
        assert_eq!(
            tokio::time::timeout(
                Duration::from_secs(comparison_seconds),
                comparison.receiver.recv()
            )
            .await
            .unwrap(),
            Some(comparison.expected)
        );
        assert_eq!(
            fs::read_dir(client.layout.root.join(".storage-reservations"))
                .unwrap()
                .count(),
            0
        );
        if comparison.expected == super::SyntheticRawSnapshotComparison::Unavailable {
            assert_eq!(
                comparison.receiver.try_recv(),
                Err(tokio::sync::mpsc::error::TryRecvError::Empty)
            );
        }
    }
    let memory = credentials.0.lock().expect("memory credential lock");
    assert_eq!((memory.reads, memory.writes, memory.deletes), (6, 3, 0));
}

async fn deliver_synthetic_android_cancellation(
    client: &DirectClient<MemoryCredentials>,
    jobs: &V2JobStore,
    trust: &FakeMobileTrust,
    job_id: Uuid,
    acknowledge: bool,
) -> Result<(), ClientError> {
    let (listener, stream, port) = bind_synthetic_android_listener().await;
    let cancel = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.cancel_android_job(
            job_id,
            Some(trust.installation_id.0),
            port,
            Duration::from_secs(5),
        ),
    );
    let peer = async {
        let mut channel = authenticate_synthetic_android_source(
            stream,
            client.identity.installation_id,
            trust,
            None,
        )
        .await
        .expect("synthetic Android cancellation source must connect");
        assert_eq!(
            channel.receive_v2().await.unwrap().message,
            v2::Message::Cancel(v2::JobPayload { job_id })
        );
        assert!(jobs.cancellation_requested(job_id));
        assert_eq!(
            jobs.load(job_id).unwrap().state,
            JobState::CancellationPending
        );
        if acknowledge {
            channel
                .send_v2(&v2::Envelope::new(v2::Message::CancelAcknowledged(
                    v2::JobPayload { job_id },
                )))
                .await
                .unwrap();
            assert!(matches!(
                channel.receive_v2().await,
                Err(ClientError::Connection(_))
            ));
        }
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(cancel, peer)
    })
    .await
    .expect("bounded owned Android cancellation");
    result
}

async fn check_cancelled_interrupted_android_job(
    client: &DirectClient<MemoryCredentials>,
    credentials: &MemoryCredentials,
    trust: &FakeMobileTrust,
    paused: &V2JobRecord,
) {
    let job_id = paused.request.job_id;
    let jobs = V2JobStore::new(client.layout.clone()).unwrap();
    let spool = client
        .layout
        .v2_artifact_spools_dir()
        .join(job_id.to_string());
    let journal = spool.join("receiver-journal.json");
    let first = spool.join("partition-00000000.bin");
    let pending_partition = spool.join("pending.partition");
    let response = client
        .layout
        .v2_response_spools_dir()
        .join(job_id.to_string())
        .join("android-raw-snapshot.json");
    let directory = client.layout.v2_jobs_dir().join(job_id.to_string());
    let marker = directory.join("cancellation-requested");
    let record = directory.join("record.json");
    let journal_bytes = fs::read(&journal).unwrap();
    let first_bytes = fs::read(&first).unwrap();
    let first_metadata = fs::symlink_metadata(&first).unwrap();

    assert!(!marker.try_exists().unwrap());
    let interrupted =
        deliver_synthetic_android_cancellation(client, &jobs, trust, job_id, false).await;
    assert!(matches!(
        interrupted,
        Err(ClientError::CancellationPending(found)) if found == job_id
    ));
    let pending = jobs.load(job_id).unwrap();
    assert_eq!(pending.state, JobState::CancellationPending);
    assert_eq!(
        pending.message.as_deref(),
        Some("Cancellation is pending delivery to Android.")
    );
    assert_eq!(fs::read(&marker).unwrap(), b"cancel\n");
    assert_eq!(fs::read(&journal).unwrap(), journal_bytes);
    assert_unchanged_android_resume_artifact(&first, &first_bytes, &first_metadata);
    assert_eq!(fs::read(&pending_partition).unwrap(), b"");
    assert!(!response.try_exists().unwrap());

    let mut unchanged = paused.clone();
    unchanged.state = pending.state;
    unchanged.updated_at = pending.updated_at;
    unchanged.message = pending.message;
    assert_eq!(jobs.load(job_id).unwrap(), unchanged);

    deliver_synthetic_android_cancellation(client, &jobs, trust, job_id, true)
        .await
        .unwrap();
    let terminal = jobs.load(job_id).unwrap();
    assert_eq!(terminal.state, JobState::Cancelled);
    assert_eq!(
        terminal.message.as_deref(),
        Some("Android direct export was cancelled.")
    );
    unchanged.state = terminal.state;
    unchanged.updated_at = terminal.updated_at;
    unchanged.message.clone_from(&terminal.message);
    assert_eq!(terminal, unchanged);
    assert!(!marker.try_exists().unwrap());
    assert!(!spool.try_exists().unwrap());
    assert!(!response.try_exists().unwrap());

    let counts = || {
        let memory = credentials.0.lock().expect("memory credential lock");
        (memory.reads, memory.writes, memory.deletes)
    };
    let terminal_counts = counts();
    let terminal_bytes = fs::read(&record).unwrap();
    SYNTHETIC_RESUME_LISTENER
        .scope(
            std::cell::RefCell::new(None),
            client.cancel_android_job(
                job_id,
                Some(trust.installation_id.0),
                0,
                Duration::from_secs(5),
            ),
        )
        .await
        .unwrap();
    assert_eq!(counts(), terminal_counts);
    assert_eq!(fs::read(&record).unwrap(), terminal_bytes);
    assert!(!marker.try_exists().unwrap());
    assert!(!spool.try_exists().unwrap());
    assert!(!response.try_exists().unwrap());
}

async fn deliver_synthetic_legacy_cancellation(
    client: &DirectClient<MemoryCredentials>,
    jobs: &JobStore,
    trust: &FakeMobileTrust,
    job_id: Uuid,
    acknowledged_job: Option<Uuid>,
) -> Result<(), ClientError> {
    // This existing test helper only binds 127.0.0.1:0 and connects while owned.
    let (listener, stream, port) = bind_synthetic_android_listener().await;
    let cancel = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.cancel_job(
            job_id,
            Some(trust.installation_id.0),
            port,
            Duration::from_secs(5),
        ),
    );
    let peer = async {
        let (mut channel, reconnect) =
            authenticate_fake_mobile(stream, 1, &trust.display_name, None, Some(trust)).await;
        assert_eq!(
            channel.peer_installation_id,
            client.identity.installation_id.0
        );
        channel
            .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
                &reconnect,
                PeerPlatform::Ios,
                vec![1, 3],
                Some(DirectQueryCapabilities::current()),
            ))))
            .await
            .unwrap();
        let hello = receive_cli_hello(&mut channel).await;
        assert_eq!(hello.installation_id, client.identity.installation_id);
        let SecurePayload::Message(message) = channel.receive().await.unwrap() else {
            panic!("expected one legacy cancellation request");
        };
        assert!(matches!(*message, DirectMessage::Cancel(payload) if payload.job_id.0 == job_id));
        assert!(jobs.cancellation_requested(job_id));
        assert_eq!(
            jobs.load(job_id).unwrap().state,
            JobState::CancellationPending
        );
        if let Some(acknowledged_job) = acknowledged_job {
            channel
                .send(&DirectMessage::CancelAcknowledged(JobIdPayload {
                    job_id: SwiftUuid(acknowledged_job),
                }))
                .await
                .unwrap();
            assert!(matches!(
                channel.receive().await,
                Err(ClientError::Connection(_))
            ));
        }
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(cancel, peer)
    })
    .await
    .expect("bounded owned legacy cancellation");
    result
}

#[tokio::test]
#[allow(clippy::too_many_lines)]
async fn legacy_v1_cancel_stays_pending_until_exact_peer_acknowledgement() {
    let temporary = TempDir::new().unwrap();
    let credentials = MemoryCredentials::default();
    let client = test_client_with_credentials(&temporary, credentials.clone());
    let owner = client.identity.installation_id;
    let identity_path = client.layout.identity_path();
    let identity = fs::read(&identity_path).unwrap();
    let now = Utc::now().with_nanosecond(0).unwrap();
    let trust = FakeMobileTrust {
        installation_id: SwiftUuid(Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789ac001)),
        display_name: "Synthetic legacy iOS source".into(),
        reconnect_secret: vec![0x6d; 32],
    };
    let mut state = TrustState::empty(owner);
    state
        .save_client(TrustedClient {
            installation_id: trust.installation_id,
            display_name: trust.display_name.clone(),
            platform: Some(PeerPlatform::Ios),
            reconnect_secret: trust.reconnect_secret.clone(),
            paired_at: now,
            last_connected_at: now,
            wake: None,
        })
        .unwrap();
    client.trust_store.save(&state).await.unwrap();

    let job_id = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789ac002);
    let request = ExportRequest {
        protocol_version: 1,
        job_id: SwiftUuid(job_id),
        created_at: now,
        date_selection: DateSelection::AllAvailable(Empty {}),
        settings_policy: SettingsPolicy::RequestedDatesOnly,
        profile_reference: None,
        response_mode: healthmd_protocol::models::ResponseMode::RawJson,
        raw_profile: Some(RawProfile::CanonicalSourceRecordsV1),
        canonical_selection: None,
        destination: None,
    };
    let mut original = JobRecord::new(request);
    original.state = JobState::Paused;
    original.peer_binding = Some(PeerBinding {
        source_installation_id: trust.installation_id,
        destination_installation_id: owner,
    });
    original.session_id = Some(SwiftUuid(Uuid::from_u128(
        0x01234567_89ab_4cde_8012_3456789ac003,
    )));
    original.request_fingerprint =
        Some(healthmd_protocol::transfer::request_fingerprint(&original.request).unwrap());
    let jobs = JobStore::new(client.layout.clone()).unwrap();
    jobs.save(&original).unwrap();
    original = jobs.load(job_id).unwrap();
    assert_eq!(original.state, JobState::Paused);
    assert_eq!(
        original.expires_at - original.created_at,
        chrono::Duration::seconds(JOB_LIFETIME_SECONDS)
    );
    assert!(matches!(
        client.v2_job_record(job_id),
        Err(ClientError::JobNotFound)
    ));

    let directory = client.layout.jobs_dir().join(job_id.to_string());
    let marker = directory.join("cancellation-requested");
    let record_path = directory.join("record.json");
    let sentinels = [
        client.layout.corpus_sessions_dir().join(job_id.to_string()),
        client.layout.response_spools_dir().join(job_id.to_string()),
    ];
    for directory in &sentinels {
        fs::create_dir(directory).unwrap();
        fs::write(
            directory.join("sentinel"),
            b"preserve legacy synthetic state",
        )
        .unwrap();
    }
    let counts = || {
        let memory = credentials.0.lock().expect("memory credential lock");
        (memory.reads, memory.writes, memory.deletes)
    };
    assert_eq!(counts(), (0, 1, 0));
    assert!(!marker.try_exists().unwrap());
    client
        .request_job_cancellation(job_id, Some(trust.installation_id.0))
        .unwrap();
    assert_eq!(
        jobs.load(job_id).unwrap().state,
        JobState::CancellationPending
    );
    assert_eq!(fs::read(&marker).unwrap(), b"cancel\n");
    assert_eq!(counts(), (0, 1, 0));

    let interrupted =
        deliver_synthetic_legacy_cancellation(&client, &jobs, &trust, job_id, None).await;
    assert!(matches!(interrupted, Err(ClientError::CancellationPending(found)) if found == job_id));
    let pending = jobs.load(job_id).unwrap();
    assert_eq!(pending.state, JobState::CancellationPending);
    assert_eq!(
        pending.message.as_deref(),
        Some("Cancellation is pending delivery to the paired iPhone.")
    );
    assert_eq!(fs::read(&marker).unwrap(), b"cancel\n");
    assert_eq!(counts(), (1, 2, 0));
    let mut same = original.clone();
    same.state = pending.state;
    same.updated_at = pending.updated_at;
    same.message = pending.message.clone();
    assert_eq!(pending, same);

    drop(client);
    let client = test_client_with_credentials(&temporary, credentials.clone());
    assert_eq!(client.identity.installation_id, owner);
    assert_eq!(client.job_record(job_id).unwrap(), pending);
    deliver_synthetic_legacy_cancellation(&client, &jobs, &trust, job_id, Some(job_id))
        .await
        .unwrap();
    let terminal = jobs.load(job_id).unwrap();
    assert_eq!(terminal.state, JobState::Cancelled);
    assert_eq!(
        terminal.message.as_deref(),
        Some("Direct export cancelled by the CLI.")
    );
    same.state = terminal.state;
    same.updated_at = terminal.updated_at;
    same.message = terminal.message.clone();
    assert_eq!(terminal, same);
    assert!(!marker.try_exists().unwrap());
    assert_eq!(counts(), (2, 3, 0));

    let terminal_bytes = fs::read(&record_path).unwrap();
    SYNTHETIC_RESUME_LISTENER
        .scope(
            std::cell::RefCell::new(None),
            client.cancel_job(
                job_id,
                Some(trust.installation_id.0),
                0,
                Duration::from_secs(5),
            ),
        )
        .await
        .unwrap();
    assert_eq!(fs::read(&record_path).unwrap(), terminal_bytes);
    assert!(!marker.try_exists().unwrap());
    assert_eq!(counts(), (2, 3, 0));
    for directory in sentinels {
        assert_eq!(
            fs::read(directory.join("sentinel")).unwrap(),
            b"preserve legacy synthetic state"
        );
    }
    assert_eq!(fs::read(identity_path).unwrap(), identity);
}

// This generated-capable peer is confined to the existing cfg(test) fake-peer module.
async fn android_generated_confirmation_peer(
    stream: TcpStream,
    owner_id: SwiftUuid,
    trust: &FakeMobileTrust,
    request: &v2::ExportRequest,
) -> SecureChannel {
    let (mut channel, reconnect) =
        authenticate_fake_mobile(stream, 2, &trust.display_name, None, Some(trust)).await;
    assert_eq!(channel.peer_installation_id, owner_id.0);
    channel
        .send(&DirectMessage::Hello(Unlabeled::from(mobile_capabilities(
            &reconnect,
            PeerPlatform::Android,
            vec![2],
            None,
        ))))
        .await
        .unwrap();
    assert_eq!(
        receive_cli_hello(&mut channel).await.installation_id,
        owner_id
    );
    let mut source = android_source_hello(&reconnect);
    source.products.push(v2::ProductCapability {
        product_id: v2::ProductId::GeneratedFilesV1,
        artifact_schema: v2::ArtifactSchema {
            id: "healthmd.generated-files".into(),
            major: 1,
        },
        formats: vec![v2::ArtifactFormat::Markdown],
        providers: vec![],
        settings_policies: vec![v2::SettingsPolicy::SavedDeviceSettings],
        supports_resume: true,
    });
    channel
        .send_v2(&v2::Envelope::new(v2::Message::SourceHello(source)))
        .await
        .unwrap();
    let v2::Message::ExportRequest(received) = channel.receive_v2().await.unwrap().message else {
        panic!("expected the original generated-file export request");
    };
    assert_eq!(&received, request);
    assert_eq!(
        v2::request_fingerprint(&received).unwrap(),
        v2::request_fingerprint(request).unwrap()
    );
    channel
}

/// Public client recovery after ACK delivery but before source completion confirmation.
#[tokio::test]
async fn android_generated_resume_reconciles_retained_final_acknowledgement() {
    assert_android_generated_resume_preserves_committed_file(
        v2::FileWriteMode::Append,
        b"old",
        b"fresh",
        b"old\nfresh",
        None,
        None,
    )
    .await;
}

#[tokio::test]
async fn android_generated_markdown_update_reconciles_retained_final_acknowledgement() {
    // The historical UPDATE mode replaces the title and matching section, while
    // keeping unrelated user YAML and sections. Freeze its exact LF output.
    const BEFORE: &[u8] =
        b"---\nnote: keep\nlabel: before\n---\n# Old\n## Activity\nprevious\n## Journal\npersonal\n";
    const INCOMING: &[u8] =
        b"---\nlabel: after\nsource: generated\n---\n# New report\n## Activity\nfresh replacement\n## Sleep\nadded\n";
    const MERGED: &[u8] =
        b"---\nnote: keep\nlabel: after\nsource: generated\n---\n# New report\n## Activity\nfresh replacement\n## Journal\npersonal\n\n## Sleep\nadded\n\n";

    assert_android_generated_resume_preserves_committed_file(
        v2::FileWriteMode::MergeMarkdown,
        BEFORE,
        INCOMING,
        MERGED,
        None,
        None,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an explicitly pinned offline Node runtime and preview"]
async fn synthetic_private_android_replays_final_ack_and_reconciles_confirmation_only() {
    use super::android_runner::{
        SYNTHETIC_DESTINATION_ADMISSION_READS, SYNTHETIC_FINALIZATION_INVENTORY_READS,
        SYNTHETIC_GENERATED_COMMIT_COUNTS,
    };
    SYNTHETIC_FINALIZATION_INVENTORY_READS
        .scope(std::cell::Cell::new(0), async {
            SYNTHETIC_DESTINATION_ADMISSION_READS
                .scope(std::cell::Cell::new(0), async {
                    SYNTHETIC_GENERATED_COMMIT_COUNTS
                        .scope(std::cell::Cell::new((0, 0)), async {
                            Box::pin(assert_android_generated_resume_preserves_committed_file(
                                v2::FileWriteMode::Append,
                                b"old",
                                b"fresh",
                                b"old\nfresh",
                                None,
                                Some(private_direct_test_runner()),
                            ))
                            .await;
                            assert_eq!(
                                SYNTHETIC_GENERATED_COMMIT_COUNTS.with(std::cell::Cell::get),
                                (1, 1)
                            );
                        })
                        .await;
                    assert_eq!(
                        SYNTHETIC_DESTINATION_ADMISSION_READS.with(std::cell::Cell::get),
                        4
                    );
                })
                .await;
            assert_eq!(
                SYNTHETIC_FINALIZATION_INVENTORY_READS.with(std::cell::Cell::get),
                2
            );
        })
        .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an explicitly pinned offline Node runtime and preview"]
async fn synthetic_private_android_withholds_ack_for_crossed_generated_replay_artifact() {
    use super::android_runner::SYNTHETIC_CROSSED_GENERATED_COMMIT_REPLAY;

    SYNTHETIC_CROSSED_GENERATED_COMMIT_REPLAY
        .scope(
            std::cell::Cell::new(true),
            Box::pin(assert_android_generated_resume_preserves_committed_file(
                v2::FileWriteMode::Append,
                b"old",
                b"fresh",
                b"old\nfresh",
                None,
                Some(private_direct_test_runner()),
            )),
        )
        .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an explicitly pinned offline Node runtime and preview"]
async fn synthetic_android_generated_resume_replays_interrupted_commit_with_preview() {
    GeneratedReplayPreview {
        runner: private_direct_test_runner(),
        available: true,
    }
    .assert_encrypted_resume()
    .await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an explicitly pinned offline Node runtime and preview"]
async fn synthetic_android_generated_resume_survives_a_refused_preview() {
    let node = std::path::PathBuf::from(env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
    let package =
        std::path::PathBuf::from(env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
    let mut pins = measure_test_pins(&node, &package).unwrap();
    pins.package_sha256 = "0".repeat(64);
    let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
    GeneratedReplayPreview {
        runner,
        available: false,
    }
    .assert_encrypted_resume()
    .await;
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the protected native Windows slot and loader"]
async fn windows_native_generated_resume_compares_recovery_and_preserves_fallback() {
    let slot =
        std::path::PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let manifest = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    let wrong_manifest = "0".repeat(64);
    for (pin, available) in [(&manifest, true), (&wrong_manifest, false)] {
        let runner = PrivateExportResultRunner::from_installed_slot(&slot, &archive, pin).unwrap();
        GeneratedReplayPreview { runner, available }
            .assert_encrypted_resume()
            .await;
    }
}

struct GeneratedReplayPreview {
    #[cfg(unix)]
    runner: PrivateAndroidRunner,
    #[cfg(all(windows, target_arch = "x86_64"))]
    runner: PrivateExportResultRunner,
    available: bool,
}

impl GeneratedReplayPreview {
    #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
    async fn assert_encrypted_resume(&self) {
        use v2::FileWriteMode::{
            Append, MergeMarkdown, MergeMarkdownPreservingPreamble, Overwrite,
        };

        let previous =
            b"---\nowner: mine\n---\n# Personal\nMy preamble.\n## Sleep\nold\n## Journal\nkeep\n";
        let incoming = b"---\nsteps: 2\n---\n# Generated\nFresh preamble.\n## Sleep\nnew current section.\n## Activity\nnew recorded section.\n";
        assert_android_generated_resume_preserves_committed_file(
            Append,
            b"old",
            b"fresh",
            b"old\nfresh",
            Some(self),
            None,
        )
        .await;
        assert_android_generated_resume_preserves_committed_file(
            Overwrite,
            previous,
            incoming,
            incoming,
            Some(self),
            None,
        )
        .await;
        for (mode, preamble) in [
            (MergeMarkdown, "# Generated\nFresh preamble.\n"),
            (
                MergeMarkdownPreservingPreamble,
                "# Personal\nMy preamble.\n",
            ),
        ] {
            let committed = format!(
                "---\nowner: mine\nsteps: 2\n---\n{preamble}## Sleep\nnew current section.\n## Journal\nkeep\n\n## Activity\nnew recorded section.\n\n"
            );
            assert_android_generated_resume_preserves_committed_file(
                mode,
                previous,
                incoming,
                committed.as_bytes(),
                Some(self),
                None,
            )
            .await;
        }
    }

    async fn assert_stage_matches(
        &self,
        mode: v2::FileWriteMode,
        before: &[u8],
        source: &[u8],
        stage_bytes: usize,
        stage_sha256: &serde_json::Value,
    ) {
        #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
        let projected = self
            .runner
            .replay_synthetic_protected_generated_file_stage(
                mode,
                Some(before),
                source,
                Instant::now() + Duration::from_secs(30),
            )
            .await;
        #[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
        let projected: Result<serde_json::Value, ClientError> = {
            let _ = (mode, before, source);
            Err(ClientError::UnexpectedMessage)
        };
        if self.available {
            assert_eq!(
                projected.unwrap(),
                json!({"stageBytes": stage_bytes, "stageSha256": stage_sha256}),
                "protected stage for {mode:?}"
            );
        } else {
            assert!(matches!(projected, Err(ClientError::UnexpectedMessage)));
        }
    }

    async fn assert_retained_path_refused(
        &self,
        candidate: &v2::ArtifactManifest,
        retained: &[(Uuid, String)],
    ) {
        #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
        let projected = self
            .runner
            .replay_synthetic_generated_path_admission(
                (
                    candidate.artifact_id,
                    candidate.relative_path.as_deref().unwrap(),
                ),
                retained,
                Instant::now() + Duration::from_secs(30),
            )
            .await;
        #[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
        let projected: Result<serde_json::Value, ClientError> = {
            let _ = (candidate, retained);
            Err(ClientError::UnexpectedMessage)
        };
        if self.available {
            assert_eq!(projected.unwrap(), json!({"admitted": false}));
        } else {
            assert!(matches!(projected, Err(ClientError::UnexpectedMessage)));
        }
    }

    async fn project(
        &self,
        unix_role: &str,
        windows_role: &str,
        input: serde_json::Value,
    ) -> Option<serde_json::Value> {
        #[cfg(unix)]
        let projected = {
            let _ = windows_role;
            let deadline = Instant::now() + Duration::from_secs(15);
            tokio::time::timeout_at(
                deadline,
                self.runner.replay_synthetic_generated_file_projection(
                    json!({"version": 1, (unix_role): input}),
                    deadline,
                ),
            )
            .await
            .unwrap()
        };
        #[cfg(all(windows, target_arch = "x86_64"))]
        let projected = {
            let _ = unix_role;
            self.runner
                .replay(
                    json!({"version": 1, "role": windows_role, "input": input}),
                    Instant::now() + Duration::from_secs(30),
                    Duration::from_secs(10),
                    &CancellationToken::new(),
                )
                .await
        };
        #[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
        let projected: Result<serde_json::Value, ClientError> = {
            let _ = (unix_role, windows_role, input);
            Err(ClientError::UnexpectedMessage)
        };
        if self.available {
            Some(projected.unwrap())
        } else {
            assert!(matches!(projected, Err(ClientError::UnexpectedMessage)));
            None
        }
    }
}

#[allow(clippy::too_many_lines)]
async fn assert_android_generated_resume_preserves_committed_file(
    write_mode: v2::FileWriteMode,
    before: &[u8],
    payload: &[u8],
    committed: &[u8],
    preview: Option<&GeneratedReplayPreview>,
    transfer_runner: Option<PrivateAndroidRunner>,
) {
    use super::android_runner::SYNTHETIC_CROSSED_GENERATED_COMMIT_REPLAY;
    use crate::v2_receiver::{
        GeneratedFileCommitAction, SYNTHETIC_GENERATED_FILE_ACTION, SYNTHETIC_GENERATED_FILE_CUT,
    };
    use healthmd_protocol::transfer::sha256_hex;

    let temporary = TempDir::new().unwrap();
    let credentials = MemoryCredentials::default();
    let client = test_client_with_credentials(&temporary, credentials.clone());
    let phase_timeout = Duration::from_secs(if transfer_runner.is_some() { 15 } else { 5 });
    let phase_watchdog = phase_timeout + Duration::from_secs(5);
    let client = match transfer_runner {
        Some(runner) => client.with_private_android_runner(runner),
        None => client,
    };
    let interrupt_install = preview.is_some();
    let cross_replay = SYNTHETIC_CROSSED_GENERATED_COMMIT_REPLAY
        .try_with(std::cell::Cell::get)
        .unwrap_or(false);
    let now = Utc::now().with_nanosecond(0).unwrap();
    let trust = FakeMobileTrust {
        installation_id: SwiftUuid(Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789ac201)),
        display_name: "Synthetic Android generated source".into(),
        reconnect_secret: vec![0xa7; 32],
    };
    let mut trusted = TrustState::empty(client.identity.installation_id);
    trusted
        .save_client(TrustedClient {
            installation_id: trust.installation_id,
            display_name: trust.display_name.clone(),
            platform: Some(PeerPlatform::Android),
            reconnect_secret: trust.reconnect_secret.clone(),
            paired_at: now,
            last_connected_at: now,
            wake: None,
        })
        .unwrap();
    client.trust_store.save(&trusted).await.unwrap();
    let owner_id = client.identity.installation_id;
    let identity_bytes = fs::read(client.layout.identity_path()).unwrap();
    let destination_path = temporary.path().join("destination");
    fs::create_dir(&destination_path).unwrap();
    let destination = GeneratedDestination::open(&destination_path).unwrap();
    let destination_path = destination.root().to_path_buf();
    let target = destination_path.join("daily.md");
    fs::write(&target, before).unwrap();
    let target_before = fs::symlink_metadata(&target).unwrap();
    #[cfg(unix)]
    let mut original_target = fs::File::open(&target).unwrap();
    let destination_sibling = destination_path.join("untouched.txt");
    fs::write(&destination_sibling, b"unrelated synthetic destination").unwrap();
    let job_id = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789ac202);
    let request = v2::ExportRequest {
        job_id,
        created_at: now,
        expires_at: now + chrono::Duration::days(7),
        source_installation_id: trust.installation_id.0,
        date_selection: v2::DateSelection::Exact {
            start_date: "2026-07-23".into(),
            end_date: "2026-07-23".into(),
        },
        product: v2::ExportProduct::GeneratedFilesV1 {
            settings_policy: v2::SettingsPolicy::SavedDeviceSettings,
            profile_reference: None,
        },
        destination: Some(v2::DestinationBinding {
            binding_sha256: destination.binding_sha256().unwrap(),
            display_name: "Synthetic vault".into(),
        }),
    };
    let fingerprint = v2::request_fingerprint(&request).unwrap();
    let binding = v2::PeerBinding {
        source_installation_id: trust.installation_id.0,
        destination_installation_id: owner_id.0,
    };
    let accepted = v2::ExportAccepted {
        job_id,
        accepted_at: now,
        peer_binding: binding.clone(),
        product_id: v2::ProductId::GeneratedFilesV1,
        resolved_range: v2::ResolvedRange {
            start_date: "2026-07-23".into(),
            end_date: "2026-07-23".into(),
            time_zone_id: "UTC".into(),
        },
        provider_id: None,
        settings_snapshot_sha256: Some("2".repeat(64)),
        request_fingerprint: fingerprint.clone(),
    };
    let session = v2::TransferSession {
        session_id: Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789ac203),
        job_id,
        request_fingerprint: fingerprint.clone(),
        peer_binding: binding,
        partition_target_bytes: 32 * 1024 * 1024,
        created_at: now,
    };
    let payload_bytes = u64::try_from(payload.len()).unwrap();
    let digest = sha256_hex(payload);
    let manifest = v2::ArtifactManifest {
        job_id,
        artifact_id: Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789ac204),
        kind: v2::ArtifactKind::GeneratedFile,
        schema: v2::ArtifactSchema {
            id: "healthmd.generated-files".into(),
            major: 1,
        },
        media_type: "text/markdown; charset=utf-8".into(),
        byte_count: payload_bytes,
        sha256: digest.clone(),
        logical_checksum_sha256: None,
        relative_path: Some("daily.md".into()),
        write_mode: Some(write_mode),
        scoped_note_policy: None,
        snapshot_status: None,
        provider_id: None,
    };
    let partition = v2::TransferPartition {
        index: 0,
        transfer_id: Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789ac205),
        artifact_id: manifest.artifact_id,
        artifact_offset: 0,
        byte_count: payload_bytes,
        chunk_count: 1,
        sha256: digest.clone(),
        previous_sha256: None,
    };
    let finalize = v2::TransferFinalize {
        session_id: session.session_id,
        job_id,
        request_fingerprint: fingerprint,
        total_partitions: 1,
        total_bytes: payload_bytes,
        final_partition_sha256: Some(digest),
    };
    let spool = client
        .layout
        .v2_artifact_spools_dir()
        .join(job_id.to_string());
    let spool_sibling = client
        .layout
        .v2_artifact_spools_dir()
        .join("unrelated-synthetic");
    fs::create_dir_all(&spool_sibling).unwrap();
    fs::write(spool_sibling.join("sentinel"), b"preserve unrelated spool").unwrap();
    assert!(matches!(
        client.v2_job_record(job_id),
        Err(ClientError::JobNotFound)
    ));

    let (listener, stream, initial_port) = bind_synthetic_android_listener().await;
    let export = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.export_android(
            request.clone(),
            Some(destination_path.clone()),
            Some(trust.installation_id.0),
            initial_port,
            phase_timeout,
        ),
    );
    let export = async {
        if interrupt_install {
            SYNTHETIC_GENERATED_FILE_CUT.scope(job_id, export).await
        } else {
            export.await
        }
    };
    let disconnect = async {
        let mut channel =
            android_generated_confirmation_peer(stream, owner_id, &trust, &request).await;
        // These existing helpers send only typed session/manifest/partition messages;
        // no raw snapshot metadata is introduced into the generated-file transfer.
        open_android_raw_session(&mut channel, &accepted, &session, &manifest).await;
        offer_android_raw_partition(
            &mut channel,
            &session,
            &partition,
            v2::TransferDispositionKind::Needed,
        )
        .await;
        send_android_raw_partition_chunks(&mut channel, &session, &partition, payload).await;
        assert_unchanged_android_resume_artifact(&target, before, &target_before);
        channel
            .send_v2(&v2::Envelope::new(v2::Message::TransferFinalize(
                finalize.clone(),
            )))
            .await
            .unwrap();
        if interrupt_install {
            assert!(matches!(
                channel.receive_v2_payload().await,
                Err(ClientError::Connection(_))
            ));
            return None;
        }
        let v2::Message::TransferFinalAcknowledgement(ack) =
            channel.receive_v2().await.unwrap().message
        else {
            panic!("expected actual generated-file final acknowledgement");
        };
        assert_eq!(
            client.v2_job_record(job_id).unwrap().state,
            JobState::AwaitingPeerAcknowledgement
        );
        assert_eq!(fs::read(&target).unwrap(), committed);
        let installed = fs::symlink_metadata(&target).unwrap();
        channel
            .send_v2(&v2::Envelope::new(v2::Message::ArtifactManifest(
                manifest.clone(),
            )))
            .await
            .unwrap();
        offer_android_raw_partition(
            &mut channel,
            &session,
            &partition,
            v2::TransferDispositionKind::AlreadyCommitted,
        )
        .await;
        channel
            .send_v2(&v2::Envelope::new(v2::Message::TransferFinalize(
                finalize.clone(),
            )))
            .await
            .unwrap();
        if cross_replay {
            assert!(matches!(
                channel.receive_v2_payload().await,
                Err(ClientError::Connection(_))
            ));
            assert!(!SYNTHETIC_CROSSED_GENERATED_COMMIT_REPLAY.with(std::cell::Cell::get));
        } else {
            assert_eq!(
                channel.receive_v2().await.unwrap().message,
                v2::Message::TransferFinalAcknowledgement(ack.clone())
            );
        }
        assert_unchanged_android_resume_artifact(&target, committed, &installed);
        // ACK reception is the barrier. Do not send CompletionConfirmed.
        drop(channel);
        Some(ack)
    };
    let (result, ack) =
        tokio::time::timeout(phase_watchdog, async { tokio::join!(export, disconnect) })
            .await
            .expect("bounded initial generated-file public transfer");
    assert!(matches!(result, Err(ClientError::ExportPaused(id)) if id == job_id));
    let stage = spool.join(format!("commit-{}.stage", manifest.artifact_id));
    let journal_path = spool.join("receiver-journal.json");
    let receipt_path = client
        .layout
        .v2_response_spools_dir()
        .join(job_id.to_string())
        .join("file-receipt.json");
    let (ack, client) = if let Some(ack) = ack {
        (ack, client)
    } else {
        let paused = client.v2_job_record(job_id).unwrap();
        assert_eq!(paused.state, JobState::Paused);
        assert_eq!(paused.committed_partitions, 1);
        assert_eq!(paused.committed_bytes, payload_bytes);
        assert!(paused.response_artifact.is_none() && !receipt_path.exists());
        let stage_bytes = fs::read(&stage).unwrap();
        assert_eq!(stage_bytes, committed);
        let stage_metadata = fs::symlink_metadata(&stage).unwrap();
        let source = spool.join(format!("artifact-{}.bin", manifest.artifact_id));
        let assembled = fs::read(&source).unwrap();
        assert_eq!(assembled, payload);
        let source_metadata = fs::symlink_metadata(&source).unwrap();
        let installed = fs::read(&target).unwrap();
        assert_eq!(installed, committed);
        let metadata = fs::symlink_metadata(&target).unwrap();
        let journal_bytes = fs::read(&journal_path).unwrap();
        let journal: serde_json::Value = serde_json::from_slice(&journal_bytes).unwrap();
        let plan = &journal["commit_plans"][manifest.artifact_id.to_string()];
        assert_eq!(plan["committed"], false);
        assert_eq!(plan["before_sha256"], sha256_hex(before));
        assert_eq!(plan["after_sha256"], sha256_hex(&stage_bytes));
        let preview = preview.unwrap();
        preview
            .assert_stage_matches(
                write_mode,
                before,
                &assembled,
                stage_bytes.len(),
                &plan["after_sha256"],
            )
            .await;
        assert_unchanged_android_resume_artifact(&stage, &stage_bytes, &stage_metadata);
        assert_unchanged_android_resume_artifact(&source, &assembled, &source_metadata);
        let projected = preview
            .project(
                "generatedFileCommit",
                "direct_generated_file_commit",
                json!({
                    "beforeSha256": plan["before_sha256"],
                    "afterSha256": plan["after_sha256"],
                    "currentSha256": sha256_hex(&installed),
                }),
            )
            .await;
        assert_eq!(fs::read(&journal_path).unwrap(), journal_bytes);
        assert_unchanged_android_resume_artifact(&target, committed, &metadata);

        drop(client);
        let reopened = test_client_with_credentials(&temporary, credentials.clone());
        assert_eq!(reopened.v2_job_record(job_id).unwrap(), paused);
        let mut alias = manifest.clone();
        alias.artifact_id = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789ac206);
        alias.relative_path = Some("DAILY.MD".into());
        let retained = crate::v2_receiver::V2ArtifactReceiver::new(
            reopened.layout.clone(),
            V2JobStore::new(reopened.layout.clone()).unwrap(),
        )
        .retained_generated_path_inventory_for_test(job_id)
        .unwrap();
        assert_eq!(retained, [(manifest.artifact_id, "daily.md".to_owned())]);
        preview
            .assert_retained_path_refused(&alias, &retained)
            .await;
        assert_eq!(fs::read(&journal_path).unwrap(), journal_bytes);
        assert_android_encrypted_alias_refused(
            &reopened, &trust, &request, &accepted, &session, &alias,
        )
        .await;
        assert_eq!(fs::read(&journal_path).unwrap(), journal_bytes);
        assert!(
            reopened
                .v2_job_record(job_id)
                .unwrap()
                .response_artifact
                .is_none()
        );
        assert!(!receipt_path.exists());
        assert_unchanged_android_resume_artifact(&target, committed, &metadata);
        assert_eq!(fs::read(&stage).unwrap(), committed);
        drop(reopened);
        let reopened = test_client_with_credentials(&temporary, credentials);
        let (listener, stream, port) = bind_synthetic_android_listener().await;
        let resume = SYNTHETIC_RESUME_LISTENER.scope(
            std::cell::RefCell::new(Some(listener)),
            reopened.resume_android(job_id, Some(trust.installation_id.0), port, phase_timeout),
        );
        let resume =
            SYNTHETIC_GENERATED_FILE_ACTION.scope((job_id, std::cell::Cell::new(None)), async {
                let result = resume.await;
                let decision =
                    SYNTHETIC_GENERATED_FILE_ACTION.with(|(_, observation)| observation.get());
                (result, decision)
            });
        let finalize_retained_partition = async {
            let mut channel =
                android_generated_confirmation_peer(stream, owner_id, &trust, &request).await;
            open_android_raw_session(&mut channel, &accepted, &session, &manifest).await;
            offer_android_raw_partition(
                &mut channel,
                &session,
                &partition,
                v2::TransferDispositionKind::AlreadyCommitted,
            )
            .await;
            channel
                .send_v2(&v2::Envelope::new(v2::Message::TransferFinalize(
                    finalize.clone(),
                )))
                .await
                .unwrap();
            let v2::Message::TransferFinalAcknowledgement(ack) =
                channel.receive_v2().await.unwrap().message
            else {
                panic!("expected final acknowledgment after generated-file replay");
            };
            ack
        };
        let ((result, decision), ack) = tokio::time::timeout(phase_watchdog, async {
            tokio::join!(resume, finalize_retained_partition)
        })
        .await
        .expect("bounded cold generated-file replay");
        assert!(matches!(result, Err(ClientError::ExportPaused(id)) if id == job_id));
        assert_eq!(decision, Some(GeneratedFileCommitAction::AlreadyInstalled));
        if let Some(projected) = projected {
            assert_eq!(projected, json!({"action": "already_installed"}));
        }
        assert_unchanged_android_resume_artifact(&target, committed, &metadata);
        (ack, reopened)
    };
    assert!(ack.accepted);
    assert_eq!(ack.job_id, job_id);
    assert_eq!(ack.session_id, session.session_id);
    assert_eq!(ack.total_partitions, 1);
    assert_eq!(ack.total_bytes, payload_bytes);
    assert_eq!(ack.final_partition_sha256, finalize.final_partition_sha256);
    let awaiting = client.v2_job_record(job_id).unwrap();
    assert_eq!(awaiting.state, JobState::AwaitingPeerAcknowledgement);
    assert_eq!(awaiting.request, request);
    assert_eq!(
        awaiting.destination_root.as_deref(),
        destination_path.to_str()
    );
    assert_eq!(awaiting.peer_binding.as_ref(), Some(&session.peer_binding));
    assert_eq!(awaiting.session_id, Some(session.session_id));
    assert_eq!(awaiting.committed_partitions, 1);
    assert_eq!(awaiting.committed_bytes, payload_bytes);
    assert!(awaiting.failure.is_none());
    let descriptor = awaiting.response_artifact.as_ref().unwrap();
    assert_eq!(descriptor.product_id, v2::ProductId::GeneratedFilesV1);
    assert_eq!(descriptor.status, "success");
    assert_eq!(descriptor.path, receipt_path.to_str().unwrap());
    let receipt_bytes = fs::read(&receipt_path).unwrap();
    assert_eq!(
        descriptor.byte_count,
        u64::try_from(receipt_bytes.len()).unwrap()
    );
    assert_eq!(descriptor.sha256, sha256_hex(&receipt_bytes));
    assert_eq!(ack.response_byte_count, Some(descriptor.byte_count));
    assert_eq!(ack.response_sha256.as_ref(), Some(&descriptor.sha256));
    let receipt: serde_json::Value = serde_json::from_slice(&receipt_bytes).unwrap();
    assert_eq!(
        receipt,
        json!({
            "schema": "healthmd.android_direct_file_receipt", "schema_version": 1,
            "platform": "android", "job_id": job_id, "status": "success",
            "destination_path": destination_path, "files_written": 1,
            "relative_paths": ["daily.md"],
            "message": "Android export files were committed to the explicit destination."
        })
    );
    let exact_receipt = format!(
        concat!(
            "{{\"destination_path\":{},\"files_written\":1,\"job_id\":\"{}\",",
            "\"message\":\"Android export files were committed to the explicit destination.\",",
            "\"platform\":\"android\",\"relative_paths\":[\"daily.md\"],",
            "\"schema\":\"healthmd.android_direct_file_receipt\",\"schema_version\":1,",
            "\"status\":\"success\"}}"
        ),
        serde_json::to_string(&destination_path).unwrap(),
        job_id,
    );
    assert_eq!(receipt_bytes, exact_receipt.as_bytes());
    if let Some(preview) = preview
        && let Some(projected) = preview
            .project(
                "generatedFileReceipt",
                "direct_generated_file_receipt",
                json!({
                    "jobId": job_id,
                    "destinationPath": destination_path,
                    "writtenPaths": ["daily.md"],
                    "skippedPaths": [],
                }),
            )
            .await
    {
        #[cfg(unix)]
        let expected = json!({"receipt": exact_receipt});
        #[cfg(all(windows, target_arch = "x86_64"))]
        let expected = json!({"receiptBytes": receipt_bytes.len(), "receiptSha256": sha256_hex(&receipt_bytes)});
        #[cfg(not(any(unix, all(windows, target_arch = "x86_64"))))]
        let expected = unreachable!("no generated preview on this target");
        assert_eq!(projected, expected);
    }
    let receipt_metadata = fs::symlink_metadata(&receipt_path).unwrap();
    let target_metadata = fs::symlink_metadata(&target).unwrap();
    #[cfg(unix)]
    {
        use std::{io::Read as _, os::unix::fs::MetadataExt as _};

        let mut prior = Vec::new();
        original_target.read_to_end(&mut prior).unwrap();
        assert_eq!(prior, before);
        assert_eq!(target_metadata.dev(), target_before.dev());
        assert_ne!(target_metadata.ino(), target_before.ino());
    }
    assert!(spool.join("partition-00000000.bin").is_file());
    assert!(spool.join("receiver-journal.json").is_file());
    assert!(stage.is_file());
    assert_eq!(fs::read(&stage).unwrap(), committed);
    assert_eq!(
        fs::read(spool.join("partition-00000000.bin")).unwrap(),
        payload
    );
    let journal: serde_json::Value =
        serde_json::from_slice(&fs::read(journal_path).unwrap()).unwrap();
    let artifact_id = manifest.artifact_id.to_string();
    assert_eq!(journal["manifests"][&artifact_id], json!(manifest));
    assert_eq!(journal["session"], json!(session));
    assert_eq!(journal["committed_partitions"], json!([partition]));
    assert!(journal.get("scoped_daily_note_version").is_none());
    assert_eq!(
        journal["commit_plans"][&artifact_id],
        json!({
            "artifact_id": manifest.artifact_id,
            "relative_path": "daily.md",
            "before_sha256": sha256_hex(before),
            "after_sha256": sha256_hex(committed),
            "stage_path": stage,
            "committed": true,
        })
    );

    let (listener, stream, resume_port) = bind_synthetic_android_listener().await;
    let resume = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.resume_android(
            job_id,
            Some(trust.installation_id.0),
            resume_port,
            phase_timeout,
        ),
    );
    let confirm = async {
        let mut channel =
            android_generated_confirmation_peer(stream, owner_id, &trust, &request).await;
        // Send no acceptance, session, manifest, partition or finalize on this connection.
        channel
            .send_v2(&v2::Envelope::new(v2::Message::CompletionConfirmed(
                v2::JobPayload { job_id },
            )))
            .await
            .unwrap();
        assert!(matches!(
            channel.receive_v2_payload().await,
            Err(ClientError::Connection(_))
        ));
    };
    let (result, ()) =
        tokio::time::timeout(phase_watchdog, async { tokio::join!(resume, confirm) })
            .await
            .expect("bounded public generated-file confirmation-only resume");
    let result = result.unwrap();
    assert_eq!(result.port, resume_port);
    assert_eq!(result.receipt.path, receipt_path);
    assert_eq!(result.receipt.byte_count, descriptor.byte_count);
    assert_eq!(result.receipt.sha256, descriptor.sha256);
    assert_eq!(result.receipt.product_id, descriptor.product_id);
    assert_eq!(result.receipt.status, descriptor.status);
    assert_unchanged_android_resume_artifact(&receipt_path, &receipt_bytes, &receipt_metadata);
    assert_unchanged_android_resume_artifact(&target, committed, &target_metadata);
    assert_eq!(
        fs::read(&destination_sibling).unwrap(),
        b"unrelated synthetic destination"
    );
    assert_eq!(
        fs::read(spool_sibling.join("sentinel")).unwrap(),
        b"preserve unrelated spool"
    );
    assert!(!spool.try_exists().unwrap());
    assert_eq!(
        fs::read(client.layout.identity_path()).unwrap(),
        identity_bytes
    );
    let completed = client.v2_job_record(job_id).unwrap();
    let mut expected = awaiting.clone();
    assert!(completed.updated_at >= awaiting.updated_at);
    expected.state = JobState::Completed;
    expected.updated_at = completed.updated_at;
    expected.message = Some("Android confirmed direct export completion.".into());
    assert_eq!(completed, expected);
}

async fn assert_android_encrypted_alias_refused(
    client: &DirectClient<MemoryCredentials>,
    trust: &FakeMobileTrust,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
    session: &v2::TransferSession,
    alias: &v2::ArtifactManifest,
) {
    let (listener, stream, port) = bind_synthetic_android_listener().await;
    let resume = SYNTHETIC_RESUME_LISTENER.scope(
        std::cell::RefCell::new(Some(listener)),
        client.resume_android(
            request.job_id,
            Some(trust.installation_id.0),
            port,
            Duration::from_secs(5),
        ),
    );
    let offer = async {
        let mut channel = android_generated_confirmation_peer(
            stream,
            client.identity.installation_id,
            trust,
            request,
        )
        .await;
        open_android_raw_session(&mut channel, accepted, session, alias).await;
        assert!(matches!(
            channel.receive_v2_payload().await,
            Err(ClientError::Connection(_))
        ));
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(resume, offer)
    })
    .await
    .unwrap();
    assert!(matches!(
        result,
        Err(ClientError::InvalidTransfer(reason)) if reason == "generated artifact destination collision"
    ));
}
