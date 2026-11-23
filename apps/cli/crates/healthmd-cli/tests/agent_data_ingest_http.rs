//! End-to-end coverage for the self-hosted reference ingestion gateway:
//! the public `healthmd data ingest-serve` command driving the real binary
//! with a std-only HTTP/1.1 client over real loopback TCP sockets.
//!
//! The scenarios mirror the frozen gateway transport mapping documented in
//! `apps/cli/docs/agent-data.md` (and, normatively, the Agent Data v1
//! contract): one `POST /v1/ingest` request carries one `\n`-terminated
//! `healthmd.agent_data_ingest` v1 manifest line followed immediately by the
//! exact artifact bytes; every validated outcome answers HTTP 200 with the
//! same `healthmd.agent_ingest_response` v1 receipt `healthmd data ingest`
//! prints; transport-level failures answer health-free code+message JSON;
//! a connection that closes before the full declared body arrives observes
//! a connection close with NO receipt.
//!
//! Harness facts (observed, frozen): the listener binds only after the
//! listener policy validates and the store opens and migrates, the gateway
//! serves plain HTTP/1.1 with `Connection: close` per request, and the
//! Host/Origin gate rejects unconfigured values with `403 Forbidden` before
//! any request logic runs — mirroring the loopback Streamable HTTP data
//! surface. Each scenario probes fixed high-numbered loopback port
//! candidates with a std listener before claiming one, and every spawned
//! child is killed deterministically on drop.

use std::{
    fmt::Write as _,
    io::{BufRead as _, BufReader, Read as _, Write as _},
    net::{Shutdown, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    thread,
    time::{Duration, Instant},
};

/// Optional stderr capture for the spawned gateways: set `INGEST_GATEWAY_STDERR_LOG=1` to
/// write each gateway's stderr to `/tmp/ingest-gw-<port>.log` (loopback diagnosis on a
/// shared machine; empty files mean the gateway never reported an error).
fn gateway_stderr_log(port: u16) -> Stdio {
    if std::env::var_os("INGEST_GATEWAY_STDERR_LOG").is_some() {
        std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(format!("/tmp/ingest-gw-{port}.log"))
            .map_or_else(|_| Stdio::null(), Stdio::from)
    } else {
        Stdio::null()
    }
}

/// Serialize the gateway scenarios. On shared macOS machines, parallel test execution
/// (multiple gateway processes, probe connections, and loopback churn from sibling
/// threads) intermittently tears down established loopback connections mid-exchange
/// (ECONNRESET before any response byte) even while every gateway stays healthy — the
/// same scenarios are 100% stable when serialized. The lock removes only the cross-test
/// concurrency; every receipt and error assertion is unchanged.
fn gateway_suite_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

use serde_json::{Value, json};
use tempfile::TempDir;

const RESPONSE_TIMEOUT: Duration = Duration::from_secs(30);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);
const INGEST_MEDIA_TYPE: &str = "application/x-healthmd-agent-data-ingest";

/// Synthetic complete daily export for owner date 2026-03-15 (mirrors the
/// local `data ingest` e2e corpus).
const COMPLETE_DAY: &str = r#"{"schema":"healthmd.health_data","schema_version":8,"date":"2026-03-15","type":"health-data","raw_capture_status":"complete","unit_system":"metric","units":{},"activity":{"steps":12345},"heart":{"restingHeartRate":58}}"#;

// ---------------------------------------------------------------------------
// Layout, manifest construction, digests
// ---------------------------------------------------------------------------

struct Layout {
    root: TempDir,
}

impl Layout {
    fn new() -> Self {
        Self {
            root: tempfile::tempdir().expect("temporary root"),
        }
    }

    fn database(&self) -> PathBuf {
        self.root.path().join("agent-data.sqlite")
    }

    fn grant(&self) -> PathBuf {
        let path = self.root.path().join("grant.json");
        std::fs::write(
            &path,
            serde_json::to_string(&json!({
                "schema": "healthmd.agent_data_grant",
                "schema_version": 1,
                "metrics": {"type": "all_available"},
                "sources": {"type": "all_available"},
                "dates": {"type": "all_available"},
                "times": {"type": "all_available"},
                "detail_levels": ["common", "lossless"],
                "bulk_download": true
            }))
            .expect("grant JSON"),
        )
        .expect("grant write");
        path
    }
}

fn digest_of(contents: &[u8]) -> String {
    use sha2::{Digest as _, Sha256};
    let digest = Sha256::digest(contents);
    let mut text = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(text, "{byte:02x}");
    }
    text
}

/// One inline synthetic `healthmd.agent_data_ingest` v1 manifest.
fn manifest_for(contents: &[u8], completeness: &Value, overrides: &[(&str, Value)]) -> Vec<u8> {
    let mut value = json!({
        "schema": "healthmd.agent_data_ingest",
        "schema_version": 1,
        "artifact_kind": "health_data_daily",
        "platform": "apple",
        "artifact_schema": "healthmd.health_data",
        "artifact_schema_version": 8,
        "owner_date": "2026-03-15",
        "physical_format": "json",
        "media_type": "application/json",
        "byte_count": contents.len(),
        "sha256": digest_of(contents),
        "completeness": completeness.clone()
    });
    for (key, replacement) in overrides {
        value
            .as_object_mut()
            .expect("manifest object")
            .insert((*key).to_owned(), replacement.clone());
    }
    let mut line = serde_json::to_vec(&value).expect("manifest JSON");
    line.push(b'\n');
    line
}

fn complete() -> Value {
    json!({"type": "complete"})
}

/// Frame one gateway request body: the manifest line plus the artifact bytes.
fn frame(manifest_line: &[u8], artifact: &[u8]) -> Vec<u8> {
    let mut body = manifest_line.to_vec();
    body.extend_from_slice(artifact);
    body
}

// ---------------------------------------------------------------------------
// Std-only loopback HTTP/1.1 client (fresh `Connection: close` per request)
// ---------------------------------------------------------------------------

struct HttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpResponse {
    fn header(&self, name: &str) -> Option<&str> {
        let lower = name.to_ascii_lowercase();
        self.headers
            .iter()
            .find(|(key, _)| *key == lower)
            .map(|(_, value)| value.as_str())
    }

    fn json(&self) -> Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|error| panic!("body is not JSON ({error}): {:?}", self.body))
    }

    fn transport_error_code(&self) -> String {
        self.json()["code"]
            .as_str()
            .unwrap_or_else(|| panic!("transport error body carries a code: {:?}", self.body))
            .to_owned()
    }
}

/// Issue one request on a fresh connection with an exact `Content-Length`
/// body. `host` overrides the `Host` header value and `headers` appends
/// extra headers for validation checks.
#[allow(clippy::too_many_arguments)]
fn send(
    port: u16,
    method: &str,
    path: &str,
    host: &str,
    content_type: Option<&str>,
    extra_headers: &[(&str, &str)],
    body: &[u8],
    declared_length: Option<usize>,
) -> HttpResponse {
    read_response(&mut send_request(
        port,
        method,
        path,
        host,
        content_type,
        extra_headers,
        body,
        declared_length,
    ))
}

