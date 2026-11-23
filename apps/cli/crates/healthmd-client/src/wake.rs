//! RFC-0005 P2 wake requests to Health.md's dedicated notification-only Worker.
//!
//! Best-effort only: every failure — missing configuration, unreachable worker, rejected request —
//! degrades silently to the P1 wait-only window. The request carries no health data, no dates, no
//! metric identity, and no request contents; only the opaque `wakeId`, a nonce, a timestamp, the
//! domain-separated HMAC, and this computer's display name.

use std::time::Duration;

use base64::Engine as _;
use hmac::{Hmac, Mac as _};
use serde_json::json;
use sha2::Sha256;

/// Domain separation label for wake HMACs. Must match the worker specification exactly.
pub const WAKE_HMAC_DOMAIN: &str = "healthmd.wake.v1";

/// Derive the HMAC key from the raw wake key: `SHA-256(wakeKey)`.
///
/// This is exactly the verification hash the phone registers with the worker, so the worker can
/// verify wake requests without ever holding the raw key (RFC-0005 privacy invariant; the raw key
/// never crosses the wire to the worker). Pinned cross-language in the worker's test suite.
fn wake_hmac_key(wake_key: &[u8]) -> [u8; 32] {
    use sha2::Digest as _;
    sha2::Sha256::digest(wake_key).into()
}

const WAKE_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

/// Production RFC-0005 P2 doorbell. It carries no health data or request contents.
pub const DEFAULT_WAKE_WORKER_URL: &str = "https://healthmd-wake.costream.workers.dev";

#[cfg(test)]
tokio::task_local! {
    pub(crate) static SYNTHETIC_WORKER_URL: String;
}

/// The production worker URL, optionally overridden for an explicitly configured environment.
/// Setting `HEALTHMD_WAKE_WORKER_URL` to an empty value disables the remote nudge; callers still
/// retain the bounded P1 wait. Normal user opt-out uses `--no-wake`/`HEALTHMD_NO_WAKE`.
#[must_use]
pub fn worker_base_url() -> Option<String> {
    #[cfg(test)]
    if let Ok(url) = SYNTHETIC_WORKER_URL.try_with(|url| base_url_from(Some(url))) {
        return url;
    }
    base_url_or_default(std::env::var("HEALTHMD_WAKE_WORKER_URL").ok().as_deref())
}

#[must_use]
fn base_url_or_default(value: Option<&str>) -> Option<String> {
    match value {
        Some(url) => base_url_from(Some(url)),
        None => Some(DEFAULT_WAKE_WORKER_URL.to_owned()),
    }
}

#[must_use]
pub(crate) fn base_url_from(value: Option<&str>) -> Option<String> {
    let url = value?;
    let trimmed = url.trim().trim_end_matches('/');
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(
        String::with_capacity(bytes.len() * 2),
        |mut output, byte| {
            use std::fmt::Write as _;
            let _ = write!(output, "{byte:02x}");
            output
        },
    )
}

fn request_hmac_hex(wake_key: &[u8], nonce_hex: &str, timestamp: &str) -> Result<String, String> {
    let mut mac = Hmac::<Sha256>::new_from_slice(&wake_hmac_key(wake_key))
        .map_err(|error| format!("wake key rejected: {error}"))?;
    mac.update(WAKE_HMAC_DOMAIN.as_bytes());
    mac.update(nonce_hex.as_bytes());
    mac.update(timestamp.as_bytes());
    Ok(hex(&mac.finalize().into_bytes()))
}

/// Send one wake request. Errors describe why the nudge was skipped; callers degrade to P1.
///
/// This bounded health-free client is compiled into every CLI build. It runs only when the owner
/// opted in on iPhone, enrollment material exists for the selected device, and wake was not
/// disabled locally.
///
/// # Errors
///
/// Returns an error for key, encoding, or transport failures. HTTP error statuses are reported
/// but are equally non-fatal on the data path.
pub async fn request_wake(
    base_url: &str,
    wake_id: &str,
    wake_key: &[u8],
    peer_label: &str,
) -> Result<(), String> {
    let nonce = healthmd_protocol::crypto::random_bytes::<32>()
        .map(|bytes| hex(&bytes))
        .map_err(|error| format!("wake nonce: {error}"))?;
    let timestamp = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let hmac = request_hmac_hex(wake_key, &nonce, &timestamp)?;
    let client = reqwest::Client::builder()
        .timeout(WAKE_REQUEST_TIMEOUT)
        .build()
        .map_err(|error| format!("wake http client: {error}"))?;
    let response = client
        .post(format!("{base_url}/wake/request"))
        .json(&json!({
            "wakeId": wake_id,
            "nonce": nonce,
            "timestamp": timestamp,
            "hmac": hmac,
            "peerLabel": peer_label,
        }))
        .send()
        .await
        .map_err(|error| format!("wake request transport: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "wake request rejected with {}",
            response.status().as_u16()
        ));
    }
    Ok(())
}

