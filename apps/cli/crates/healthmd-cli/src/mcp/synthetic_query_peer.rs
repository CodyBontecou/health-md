use std::time::Duration;

use healthmd_client::{
    packet::PacketConnection,
    secure_channel::{SecureChannel, SecurePayload},
    trust::TrustedClient,
};
use healthmd_protocol::{
    crypto,
    encoding::SwiftUuid,
    wire::{
        DirectMessage, DirectQueryCapabilities, PairingRequest, PeerCapabilities, PeerPlatform,
        SyncPacket, TransferCapabilities, Unlabeled,
    },
};
use tokio::{
    net::TcpStream,
    time::{sleep, timeout},
};

#[cfg(feature = "private-oauth-discovery-shadow")]
pub(super) async fn paired_channel(
    port: u16,
    peer: &TrustedClient,
    owner: SwiftUuid,
) -> SecureChannel {
    paired_channel_with_wait(port, peer, owner, Duration::from_secs(6)).await
}

#[cfg(any(
    feature = "private-oauth-discovery-shadow",
    all(unix, feature = "private-mcp-encrypted-fixture")
))]
pub(super) async fn paired_channel_with_wait(
    port: u16,
    peer: &TrustedClient,
    owner: SwiftUuid,
    wait: Duration,
) -> SecureChannel {
    paired_channel_with_query_capabilities(
        port,
        peer,
        owner,
        wait,
        DirectQueryCapabilities::current(),
    )
    .await
}

pub(super) async fn paired_channel_with_query_capabilities(
    port: u16,
    peer: &TrustedClient,
    owner: SwiftUuid,
    wait: Duration,
    query: DirectQueryCapabilities,
) -> SecureChannel {
    let stream = timeout(wait, async {
        loop {
            if let Ok(stream) = TcpStream::connect(("127.0.0.1", port)).await {
                break stream;
            }
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let (private_key, public_key) = crypto::ephemeral_key_pair().unwrap();
    let nonce = crypto::random_bytes::<32>().unwrap();
    let mut packet = PacketConnection::new(stream);
    packet
        .send(&SyncPacket::PairingRequest(Unlabeled::from(
            PairingRequest {
                protocol_version: 1,
                device_name: peer.display_name.clone(),
                client_public_key: public_key.to_vec(),
                client_nonce: nonce.to_vec(),
                code_verifier: Vec::new(),
                client_installation_id: Some(peer.installation_id),
                trusted_verifier: Some(
                    crypto::trusted_client_verifier(
                        &peer.reconnect_secret,
                        peer.installation_id.0,
                        &public_key,
                        &nonce,
                    )
                    .to_vec(),
                ),
            },
        )))
        .await
        .unwrap();
    let SyncPacket::PairingResponse(Unlabeled { value }) = packet.receive().await.unwrap() else {
        panic!("encrypted synthetic reconnect refused");
    };
    assert_eq!(value.mac_installation_id, Some(owner));
    let expected = crypto::trusted_server_verifier(
        &peer.reconnect_secret,
        peer.installation_id.0,
        &public_key,
        &nonce,
        owner.0,
        &value.server_public_key,
        &value.server_nonce,
    );
    assert!(crypto::constant_time_equal(
        value.authentication_verifier.as_deref().unwrap(),
        &expected
    ));
    let shared = crypto::x25519_shared_secret(&private_key, &value.server_public_key).unwrap();
    let session = crypto::session_key(&shared, &nonce, &value.server_nonce);
    let mut channel = SecureChannel::new(packet, session, owner.0, value.mac_name);
    channel
        .send(&DirectMessage::Hello(Unlabeled::from(PeerCapabilities {
            export_history_observation_versions: None,
            scoped_daily_note_versions: None,
            protocol_versions: vec![1, 3],
            platform: PeerPlatform::Ios,
            installation_id: peer.installation_id,
            supported_raw_profiles: Vec::new(),
            supports_durable_jobs: false,
            supports_canonical_extraction: false,
            transfer: TransferCapabilities::default(),
            query: Some(query),
            wake: None,
        })))
        .await
        .unwrap();
    let SecurePayload::Message(message) = channel.receive().await.unwrap() else {
        panic!("expected native hello");
    };
    assert!(
        matches!(*message, DirectMessage::Hello(Unlabeled { value }) if value.installation_id == owner)
    );
    channel
}
