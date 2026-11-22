use std::time::Duration;

use healthmd_protocol::{MAXIMUM_PACKET_BYTES, wire::SyncPacket};
use socket2::{SockRef, TcpKeepalive};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;

use crate::ClientError;

/// Idle time before the first TCP keepalive probe on a direct socket.
const TCP_KEEPALIVE_IDLE: Duration = Duration::from_secs(10);
/// Delay between keepalive probes once the idle threshold passes.
const TCP_KEEPALIVE_INTERVAL: Duration = Duration::from_secs(5);
/// Keepalive probes lost before the kernel declares the connection dead (Unix).
#[cfg(unix)]
const TCP_KEEPALIVE_RETRIES: u32 = 3;

pub struct PacketConnection {
    stream: TcpStream,
    maximum_packet_bytes: usize,
    prefix: [u8; 8],
    prefix_read: usize,
    payload: Vec<u8>,
    payload_read: usize,
}

impl PacketConnection {
    #[must_use]
    pub fn new(stream: TcpStream) -> Self {
        // Hardening only: a mobile source that silently disappears (sleep, Wi-Fi/Tailscale
        // roam, process death without a clean close) leaves the accepted socket half-open.
        // Kernel keepalives bound that state so command listeners do not wait on a peer
        // that will never speak again. Failures degrade to the deployed no-keepalive
        // behavior instead of breaking an otherwise usable connection.
        let _ = stream.set_nodelay(true);
        let keepalive = TcpKeepalive::new()
            .with_time(TCP_KEEPALIVE_IDLE)
            .with_interval(TCP_KEEPALIVE_INTERVAL);
        #[cfg(unix)]
        let keepalive = keepalive.with_retries(TCP_KEEPALIVE_RETRIES);
        let _ = SockRef::from(&stream).set_tcp_keepalive(&keepalive);
        Self::with_maximum(stream, MAXIMUM_PACKET_BYTES)
    }

    const fn with_maximum(stream: TcpStream, maximum_packet_bytes: usize) -> Self {
        Self {
            stream,
            maximum_packet_bytes,
            prefix: [0; 8],
            prefix_read: 0,
            payload: Vec::new(),
            payload_read: 0,
        }
    }

    /// Send one eight-byte-length-prefixed Swift JSON packet.
    ///
    /// # Errors
    ///
    /// Returns an error if encoding fails, the packet is oversized, or TCP writing fails.
    pub async fn send(&mut self, packet: &SyncPacket) -> Result<(), ClientError> {
        let payload = serde_json::to_vec(packet).map_err(|_| ClientError::MalformedPacket)?;
        if payload.is_empty() || payload.len() > self.maximum_packet_bytes {
            return Err(ClientError::FrameTooLarge);
        }
        let length = u64::try_from(payload.len()).map_err(|_| ClientError::FrameTooLarge)?;
        self.stream
            .write_all(&length.to_be_bytes())
            .await
            .map_err(connection_error)?;
        self.stream
            .write_all(&payload)
            .await
            .map_err(connection_error)?;
        self.stream.flush().await.map_err(connection_error)
    }

    #[cfg(test)]
    pub(crate) async fn write_test_fragment(&mut self, bytes: &[u8]) -> Result<(), ClientError> {
        self.stream.write_all(bytes).await.map_err(connection_error)
    }

    #[cfg(test)]
    pub(crate) fn has_partial_read(&self) -> bool {
        self.prefix_read > 0
    }

    /// Receive one bounded eight-byte-length-prefixed Swift JSON packet.
    ///
    /// A caller can drop the receive future during an idle poll and resume at
    /// the same byte offset on its next call.
    ///
    /// # Errors
    ///
    /// Returns an error for EOF, malformed/oversized framing, invalid JSON, or TCP failure.
    pub async fn receive(&mut self) -> Result<SyncPacket, ClientError> {
        read_packet_bytes(&mut self.stream, &mut self.prefix, &mut self.prefix_read).await?;
        if self.payload.is_empty() {
            let length = usize::try_from(u64::from_be_bytes(self.prefix))
                .map_err(|_| ClientError::FrameTooLarge)?;
            if length == 0 || length > self.maximum_packet_bytes {
                return Err(ClientError::FrameTooLarge);
            }
            self.payload.resize(length, 0);
        }
        read_packet_bytes(&mut self.stream, &mut self.payload, &mut self.payload_read).await?;
        let packet =
            serde_json::from_slice(&self.payload).map_err(|_| ClientError::MalformedPacket);
        self.prefix_read = 0;
        self.payload.clear();
        self.payload_read = 0;
        packet
    }
}