#[allow(clippy::too_many_arguments)]
fn send_request(
    port: u16,
    method: &str,
    path: &str,
    host: &str,
    content_type: Option<&str>,
    extra_headers: &[(&str, &str)],
    body: &[u8],
    declared_length: Option<usize>,
) -> TcpStream {
    let mut stream = connect(port);
    stream
        .set_read_timeout(Some(RESPONSE_TIMEOUT))
        .expect("read timeout");
    stream
        .set_write_timeout(Some(RESPONSE_TIMEOUT))
        .expect("write timeout");
    let mut request = format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n");
    if let Some(content_type) = content_type {
        request.push_str("Content-Type: ");
        request.push_str(content_type);
        request.push_str("\r\n");
    }
    let length = declared_length.unwrap_or(body.len());
    let _ = write!(request, "Content-Length: {length}\r\n");
    for (name, value) in extra_headers {
        let _ = write!(request, "{name}: {value}\r\n");
    }
    request.push_str("\r\n");
    stream
        .write_all(request.as_bytes())
        .expect("write HTTP request");
    stream.write_all(body).expect("write HTTP body");
    stream.flush().expect("flush HTTP request");
    stream
}

fn connect(port: u16) -> TcpStream {
    // Boundedly retry transient refusals (gateway startup latency, a momentarily full
    // accept backlog under parallel suite load). This mirrors the contract's client
    // posture — the phone retries transport failures — and never weakens any receipt
    // assertion.
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match TcpStream::connect(("127.0.0.1", port)) {
            Ok(stream) => return stream,
            Err(error)
                if error.kind() == std::io::ErrorKind::ConnectionRefused
                    && Instant::now() < deadline =>
            {
                thread::sleep(Duration::from_millis(50));
            }
            Err(error) => {
                panic!("connect to the ingestion gateway on port {port} failed: {error}")
            }
        }
    }
}

/// Read and parse one complete `Content-Length`-framed HTTP/1.1 response.
fn read_response(stream: &mut TcpStream) -> HttpResponse {
    let mut raw = Vec::new();
    let mut chunk = [0_u8; 8_192];
    let header_end = loop {
        if let Some(position) = find_header_end(&raw) {
            break position;
        }
        let read = stream.read(&mut chunk).expect("read HTTP response");
        assert!(read > 0, "connection closed before a complete response");
        raw.extend_from_slice(&chunk[..read]);
    };
    let text = String::from_utf8_lossy(&raw[..header_end]).into_owned();
    let mut lines = text.split("\r\n");
    let status_line = lines.next().expect("status line");
    let status = status_line
        .split_ascii_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .unwrap_or_else(|| panic!("malformed status line: {status_line}"));
    let headers: Vec<(String, String)> = lines
        .filter(|line| !line.is_empty())
        .map(|line| {
            let (name, value) = line.split_once(':').expect("header line");
            (name.trim().to_ascii_lowercase(), value.trim().to_owned())
        })
        .collect();
    let mut body = raw[header_end..].to_vec();
    let length = headers
        .iter()
        .find(|(name, _)| name == "content-length")
        .map(|(_, value)| {
            value
                .parse::<usize>()
                .unwrap_or_else(|_| panic!("invalid content length: {value}"))
        })
        .unwrap_or_default();
    while body.len() < length {
        let read = stream.read(&mut chunk).expect("read body");
        assert!(read > 0, "connection closed inside the body");
        body.extend_from_slice(&chunk[..read]);
    }
    body.truncate(length);
    HttpResponse {
        status,
        headers,
        body,
    }
}

fn find_header_end(raw: &[u8]) -> Option<usize> {
    raw.windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|position| position + 4)
}

/// One framed ingestion POST with the documented media type.
fn post_ingest(port: u16, manifest_line: &[u8], artifact: &[u8]) -> HttpResponse {
    let body = frame(manifest_line, artifact);
    send(
        port,
        "POST",
        "/v1/ingest",
        &format!("127.0.0.1:{port}"),
        Some(INGEST_MEDIA_TYPE),
        &[],
        &body,
        None,
    )
}

fn sorted_keys(value: &Value) -> Vec<String> {
    let mut keys: Vec<String> = value.as_object().expect("object").keys().cloned().collect();
    keys.sort();
    keys
}

fn assert_partition_grammar(partition: &Value) {
    assert_eq!(
        sorted_keys(partition),
        [
            "authoritative",
            "complete_revision_present",
            "owner_date",
            "partial_revision_present"
        ]
    );
    assert_eq!(
        sorted_keys(&partition["authoritative"]),
        ["completeness", "revision_id"]
    );
}

// ---------------------------------------------------------------------------
// Server supervision
// ---------------------------------------------------------------------------

struct GatewayServer {
    child: Child,
    port: u16,
}

impl GatewayServer {
    /// Spawn the shipped binary, claiming one of the fixed candidate ports.
    ///
    /// The gateway takes a fixed bind address, so each scenario probes its own
    /// pair of high-numbered loopback ports with a std listener; a candidate
    /// is claimed only after its listener answers, and a candidate held by a
    /// sibling run falls through to the alternate.
    fn spawn(layout: &Layout, ports: [u16; 2], extra_args: &[&str]) -> Self {
        Self::spawn_with(
            layout,
            ports,
            extra_args,
            Path::new(env!("CARGO_BIN_EXE_healthmd")),
            |port| gateway_stderr_log(port),
        )
    }