/// Decode a base64 `wakeKey` enrollment payload to exactly 32 raw bytes.
pub(crate) fn decode_wake_key(encoded: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()
        .filter(|bytes| bytes.len() == 32)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use tokio::{
        io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader},
        net::{TcpListener, TcpStream},
    };

    pub(crate) async fn read_synthetic_wake_request(
        listener: &TcpListener,
        wake_id: &str,
        key: &[u8],
    ) -> TcpStream {
        let (stream, _) = listener.accept().await.unwrap();
        let mut stream = BufReader::new(stream);
        let mut line = String::new();
        stream.read_line(&mut line).await.unwrap();
        assert_eq!(line, "POST /wake/request HTTP/1.1\r\n");
        let mut length = None;
        loop {
            line.clear();
            assert_ne!(stream.read_line(&mut line).await.unwrap(), 0);
            if line == "\r\n" {
                break;
            }
            if let Some(value) = line.strip_prefix("content-length: ") {
                length = Some(value.trim().parse::<usize>().unwrap());
            }
        }
        let length = length.unwrap();
        assert!(length <= 1024);
        let mut body = vec![0; length];
        stream.read_exact(&mut body).await.unwrap();

        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(payload.as_object().unwrap().len(), 5);
        assert_eq!(payload["wakeId"], wake_id);
        assert_eq!(payload["peerLabel"], "Hermetic test CLI");
        let nonce = payload["nonce"].as_str().unwrap();
        let timestamp = payload["timestamp"].as_str().unwrap();
        assert_eq!(nonce.len(), 64);
        assert!(nonce.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert!(chrono::DateTime::parse_from_rfc3339(timestamp).is_ok());
        assert_eq!(
            payload["hmac"],
            request_hmac_hex(key, nonce, timestamp).unwrap()
        );
        stream.into_inner()
    }

    #[test]
    fn hmac_is_domain_separated_and_deterministic() {
        use sha2::Digest as _;
        let key = [7_u8; 32];
        let first = request_hmac_hex(&key, "aa", "2026-09-03T00:00:00Z").unwrap();
        let second = request_hmac_hex(&key, "aa", "2026-09-03T00:00:00Z").unwrap();
        assert_eq!(first, second);
        assert_eq!(first.len(), 64);
        let other_nonce = request_hmac_hex(&key, "bb", "2026-09-03T00:00:00Z").unwrap();
        assert_ne!(first, other_nonce);
        let wrong_key = request_hmac_hex(&[8_u8; 32], "aa", "2026-09-03T00:00:00Z").unwrap();
        assert_ne!(first, wrong_key);
        // A manually computed vector pins the exact construction: the HMAC key is
        // SHA-256 of the raw wake key (the registered verification hash), and the
        // message is the domain label, nonce hex, and timestamp as ASCII. The same
        // vector is pinned in the healthmd-wake worker's test suite.
        let derived_key: [u8; 32] = sha2::Sha256::digest(key).into();
        assert_eq!(
            hex(&derived_key),
            "4bb06f8e4e3a7715d201d573d0aa423762e55dabd61a2c02278fa56cc6d294e0"
        );
        let mut mac = Hmac::<Sha256>::new_from_slice(&derived_key).unwrap();
        mac.update(b"healthmd.wake.v1");
        mac.update(b"aa");
        mac.update(b"2026-09-03T00:00:00Z");
        assert_eq!(
            first,
            "b7575fa94db932357824b886ac6b23d17eaed58048ee346622fa2add58d2138f"
        );
        assert_eq!(first, hex(&mac.finalize().into_bytes()));
    }

    #[test]
    fn wake_key_decoding_rejects_wrong_lengths() {
        assert_eq!(
            decode_wake_key(&base64::engine::general_purpose::STANDARD.encode([1_u8; 32]))
                .unwrap()
                .len(),
            32
        );
        assert!(
            decode_wake_key(&base64::engine::general_purpose::STANDARD.encode([1_u8; 31]))
                .is_none()
        );
        assert!(decode_wake_key("not base64 !!").is_none());
    }

    #[test]
    fn worker_base_url_defaults_and_explicit_overrides_are_normalized() {
        assert_eq!(
            base_url_or_default(None),
            Some(DEFAULT_WAKE_WORKER_URL.to_owned())
        );
        assert_eq!(base_url_or_default(Some("")), None);
        assert_eq!(base_url_or_default(Some("   ")), None);
        assert_eq!(
            base_url_or_default(Some(" https://worker.example/ ")),
            Some("https://worker.example".to_owned())
        );
    }

    #[tokio::test]
    async fn wake_request_carries_the_domain_separated_hmac_and_degrades_on_rejection() {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let key = [3_u8; 32];
        let server = async {
            let mut stream = read_synthetic_wake_request(&listener, "wake-opaque", &key).await;
            let response = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 19\r\n\r\n{\"status\":\"queued\"}";
            stream.write_all(response.as_bytes()).await.unwrap();
        };

        let base_url = format!("http://127.0.0.1:{port}");
        let request = request_wake(&base_url, "wake-opaque", &key, "Hermetic test CLI");
        let (result, ()) = tokio::join!(request, server);
        result.expect("queued wake request succeeds");

        // An unreachable worker is a silent transport error, never a data-path failure.
        let closed = request_wake(
            "http://127.0.0.1:1",
            "wake-opaque",
            &key,
            "Hermetic test CLI",
        )
        .await;
        assert!(closed.is_err());
    }
}