async fn read_packet_bytes(
    stream: &mut TcpStream,
    bytes: &mut [u8],
    read: &mut usize,
) -> Result<(), ClientError> {
    while *read < bytes.len() {
        let count = stream
            .read(&mut bytes[*read..])
            .await
            .map_err(connection_error)?;
        if count == 0 {
            return Err(connection_error(std::io::ErrorKind::UnexpectedEof.into()));
        }
        *read += count;
    }
    Ok(())
}

#[allow(clippy::needless_pass_by_value)]
fn connection_error(error: std::io::Error) -> ClientError {
    ClientError::Connection(error.to_string())
}

#[cfg(test)]
mod tests {
    use healthmd_protocol::wire::SyncPacket;
    use tokio::net::TcpListener;

    use super::*;

    #[tokio::test]
    async fn packet_round_trips_across_split_tcp_stream() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let client = tokio::spawn(TcpStream::connect(address));
        let (server, _) = listener.accept().await.unwrap();
        let client = client.await.unwrap().unwrap();
        let mut sender = PacketConnection::new(client);
        let mut receiver = PacketConnection::new(server);
        let packet = SyncPacket::PairingRejected(
            healthmd_protocol::wire::PairingRejected {
                reason: "test".into(),
            }
            .into(),
        );

        sender.send(&packet).await.unwrap();
        assert_eq!(receiver.receive().await.unwrap(), packet);
    }

    #[tokio::test]
    async fn cancelled_reads_resume_split_prefix_and_payload() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let client = tokio::spawn(TcpStream::connect(address));
        let (server, _) = listener.accept().await.unwrap();
        let mut sender = client.await.unwrap().unwrap();
        let mut receiver = PacketConnection::new(server);
        let packet = SyncPacket::PairingRejected(
            healthmd_protocol::wire::PairingRejected {
                reason: "test".into(),
            }
            .into(),
        );
        let payload = serde_json::to_vec(&packet).unwrap();
        let prefix = u64::try_from(payload.len()).unwrap().to_be_bytes();
        let window = Duration::from_millis(50);
        sender.write_all(&prefix[..3]).await.unwrap();
        assert!(
            tokio::time::timeout(window, receiver.receive())
                .await
                .is_err()
        );
        assert_eq!(receiver.prefix_read, 3);
        sender.write_all(&prefix[3..]).await.unwrap();
        sender.write_all(&payload[..6]).await.unwrap();
        assert!(
            tokio::time::timeout(window, receiver.receive())
                .await
                .is_err()
        );
        assert_eq!(receiver.prefix_read, 8);
        assert_eq!(receiver.payload_read, 6);
        sender.write_all(&payload[6..]).await.unwrap();
        let mut sender = PacketConnection::new(sender);
        sender.send(&packet).await.unwrap();
        assert_eq!(receiver.receive().await.unwrap(), packet);
        assert_eq!(receiver.receive().await.unwrap(), packet);
    }

    #[tokio::test]
    async fn new_applies_transport_hardening_socket_options() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let client = tokio::spawn(TcpStream::connect(address));
        let (server, _) = listener.accept().await.unwrap();
        let hardened = PacketConnection::new(server);

        assert!(hardened.stream.nodelay().unwrap());
        let socket = SockRef::from(&hardened.stream);
        assert!(
            socket.keepalive().unwrap(),
            "accepted direct sockets must probe silent peers"
        );
        #[cfg(unix)]
        {
            assert_eq!(socket.tcp_keepalive_time().unwrap(), TCP_KEEPALIVE_IDLE);
            assert_eq!(
                socket.tcp_keepalive_interval().unwrap(),
                TCP_KEEPALIVE_INTERVAL
            );
            assert_eq!(
                socket.tcp_keepalive_retries().unwrap(),
                TCP_KEEPALIVE_RETRIES
            );
        }
        drop(hardened);
        drop(client.await.unwrap().unwrap());
    }

    #[tokio::test]
    async fn zero_length_packet_fails_before_allocation() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let client = tokio::spawn(TcpStream::connect(address));
        let (server, _) = listener.accept().await.unwrap();
        let mut client = client.await.unwrap().unwrap();
        client.write_all(&0_u64.to_be_bytes()).await.unwrap();
        let mut receiver = PacketConnection::with_maximum(server, 64);

        assert!(matches!(
            receiver.receive().await,
            Err(ClientError::FrameTooLarge)
        ));
    }
}