    fn spawn_with(
        layout: &Layout,
        ports: [u16; 2],
        extra_args: &[&str],
        binary: &Path,
        stderr: impl Fn(u16) -> Stdio,
    ) -> Self {
        let mut arguments: Vec<String> = vec![
            "data".into(),
            "ingest-serve".into(),
            "--database".into(),
            layout.database().to_string_lossy().into_owned(),
            "--bind".into(),
            format!("127.0.0.1:{}", ports[0]),
        ];
        for argument in extra_args {
            arguments.push((*argument).to_owned());
        }
        for port in ports {
            if TcpListener::bind(("127.0.0.1", port)).is_err() {
                continue;
            }
            // Replace the --bind value with this candidate.
            if let Some(position) = arguments.iter().position(|value| value == "--bind") {
                arguments[position + 1] = format!("127.0.0.1:{port}");
            }
            let mut child = Command::new(binary)
                .args(&arguments)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(stderr(port))
                .spawn()
                .expect("healthmd data ingest-serve should launch");
            if wait_for_listener(&mut child, port) {
                return Self { child, port };
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        panic!("no loopback candidate port answered; attempted {ports:?}");
    }
}

impl Drop for GatewayServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Wait until the port accepts a connection or the child exits. The listener
/// binds only after the listener policy validates and the store opens, so an
/// accepting socket means a ready gateway.
fn wait_for_listener(child: &mut Child, port: u16) -> bool {
    let deadline = std::time::Instant::now() + STARTUP_TIMEOUT;
    loop {
        if let Ok(Some(_)) = child.try_wait() {
            return false;
        }
        if TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
            Duration::from_millis(500),
        )
        .is_ok()
        {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// One newline-delimited JSON-RPC exchange with a `serve-data` stdio server
/// (promotion proof, mirroring the cycle-2 e2e).
struct StdioSession {
    child: Child,
}

impl StdioSession {
    fn start(layout: &Layout) -> Self {
        let child = Command::new(env!("CARGO_BIN_EXE_healthmd"))
            .args(["mcp", "serve-data", "--database"])
            .arg(layout.database())
            .arg("--grant")
            .arg(layout.grant())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("serve-data should launch");
        Self { child }
    }

    fn request(&mut self, request: &Value) -> Value {
        let payload = serde_json::to_string(request).expect("request JSON");
        let stdin = self.child.stdin.as_mut().expect("stdin");
        stdin.write_all(payload.as_bytes()).expect("stdin write");
        stdin.write_all(b"\n").expect("stdin newline");
        stdin.flush().expect("stdin flush");
        let stdout = self.child.stdout.as_mut().expect("stdout");
        let mut line = String::new();
        let mut reader = BufReader::new(stdout);
        loop {
            line.clear();
            let count = reader.read_line(&mut line).expect("stdout read");
            assert!(count > 0, "server closed before responding to {payload}");
            if let Ok(response) = serde_json::from_str::<Value>(line.trim()) {
                if response.get("id") == request.get("id") {
                    return response;
                }
            }
        }
    }

    fn initialize(&mut self) {
        let response = self.request(&json!({
            "jsonrpc": "2.0",
            "id": 0,
            "method": "initialize",
            "params": {"protocolVersion": "2025-11-25", "capabilities": {}}
        }));
        assert_eq!(response["jsonrpc"], "2.0", "initialize should succeed");
    }

    fn listed_artifact_count(&mut self, id: i64) -> usize {
        let response = self.request(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {"name": "healthmd_data_artifacts", "arguments": {}}
        }));
        let text = response
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .expect("tool text payload");
        let payload: Value = serde_json::from_str(text).expect("tool payload JSON");
        payload["items"].as_array().expect("items").len()
    }
}

impl Drop for StdioSession {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn run(arguments: &[String]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_healthmd"))
        .args(arguments)
        .stdin(Stdio::null())
        .output()
        .expect("healthmd should launch")
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

#[test]
fn accepted_upload_matches_the_receipt_fixture_grammar_and_is_servable() {
    let _gateway_serialization = gateway_suite_lock();

    let layout = Layout::new();
    let server = GatewayServer::spawn(&layout, [48_311, 48_313], &[]);

    // A declared record count that disagrees with the artifact bytes is
    // still accepted: record_count is strictly informational in v1.
    let manifest = manifest_for(
        COMPLETE_DAY.as_bytes(),
        &complete(),
        &[("record_count", json!(999))],
    );
    let response = post_ingest(server.port, &manifest, COMPLETE_DAY.as_bytes());
    assert_eq!(response.status, 200, "accepted outcome is HTTP 200");
    assert_eq!(
        response.header("content-type").unwrap_or_default(),
        "application/json"
    );
    let receipt = response.json();
    assert_eq!(receipt["schema"], "healthmd.agent_ingest_response");
    assert_eq!(receipt["schema_version"], 1);
    assert_eq!(receipt["outcome"], "accepted");
    assert_eq!(
        sorted_keys(&receipt),
        ["outcome", "partition", "schema", "schema_version", "stored"]
    );
    assert_eq!(
        sorted_keys(&receipt["stored"]),
        ["byte_count", "completeness", "revision_id"]
    );
    assert_eq!(
        receipt["stored"]["revision_id"],
        digest_of(COMPLETE_DAY.as_bytes())
    );
    assert_eq!(receipt["stored"]["byte_count"], COMPLETE_DAY.len() as u64);
    assert_eq!(
        receipt["stored"]["completeness"],
        json!({"type": "complete"})
    );
    assert_partition_grammar(&receipt["partition"]);
    assert_eq!(receipt["partition"]["owner_date"], "2026-03-15");
    assert_eq!(receipt["partition"]["complete_revision_present"], true);
    assert_eq!(receipt["partition"]["partial_revision_present"], false);

    // Promotion proof: the ingested artifact is immediately servable through
    // the data surface, exactly like a local `data ingest` promotion.
    let mut session = StdioSession::start(&layout);
    session.initialize();
    assert_eq!(session.listed_artifact_count(1), 1);
}

#[test]
fn identical_reupload_returns_a_byte_identical_receipt_without_duplicates() {
    let _gateway_serialization = gateway_suite_lock();

    let layout = Layout::new();
    let server = GatewayServer::spawn(&layout, [48_321, 48_323], &[]);
    let manifest = manifest_for(COMPLETE_DAY.as_bytes(), &complete(), &[]);

    let first = post_ingest(server.port, &manifest, COMPLETE_DAY.as_bytes());
    assert_eq!(first.status, 200);
    let second = post_ingest(server.port, &manifest, COMPLETE_DAY.as_bytes());
    assert_eq!(second.status, 200);
    assert_eq!(
        first.body, second.body,
        "identical manifest+bytes must produce a byte-identical receipt"
    );

    let mut session = StdioSession::start(&layout);
    session.initialize();
    assert_eq!(
        session.listed_artifact_count(1),
        1,
        "no duplicate rows from the idempotent re-upload"
    );
}

#[test]
fn integrity_rejections_are_protocol_outcomes_over_http_200() {
    let _gateway_serialization = gateway_suite_lock();

    let layout = Layout::new();
    let server = GatewayServer::spawn(&layout, [48_331, 48_333], &[]);
    let manifest = manifest_for(COMPLETE_DAY.as_bytes(), &complete(), &[]);

    // Seed the partition so rejections can carry its current view.
    let seeded = post_ingest(server.port, &manifest, COMPLETE_DAY.as_bytes());
    assert_eq!(seeded.status, 200);

    // truncated: the artifact bytes are shorter than the declared byte_count.
    let mut truncated_value: Value =
        serde_json::from_slice(&manifest_for(COMPLETE_DAY.as_bytes(), &complete(), &[]))
            .expect("manifest");
    truncated_value
        .as_object_mut()
        .unwrap()
        .insert("byte_count".into(), json!(COMPLETE_DAY.len() + 5));
    let mut truncated_line = serde_json::to_vec(&truncated_value).expect("manifest JSON");
    truncated_line.push(b'\n');
    let response = post_ingest(server.port, &truncated_line, COMPLETE_DAY.as_bytes());
    assert_eq!(response.status, 200, "rejections are never HTTP errors");
    let receipt = response.json();
    assert_eq!(receipt["outcome"], "rejected");
    assert_eq!(receipt["rejection"], json!({"code": "truncated"}));
    assert_eq!(
        sorted_keys(&receipt),
        [
            "outcome",
            "partition",
            "rejection",
            "schema",
            "schema_version"
        ]
    );
    assert_eq!(
        receipt["partition"]["authoritative"]["revision_id"],
        digest_of(COMPLETE_DAY.as_bytes())
    );

    // checksum_invalid: correct length, wrong digest.
    let mut checksum_value = truncated_value.clone();
    checksum_value
        .as_object_mut()
        .unwrap()
        .insert("byte_count".into(), json!(COMPLETE_DAY.len()));
    checksum_value
        .as_object_mut()
        .unwrap()
        .insert("sha256".into(), json!("1".repeat(64)));
    let mut checksum_line = serde_json::to_vec(&checksum_value).expect("manifest JSON");
    checksum_line.push(b'\n');
    let response = post_ingest(server.port, &checksum_line, COMPLETE_DAY.as_bytes());
    assert_eq!(response.status, 200);
    assert_eq!(
        response.json()["rejection"],
        json!({"code": "checksum_invalid"})
    );

    // Rejections never mutate the store.
    let mut session = StdioSession::start(&layout);
    session.initialize();
    assert_eq!(session.listed_artifact_count(1), 1);
}

#[test]
fn manifest_incomplete_covers_malformed_json_and_unknown_fields() {
    let _gateway_serialization = gateway_suite_lock();

    let layout = Layout::new();
    let server = GatewayServer::spawn(&layout, [48_341, 48_343], &[]);

    // Malformed JSON manifest line.
    let response = post_ingest(server.port, b"{not json\n", COMPLETE_DAY.as_bytes());
    assert_eq!(response.status, 200);
    let receipt = response.json();
    assert_eq!(receipt["outcome"], "rejected");
    assert_eq!(receipt["rejection"], json!({"code": "manifest_incomplete"}));
    assert_eq!(
        sorted_keys(&receipt),
        ["outcome", "rejection", "schema", "schema_version"]
    );

    // Unknown field (schema-invalid manifest document).
    let manifest = manifest_for(
        COMPLETE_DAY.as_bytes(),
        &complete(),
        &[("extra", json!(null))],
    );
    let response = post_ingest(server.port, &manifest, COMPLETE_DAY.as_bytes());
    assert_eq!(response.status, 200);
    assert_eq!(
        response.json()["rejection"],
        json!({"code": "manifest_incomplete"})
    );

    // An unterminated manifest line (no newline within the bound) is also an
    // unidentifiable manifest.
    let mut unterminated = manifest.clone();
    unterminated.pop();
    let body = frame(&unterminated, COMPLETE_DAY.as_bytes());
    let response = send(
        server.port,
        "POST",
        "/v1/ingest",
        &format!("127.0.0.1:{}", server.port),
        Some(INGEST_MEDIA_TYPE),
        &[],
        &body,
        None,
    );
    assert_eq!(response.status, 200);
    assert_eq!(
        response.json()["rejection"],
        json!({"code": "manifest_incomplete"})
    );
}

#[test]
fn unfinalized_partial_is_transient_over_http_and_manifest_incomplete_locally() {
    let _gateway_serialization = gateway_suite_lock();

    let layout = Layout::new();
    let server = GatewayServer::spawn(&layout, [48_351, 48_353], &[]);
    let unfinalized = json!({
        "type": "partial", "finalized": false,
        "covered_owner_dates": ["2026-03-15"]
    });
    let manifest = manifest_for(COMPLETE_DAY.as_bytes(), &unfinalized, &[]);

    // Gateway reading: unfinalized = retryable transient, HTTP 200 receipt.
    let response = post_ingest(server.port, &manifest, COMPLETE_DAY.as_bytes());
    assert_eq!(response.status, 200);
    let receipt = response.json();
    assert_eq!(receipt["outcome"], "rejected");
    assert_eq!(receipt["rejection"], json!({"code": "transient"}));

    // Local reading stays byte-identical to cycle 2: the same manifest file
    // is manifest_incomplete under `healthmd data ingest`.
    let manifest_path = layout.root.path().join("manifest.json");
    let artifact_path = layout.root.path().join("day.json");
    std::fs::write(&manifest_path, &manifest).expect("manifest write");
    std::fs::write(&artifact_path, COMPLETE_DAY).expect("artifact write");
    let output = run(&[
        "data".into(),
        "ingest".into(),
        "--database".into(),
        layout.database().to_string_lossy().into_owned(),
        "--manifest".into(),
        manifest_path.to_string_lossy().into_owned(),
        "--artifact".into(),
        artifact_path.to_string_lossy().into_owned(),
    ]);
    assert!(output.status.success(), "local ingest still exits 0");
    let local: Value = serde_json::from_slice(&output.stdout).expect("local receipt");
    assert_eq!(
        local["rejection"],
        json!({"code": "manifest_incomplete"}),
        "the documented surface divergence: local class stays cycle-2"
    );

    // Neither surface stored anything.
    let mut session = StdioSession::start(&layout);
    session.initialize();
    assert_eq!(session.listed_artifact_count(1), 0);
}

#[test]
fn premature_body_close_is_a_client_connection_error_without_a_receipt() {
    let _gateway_serialization = gateway_suite_lock();

    let layout = Layout::new();
    let server = GatewayServer::spawn(&layout, [48_361, 48_363], &[]);
    let manifest = manifest_for(COMPLETE_DAY.as_bytes(), &complete(), &[]);
    let body = frame(&manifest, COMPLETE_DAY.as_bytes());

    // Send the head plus only part of the declared body, then close the
    // writing side: the server must simply close with NO receipt.
    let mut stream = connect(server.port);
    stream
        .set_read_timeout(Some(RESPONSE_TIMEOUT))
        .expect("read timeout");
    let head = format!(
        "POST /v1/ingest HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: {INGEST_MEDIA_TYPE}\r\n\
         Connection: close\r\nContent-Length: {}\r\n\r\n",
        server.port,
        body.len()
    );
    stream.write_all(head.as_bytes()).expect("write head");
    stream
        .write_all(&body[..body.len() / 2])
        .expect("write partial body");
    stream.flush().expect("flush partial upload");
    stream.shutdown(Shutdown::Write).expect("close write side");
    let mut received = Vec::new();
    let read = stream.read_to_end(&mut received).expect("read to close");
    assert_eq!(
        read, 0,
        "the client observes a connection close, not a receipt"
    );
    assert!(
        received.is_empty(),
        "no bytes of any receipt or error may arrive: {received:?}"
    );

    // The store holds nothing from the abandoned upload.
    let mut session = StdioSession::start(&layout);
    session.initialize();
    assert_eq!(session.listed_artifact_count(1), 0);
}

#[test]
fn transport_errors_are_health_free_code_message_json() {
    let _gateway_serialization = gateway_suite_lock();

    let layout = Layout::new();
    let server = GatewayServer::spawn(&layout, [48_371, 48_373], &[]);

    // 413: the declared body exceeds the 64 MiB + 64 KiB bound. The bound is
    // checked before the body is read, so no oversized payload is sent.
    let response = send(
        server.port,
        "POST",
        "/v1/ingest",
        &format!("127.0.0.1:{}", server.port),
        Some(INGEST_MEDIA_TYPE),
        &[],
        b"",
        Some(67_174_401),
    );
    assert_eq!(response.status, 413);
    assert_eq!(response.transport_error_code(), "payload_too_large");

    // 404: unknown path.
    let response = send(
        server.port,
        "POST",
        "/v1/other",
        &format!("127.0.0.1:{}", server.port),
        Some(INGEST_MEDIA_TYPE),
        &[],
        b"",
        None,
    );
    assert_eq!(response.status, 404);
    assert_eq!(response.transport_error_code(), "not_found");

    // 405: wrong method.
    let response = send(
        server.port,
        "GET",
        "/v1/ingest",
        &format!("127.0.0.1:{}", server.port),
        None,
        &[],
        b"",
        None,
    );
    assert_eq!(response.status, 405);
    assert_eq!(response.transport_error_code(), "method_not_allowed");

    // 415: wrong media type, and a missing media type.
    let response = send(
        server.port,
        "POST",
        "/v1/ingest",
        &format!("127.0.0.1:{}", server.port),
        Some("application/json"),
        &[],
        b"{}\n",
        None,
    );
    assert_eq!(response.status, 415);
    assert_eq!(response.transport_error_code(), "unsupported_media_type");
    let response = send(
        server.port,
        "POST",
        "/v1/ingest",
        &format!("127.0.0.1:{}", server.port),
        None,
        &[],
        b"{}\n",
        None,
    );
    assert_eq!(response.status, 415);
    assert_eq!(response.transport_error_code(), "unsupported_media_type");

    // 400: chunked transfer encoding is rejected in v1.
    let response = send(
        server.port,
        "POST",
        "/v1/ingest",
        &format!("127.0.0.1:{}", server.port),
        Some(INGEST_MEDIA_TYPE),
        &[("Transfer-Encoding", "chunked")],
        b"",
        None,
    );
    assert_eq!(response.status, 400);
    assert_eq!(
        response.transport_error_code(),
        "chunked_encoding_unsupported"
    );

    // 400: malformed request line.
    let mut stream = connect(server.port);
    stream
        .set_read_timeout(Some(RESPONSE_TIMEOUT))
        .expect("read timeout");
    stream
        .write_all(b"GARBAGE\r\n\r\n")
        .expect("write malformed request");
    let response = read_response(&mut stream);
    assert_eq!(response.status, 400);
    assert_eq!(response.transport_error_code(), "bad_request");

    // Every transport error body is health-free and path-free.
    let encoded = String::from_utf8_lossy(&response.body).into_owned();
    assert!(encoded.contains("\"code\"") && encoded.contains("\"message\""));

    // The server keeps serving after transport errors.
    let manifest = manifest_for(COMPLETE_DAY.as_bytes(), &complete(), &[]);
    let response = post_ingest(server.port, &manifest, COMPLETE_DAY.as_bytes());
    assert_eq!(response.status, 200);
    assert_eq!(response.json()["outcome"], "accepted");
}

#[test]
fn host_and_origin_validation_is_enforced_before_request_logic() {
    let _gateway_serialization = gateway_suite_lock();

    let layout = Layout::new();
    let server = GatewayServer::spawn(&layout, [48_381, 48_383], &[]);
    let manifest = manifest_for(COMPLETE_DAY.as_bytes(), &complete(), &[]);
    let body = frame(&manifest, COMPLETE_DAY.as_bytes());

    // An unconfigured Host is refused with 403 and no body.
    let response = send(
        server.port,
        "POST",
        "/v1/ingest",
        "untrusted.example",
        Some(INGEST_MEDIA_TYPE),
        &[],
        &body,
        None,
    );
    assert_eq!(response.status, 403, "unconfigured Host must be rejected");
    assert!(response.body.is_empty(), "no body leaks past validation");

    // An unconfigured browser Origin is refused the same way.
    let response = send(
        server.port,
        "POST",
        "/v1/ingest",
        &format!("127.0.0.1:{}", server.port),
        Some(INGEST_MEDIA_TYPE),
        &[("Origin", "https://untrusted.example")],
        &body,
        None,
    );
    assert_eq!(response.status, 403, "unconfigured Origin must be rejected");
    assert!(response.body.is_empty());

    // The gateway survives and the next well-formed request still answers.
    let response = post_ingest(server.port, &manifest, COMPLETE_DAY.as_bytes());
    assert_eq!(response.status, 200);
    assert_eq!(response.json()["outcome"], "accepted");
}

#[test]
fn allowlisted_origin_is_accepted() {
    let _gateway_serialization = gateway_suite_lock();

    let layout = Layout::new();
    // Explicit --bind plus an allowlisted loopback Origin.
    let origin = "http://127.0.0.1:48393";
    let server = GatewayServer::spawn(&layout, [48_391, 48_393], &["--allowed-origin", origin]);
    let manifest = manifest_for(COMPLETE_DAY.as_bytes(), &complete(), &[]);
    let body = frame(&manifest, COMPLETE_DAY.as_bytes());
    let response = send(
        server.port,
        "POST",
        "/v1/ingest",
        &format!("127.0.0.1:{}", server.port),
        Some(INGEST_MEDIA_TYPE),
        &[("Origin", origin)],
        &body,
        None,
    );
    assert_eq!(response.status, 200, "the allowlisted Origin is accepted");
    assert_eq!(response.json()["outcome"], "accepted");
}

#[test]
fn explicit_loopback_bind_serves_ingest() {
    let _gateway_serialization = gateway_suite_lock();

    let layout = Layout::new();
    // The parser unit test pins the default. HTTP tests must not require a
    // public documented port to be unused by the developer's other services.
    let server = GatewayServer::spawn(&layout, [48_401, 48_403], &[]);
    let manifest = manifest_for(COMPLETE_DAY.as_bytes(), &complete(), &[]);
    let response = post_ingest(server.port, &manifest, COMPLETE_DAY.as_bytes());
    assert_eq!(response.status, 200);
    assert_eq!(response.json()["outcome"], "accepted");
}

#[test]
fn absolute_database_paths_are_enforced_with_health_free_errors() {
    let _gateway_serialization = gateway_suite_lock();

    let output = run(&[
        "data".into(),
        "ingest-serve".into(),
        "--database".into(),
        "relative.sqlite".into(),
    ]);
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("the Agent Data database path must be absolute"),
        "health-free stable error, got: {stderr}"
    );
    assert!(!stderr.contains("relative.sqlite"));
}

#[test]
#[ignore = "requires the private installed ingest CLI and exact synthetic replay fixtures"]
fn installed_ingest_compares_commits_and_cold_replay() {
    let _gateway_serialization = gateway_suite_lock();
    let partial_source: Value = serde_json::from_str(include_str!(
        "../../../tests/typescript-host/agent-data/ingest-replay/partial-finalized-first-native-v1.json"
    )).unwrap();
    let partial = partial_source["artifact_utf8"].as_str().unwrap().as_bytes();
    let complete =
        include_bytes!("../../../tests/typescript-host/agent-data/ingest-replay/day.json");
    assert_eq!(digest_of(partial), partial_source["artifact_sha256"]);
    assert_eq!(
        digest_of(complete),
        "5769a86804f5c3b6ade1f3f66025333a0f15bd03f8e4b3095625c3c3b2018bd5"
    );

    let partial_manifest = partial_source["manifest_utf8"].as_str().unwrap();
    assert_eq!(
        digest_of(partial_manifest.as_bytes()),
        partial_source["manifest_sha256"]
    );
    let complete_manifest =
        include_bytes!("../../../tests/typescript-host/agent-data/ingest-replay/manifest.json");
    let frame_line = |bytes: &[u8]| {
        let manifest: Value = serde_json::from_slice(bytes).unwrap();
        let mut line = serde_json::to_vec(&manifest).unwrap();
        line.push(b'\n');
        line
    };
    let partial_line = frame_line(partial_manifest.as_bytes());
    let complete_line = frame_line(complete_manifest);
    assert_eq!(
        digest_of(&partial_line[..partial_line.len() - 1]),
        "7b0f72ef839bcae49304abef0a5a13e9c49d0ee7d5473952088f85cfb774a3d7"
    );
    assert_eq!(
        digest_of(&complete_line[..complete_line.len() - 1]),
        "a6dd03f1a14262e3155279bfbc0216a7773fb4e587689602b2edb2ff4dce8abe"
    );
    for (role, line, body) in [
        ("finalized_partial", partial_line.as_slice(), partial),
        ("complete", complete_line.as_slice(), complete.as_slice()),
    ] {
        println!(
            "qualification-upload {role} {} {}",
            digest_of(&line[..line.len() - 1]),
            digest_of(body)
        );
    }

    let mut corrupt = complete.to_vec();
    corrupt[0] ^= 1;
    println!("qualification-integrity truncated {}", complete.len() - 1);
    println!(
        "qualification-integrity checksum_invalid {} {}",
        corrupt.len(),
        digest_of(&corrupt)
    );

    let stock = Path::new(env!("CARGO_BIN_EXE_healthmd"));
    let fresh = run_fresh_complete(stock, &complete_line, complete, false);
    let reference = run_ingest_commit_sequence(
        stock,
        &partial_line,
        partial,
        &complete_line,
        complete,
        false,
    );
    let frozen_partial: Value =
        serde_json::from_str(partial_source["stdout_utf8"].as_str().unwrap()).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&reference[0]).unwrap(),
        frozen_partial
    );
    if let Some(candidate) = std::env::var_os("HEALTHMD_AGENT_INGEST_SHADOW_CLI") {
        assert!(
            run_fresh_complete(Path::new(&candidate), &complete_line, complete, false) == fresh,
            "an upload outside the qualification store must remain native"
        );
        assert!(run_fresh_complete(Path::new(&candidate), &complete_line, complete, true) == fresh);
        let compared = run_ingest_commit_sequence(
            Path::new(&candidate),
            &partial_line,
            partial,
            &complete_line,
            complete,
            true,
        );
        assert!(
            compared == reference,
            "native HTTP receipt bytes must match"
        );
        println!(
            "qualification-match HTTP lost-response commit, cold replay, rollback, and recovered integrity refusals; exactly two artifacts and one supersession"
        );
    }
}

fn run_fresh_complete(binary: &Path, manifest: &[u8], complete: &[u8], compare: bool) -> Vec<u8> {
    let layout = qualification_layout(compare);
    let diagnostics = layout.root.path().join("ingest-fresh.stderr");
    let server = GatewayServer::spawn_with(&layout, [48_347, 48_349], &[], binary, |_| {
        Stdio::from(std::fs::File::create(&diagnostics).unwrap())
    });
    let response = post_ingest(server.port, manifest, complete);
    assert_eq!(response.status, 200);
    assert_eq!(response.json()["outcome"], "accepted");
    assert_eq!(
        response.json()["partition"]["partial_revision_present"],
        false
    );
    if compare {
        expect_ingest_observations(&diagnostics, &["complete"]);
    } else {
        assert!(std::fs::read(&diagnostics).unwrap().is_empty());
    }
    response.body
}

fn run_ingest_commit_sequence(
    binary: &Path,
    partial_manifest: &[u8],
    partial: &[u8],
    complete_manifest: &[u8],
    complete: &[u8],
    compare: bool,
) -> Vec<Vec<u8>> {
    let layout = qualification_layout(compare);
    let diagnostics = layout.root.path().join("ingest-shadow.stderr");
    let spawn = || {
        GatewayServer::spawn_with(&layout, [48_347, 48_349], &[], binary, |_port| {
            Stdio::from(std::fs::File::create(&diagnostics).unwrap())
        })
    };

    let server = spawn();
    let first = post_ingest(server.port, partial_manifest, partial);
    let store = rusqlite::Connection::open(layout.database()).unwrap();
    store
        .execute_batch(
            "CREATE TRIGGER qualify_abort BEFORE INSERT ON ingested_partitions \
         BEGIN SELECT RAISE(ABORT, 'synthetic commit failure'); END;",
        )
        .unwrap();
    let rolled_back = post_ingest(server.port, complete_manifest, complete);
    assert_eq!(rolled_back.status, 200);
    assert_eq!(rolled_back.json()["rejection"]["code"], "transient");
    let surviving: (u32, u32, u32) = store
        .query_row(
            "SELECT (SELECT count(*) FROM artifacts), (SELECT count(*) FROM ingested_partitions), \
                (SELECT count(*) FROM supersessions)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(surviving, (1, 1, 0));
    store.execute_batch("DROP TRIGGER qualify_abort").unwrap();
    drop(store);
    let short = post_ingest(
        server.port,
        complete_manifest,
        &complete[..complete.len() - 1],
    );
    assert_eq!(short.status, 200);
    assert_eq!(short.json()["rejection"]["code"], "truncated");
    assert_eq!(
        short.json()["partition"]["authoritative"]["revision_id"],
        digest_of(partial)
    );

    // Send the whole request and drop the response channel before restarting.
    let body = frame(complete_manifest, complete);
    let stream = send_request(
        server.port,
        "POST",
        "/v1/ingest",
        &format!("127.0.0.1:{}", server.port),
        Some(INGEST_MEDIA_TYPE),
        &[],
        &body,
        None,
    );
    stream.shutdown(Shutdown::Both).unwrap();
    drop(stream);
    await_lost_commit(&layout, &digest_of(complete));
    if compare {
        expect_ingest_observations(
            &diagnostics,
            &["finalized_partial", "truncated", "complete"],
        );
    } else {
        assert!(std::fs::read(&diagnostics).unwrap().is_empty());
    }
    drop(server);

    let server = spawn();
    let cold = post_ingest(server.port, complete_manifest, complete);
    assert_eq!(cold.status, 200);
    assert_eq!(cold.json()["outcome"], "accepted");
    assert_eq!(
        cold.json()["partition"]["authoritative"]["revision_id"],
        digest_of(complete)
    );
    assert_eq!(cold.json()["partition"]["partial_revision_present"], true);
    let mut corrupt = complete.to_vec();
    corrupt[0] ^= 1;
    let refusal = post_ingest(server.port, complete_manifest, &corrupt);
    assert_eq!(refusal.status, 200);
    assert_eq!(refusal.json()["rejection"]["code"], "checksum_invalid");
    assert_eq!(refusal.json()["partition"], cold.json()["partition"]);

    let mut admitted_native_only: Value = serde_json::from_slice(complete_manifest).unwrap();
    admitted_native_only["record_count"] = json!(999);
    let mut different_manifest = serde_json::to_vec(&admitted_native_only).unwrap();
    different_manifest.push(b'\n');
    let native_only = post_ingest(server.port, &different_manifest, complete);
    assert_eq!(native_only.status, 200);
    assert!(native_only.body == cold.body);
    let duplicate = post_ingest(server.port, complete_manifest, complete);
    assert_eq!(duplicate.status, 200);
    assert!(duplicate.body == cold.body);
    assert_eq!(first.status, 200);
    assert_eq!(first.json()["outcome"], "accepted");
    if compare {
        expect_ingest_observations(&diagnostics, &["complete", "checksum_invalid", "complete"]);
    } else {
        assert!(std::fs::read(&diagnostics).unwrap().is_empty());
    }
    drop(server);

    let store = rusqlite::Connection::open_with_flags(
        layout.database(),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    for (table, expected) in [
        ("artifacts", 2),
        ("ingested_partitions", 2),
        ("supersessions", 1),
    ] {
        let count: u32 = store
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, expected);
    }
    let revisions: (String, String) = store
        .query_row(
            "SELECT superseded_artifact_id, superseding_artifact_id FROM supersessions",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(revisions, (digest_of(partial), digest_of(complete)));
    vec![
        first.body,
        rolled_back.body,
        short.body,
        duplicate.body,
        refusal.body,
        native_only.body,
        cold.body,
    ]
}

fn await_lost_commit(layout: &Layout, digest: &str) {
    let connection = rusqlite::Connection::open_with_flags(
        layout.database(),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    connection.busy_timeout(Duration::from_secs(2)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let committed: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM ingested_partitions WHERE revision_id=?1 AND completeness='complete')",
            [digest], |row| row.get(0),
        ).unwrap();
        if committed {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "complete revision never committed after the client closed"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

fn qualification_layout(compare: bool) -> Layout {
    if !compare {
        return Layout::new();
    }
    let root = std::env::var_os("HEALTHMD_AGENT_INGEST_QUALIFICATION_ROOT").unwrap();
    let root = tempfile::tempdir_in(root).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    Layout { root }
}

fn expect_ingest_observations(path: &Path, roles: &[&str]) {
    let deadline = Instant::now() + Duration::from_secs(35);
    let expected: Vec<_> = roles
        .iter()
        .map(|role| format!("healthmd Agent Data ingest shadow: {role} match"))
        .collect();
    loop {
        let bytes = std::fs::read_to_string(path).unwrap();
        if bytes.lines().count() == expected.len() {
            assert_eq!(bytes.lines().collect::<Vec<_>>(), expected);
            return;
        }
        assert!(
            Instant::now() < deadline,
            "the installed ingest comparator did not finish: {bytes}"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
#[ignore = "requires the private installed ingest CLI and the frozen producer inputs"]
fn installed_ingest_compares_apple_and_android_artifact_families() {
    let _gateway_serialization = gateway_suite_lock();
    let provider_api: Value = serde_json::from_str(include_str!(
        "../../../../apple/docs/reference/generated/automation/api-export-v2-provider-sidecar.json"
    ))
    .unwrap();
    let provider = serde_json::to_vec(&provider_api["external_records"][0]).unwrap();
    let android_snapshot = include_bytes!(
        "../../../../android/app/src/test/resources/raw-export/v1/minimal-snapshot.json"
    );
    let snapshot: Value = serde_json::from_slice(android_snapshot).unwrap();
    let snapshot_lines = [
        json!({"kind":"header","header":snapshot["header"]}),
        json!({"kind":"manifest","manifest":snapshot["manifest"]}),
    ];
    let snapshot_ndjson = snapshot_lines.iter().fold(Vec::new(), |mut bytes, entry| {
        serde_json::to_writer(&mut bytes, entry).unwrap();
        bytes.push(b'\n');
        bytes
    });
    let ndjson_manifest = manifest_for(
        &snapshot_ndjson,
        &complete(),
        &[
            ("platform", json!("android")),
            ("artifact_kind", json!("raw_snapshot")),
            ("artifact_schema", json!("healthmd.raw-snapshot")),
            ("artifact_schema_version", json!(1)),
            ("physical_format", json!("ndjson")),
            ("media_type", json!("application/x-ndjson")),
        ],
    );
    let android_changes = br#"{"header":{"schema":"healthmd.raw-changes","version":1,"archiveId":"arch-1","chainId":"chain-1","sequence":7},"manifest":{"schema":"healthmd.raw-changes.manifest","version":1,"status":"COMPLETE","archiveId":"arch-1","chainId":"chain-1","sequence":7,"eventCount":1},"events":[{"observedAt":"2026-03-16T08:00:00Z","record":{"wireType":"steps","start_date":"2026-03-16T07:00:00Z","value":500}}]}"#;
    let android_partial = br#"{"schema":"healthmd.health_data","schema_version":4,"date":"2026-03-15","type":"health-data","activity":{"steps":812}}"#;
    let uploads = [
        producer_upload(
            &provider,
            "apple",
            "external_provider_daily",
            "healthmd.external_provider_daily",
            1,
            &complete(),
        ),
        producer_upload(
            android_snapshot,
            "android",
            "raw_snapshot",
            "healthmd.raw-snapshot",
            1,
            &complete(),
        ),
        (ndjson_manifest, snapshot_ndjson.as_slice()),
        producer_upload(
            android_changes,
            "android",
            "raw_changes",
            "healthmd.raw-changes",
            1,
            &complete(),
        ),
        producer_upload(
            android_partial,
            "android",
            "health_data_daily",
            "healthmd.health_data",
            4,
            &json!({"type":"partial","finalized":true,"covered_owner_dates":["2026-03-16","2026-03-15"]}),
        ),
    ];
    let pins = [
        (
            "8b74f7c5a32b99a9a04b3b5bd8057d6fb1bbbb29d05089632b7b7e2b94888209",
            "8dfcf2cf3e40413dba2ba62e38d08367774ffca6b07ce2e09c84c5bd92e72189",
        ),
        (
            "3ddad88c04148024f40325fb2d2ba2764437b5a5fb6ce1f034022a139519f75a",
            "ee7425f1257dc1e9825ac7bbeb21f1384927d065856428ceddbb056f027b2f1d",
        ),
        (
            "70df6d346ee5eb139b439a5014176651c154df38dc2549b69d6ec8a30f77f151",
            "1ae7529d9ef8ecb08302afdcf4cd6540dd554e16b676bde3d0cc9194eb663567",
        ),
        (
            "8269b68fbd64f8f8e27604a83b55245425d5befdd5a6ce4e534d2dbdecfeb4a4",
            "a79e594260274ef3f850d568ab0be8bd19debb192abb8ddccda2bf0bd4e94e3d",
        ),
        (
            "124efb45c6356a767117d869efcc959cbb86fa9f99b14562a2ba64b949e25df1",
            "918cb3c88b34409b15c2da3adc5edd9ae943aee3fb03b2fb5a8f7d8c4434d637",
        ),
    ];
    for (index, (manifest, bytes)) in uploads.iter().enumerate() {
        let (manifest_pin, artifact_pin) = pins[index];
        assert_eq!(digest_of(&manifest[..manifest.len() - 1]), manifest_pin);
        assert_eq!(digest_of(bytes), artifact_pin);
        let role = if index == uploads.len() - 1 {
            "finalized_partial"
        } else {
            "complete"
        };
        println!(
            "qualification-upload {role} {} {}",
            digest_of(&manifest[..manifest.len() - 1]),
            digest_of(bytes)
        );
    }

    let stock = Path::new(env!("CARGO_BIN_EXE_healthmd"));
    let reference = run_producer_uploads(stock, &uploads, false);
    if let Some(candidate) = std::env::var_os("HEALTHMD_AGENT_INGEST_SHADOW_CLI") {
        let shadow = run_producer_uploads(Path::new(&candidate), &uploads, true);
        assert!(
            shadow == reference,
            "the gateway must return the exact incumbent HTTP bytes"
        );
        println!(
            "qualification-producers external provider, JSON and NDJSON raw snapshots, raw changes, and retained Android partial"
        );
    }
}

fn producer_upload<'a>(
    bytes: &'a [u8],
    platform: &str,
    kind: &str,
    schema: &str,
    version: u32,
    completeness: &Value,
) -> (Vec<u8>, &'a [u8]) {
    (
        manifest_for(
            bytes,
            completeness,
            &[
                ("platform", json!(platform)),
                ("artifact_kind", json!(kind)),
                ("artifact_schema", json!(schema)),
                ("artifact_schema_version", json!(version)),
            ],
        ),
        bytes,
    )
}

fn run_producer_uploads(
    binary: &Path,
    uploads: &[(Vec<u8>, &[u8])],
    compare: bool,
) -> Vec<Vec<u8>> {
    let layout = qualification_layout(compare);
    let diagnostics = layout.root.path().join("ingest-producers.stderr");
    let server = GatewayServer::spawn_with(&layout, [48_347, 48_349], &[], binary, |_| {
        Stdio::from(std::fs::File::create(&diagnostics).unwrap())
    });
    let receipts: Vec<_> = uploads
        .iter()
        .map(|(manifest, bytes)| {
            let response = post_ingest(server.port, manifest, bytes);
            assert_eq!(response.status, 200);
            let receipt = response.json();
            assert_eq!(receipt["outcome"], "accepted");
            assert_eq!(receipt["stored"]["revision_id"], digest_of(bytes));
            response.body
        })
        .collect();
    let retained: Value = serde_json::from_slice(receipts.last().unwrap()).unwrap();
    assert_eq!(
        retained["partition"]["authoritative"]["revision_id"],
        digest_of(uploads[uploads.len() - 2].1)
    );
    assert_eq!(retained["partition"]["complete_revision_present"], true);
    assert_eq!(retained["partition"]["partial_revision_present"], true);
    assert_eq!(
        retained["stored"]["completeness"]["covered_owner_dates"],
        json!(["2026-03-16", "2026-03-15"])
    );
    let store = rusqlite::Connection::open_with_flags(
        layout.database(),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    for (_, original) in uploads {
        let stored: Vec<u8> = store
            .query_row(
                "SELECT payload FROM artifacts WHERE artifact_id = ?1",
                [digest_of(original)],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            stored == *original,
            "gateway must retain the exact original bytes"
        );
    }
    if compare {
        expect_ingest_observations(
            &diagnostics,
            &[
                "complete",
                "complete",
                "complete",
                "complete",
                "finalized_partial",
            ],
        );
    } else {
        assert!(std::fs::read(&diagnostics).unwrap().is_empty());
    }
    receipts
}

#[test]
#[ignore = "requires the separately sealed private ingest CLI"]
fn installed_ingest_compares_precommit_refusals() {
    let _gateway_serialization = gateway_suite_lock();
    let artifact =
        include_bytes!("../../../tests/typescript-host/agent-data/ingest-replay/day.json");
    let manifest = manifest_for(artifact, &complete(), &[]);
    assert_eq!(
        digest_of(&manifest[..manifest.len() - 1]),
        "a6dd03f1a14262e3155279bfbc0216a7773fb4e587689602b2edb2ff4dce8abe"
    );
    let malformed = b"{\"completeness\":\n".as_slice();
    let unknown = b"{\"extra\":true,\"completeness\":{\"type\":\"complete\"}}\n".as_slice();
    let unfinalized =
        b"{\"extra\":true,\"completeness\":{\"type\":\"partial\",\"finalized\":false}}\n"
            .as_slice();
    let cases = [
        (malformed, "manifest_incomplete"),
        (unknown, "manifest_incomplete"),
        (unfinalized, "transient"),
    ];
    let refused_pins = [
        "b00ea47258f08c097796a505b92ba0dd5f6f14317f6b4c1ded242e40a129b5ae",
        "7d621b08eedd6fdb7921206fb49a6475253a43ecd19f87fa6f8ae8b3dd8e8264",
        "09e04b334cb948c9323d5064c2e61cc17ebbfd943ed975a1514c316e22f68c9e",
    ];
    for ((wire, _), pin) in cases.iter().zip(refused_pins) {
        assert_eq!(digest_of(&wire[..wire.len() - 1]), pin);
        println!("qualification-manifest-refusal {pin}");
    }
    let stock = Path::new(env!("CARGO_BIN_EXE_healthmd"));
    let native = run_precommit_refusals(stock, &cases, &manifest, artifact, false);
    if let Some(candidate) = std::env::var_os("HEALTHMD_AGENT_INGEST_SHADOW_CLI") {
        let observed =
            run_precommit_refusals(Path::new(&candidate), &cases, &manifest, artifact, true);
        assert!(observed == native, "pre-commit receipt bytes must match");
        println!(
            "qualification-refusals manifest incomplete, unfinalized, and absent-partition integrity; no artifact or revision written"
        );
    }
}

fn run_precommit_refusals(
    binary: &Path,
    cases: &[(&[u8], &str)],
    manifest: &[u8],
    artifact: &[u8],
    compare: bool,
) -> Vec<Vec<u8>> {
    let layout = qualification_layout(compare);
    let diagnostics = layout.root.path().join("ingest-refusals.stderr");
    let server = GatewayServer::spawn_with(&layout, [48_347, 48_349], &[], binary, |_| {
        Stdio::from(std::fs::File::create(&diagnostics).unwrap())
    });
    let original_path = layout.database();
    let parked = original_path.with_extension("parked");
    std::fs::rename(&original_path, &parked).unwrap();
    let mut receipts: Vec<_> = cases
        .iter()
        .map(|(wire, code)| {
            let response = post_ingest(server.port, wire, artifact);
            assert_eq!(response.status, 200);
            assert_eq!(response.json()["rejection"]["code"], *code);
            assert!(response.json().get("partition").is_none());
            assert!(
                !original_path.exists(),
                "manifest refusal opened the database"
            );
            response.body
        })
        .collect();
    // Missing framing is still handled at the native HTTP boundary.
    let unframed = post_ingest(server.port, b"{invalid but no newline", &[]);
    assert_eq!(unframed.json()["rejection"]["code"], "manifest_incomplete");
    assert!(!original_path.exists());
    receipts.push(unframed.body);
    std::fs::rename(parked, &original_path).unwrap();

    let mut corrupt = artifact.to_vec();
    corrupt[0] ^= 1;
    for (bytes, code) in [
        (&artifact[..artifact.len() - 1], "truncated"),
        (corrupt.as_slice(), "checksum_invalid"),
    ] {
        let response = post_ingest(server.port, manifest, bytes);
        assert_eq!(response.status, 200);
        assert_eq!(response.json()["rejection"]["code"], code);
        assert!(response.json().get("partition").is_none());
        receipts.push(response.body);
    }
    if compare {
        expect_ingest_observations(
            &diagnostics,
            &[
                "manifest_incomplete",
                "manifest_incomplete",
                "transient",
                "truncated",
                "checksum_invalid",
            ],
        );
    } else {
        assert!(std::fs::read(&diagnostics).unwrap().is_empty());
    }
    let store = rusqlite::Connection::open_with_flags(
        &original_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let rows: (u32,u32,u32) = store.query_row(
        "SELECT (SELECT count(*) FROM artifacts), (SELECT count(*) FROM ingested_partitions), (SELECT count(*) FROM supersessions)",
        [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    ).unwrap();
    assert_eq!(rows, (0, 0, 0));
    receipts
}
