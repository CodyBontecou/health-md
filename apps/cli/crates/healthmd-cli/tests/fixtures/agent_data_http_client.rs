//! Shared native loopback Streamable HTTP test client and process custody.

use std::{
    fmt::Write as _,
    io::{Read as _, Write as _},
    net::TcpStream,
    process::{Child, Command, Stdio},
    thread,
    time::Duration,
};

use serde_json::{Value, json};

pub(super) const PROTOCOL_VERSION: &str = "2025-11-25";
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(30);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);

// ---------------------------------------------------------------------------
// Std-only loopback HTTP/1.1 client
// ---------------------------------------------------------------------------

/// One parsed HTTP/1.1 response. Only the small profile the MCP transport emits is supported:
/// `Content-Length`-framed bodies, optional chunked transfer decoding, and connection close.
pub(super) struct HttpResponse {
    pub(super) status: u16,
    headers: Vec<(String, String)>,
    pub(super) body: Vec<u8>,
}

impl HttpResponse {
    pub(super) fn header(&self, name: &str) -> Option<&str> {
        let lower = name.to_ascii_lowercase();
        self.headers
            .iter()
            .find(|(key, _)| *key == lower)
            .map(|(_, value)| value.as_str())
    }

    pub(super) fn json(&self) -> Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|error| panic!("body is not JSON ({error}): {:?}", self.body))
    }
}

pub(super) struct RawHttp {
    pub(super) port: u16,
}

impl RawHttp {
    /// Issue one request on a fresh connection (`Connection: close`), framed by an exact
    /// `Content-Length` body. `host` overrides the `Host` header value for validation checks.
    pub(super) fn post(
        &self,
        host: &str,
        path: &str,
        body: &str,
        extra_headers: &[(&str, &str)],
    ) -> HttpResponse {
        let mut stream = connect(self.port);
        stream
            .set_read_timeout(Some(RESPONSE_TIMEOUT))
            .expect("read timeout");
        stream
            .set_write_timeout(Some(RESPONSE_TIMEOUT))
            .expect("write timeout");
        let mut request = format!(
            "POST {path} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\n\
             Accept: application/json, text/event-stream\r\nConnection: close\r\n\
             Content-Length: {}\r\n",
            body.len()
        );
        for (name, value) in extra_headers {
            let _ = write!(request, "{name}: {value}\r\n");
        }
        request.push_str("\r\n");
        request.push_str(body);
        stream
            .write_all(request.as_bytes())
            .expect("write HTTP request");
        stream.flush().expect("flush HTTP request");
        read_response(&mut stream)
    }
}

fn connect(port: u16) -> TcpStream {
    TcpStream::connect(("127.0.0.1", port)).expect("connect to the loopback MCP listener")
}

/// Read and parse one complete HTTP/1.1 response from the socket.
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
    let header_bytes = raw[..header_end].to_vec();
    let text = String::from_utf8_lossy(&header_bytes);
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
    let header = |name: &str| {
        headers
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
    };
    if header("transfer-encoding")
        .is_some_and(|value| value.to_ascii_lowercase().contains("chunked"))
    {
        while !chunked_body_complete(&body) {
            let read = stream.read(&mut chunk).expect("read chunked body");
            assert!(read > 0, "connection closed inside a chunked body");
            body.extend_from_slice(&chunk[..read]);
        }
        body = decode_chunked_body(&body);
    } else if let Some(length) = header("content-length").map(|value| {
        value
            .parse::<usize>()
            .unwrap_or_else(|_| panic!("invalid content length: {value}"))
    }) {
        while body.len() < length {
            let read = stream.read(&mut chunk).expect("read body");
            assert!(read > 0, "connection closed inside the body");
            body.extend_from_slice(&chunk[..read]);
        }
        body.truncate(length);
    } else {
        loop {
            let read = match stream.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => read,
            };
            body.extend_from_slice(&chunk[..read]);
        }
    }
    HttpResponse {
        status,
        headers,
        body,
    }
}

/// Locate the end of the header block (the blank line after the headers).
fn find_header_end(raw: &[u8]) -> Option<usize> {
    raw.windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|position| position + 4)
}

fn chunked_body_complete(body: &[u8]) -> bool {
    try_decode_chunked(body).is_ok()
}

fn decode_chunked_body(body: &[u8]) -> Vec<u8> {
    match try_decode_chunked(body) {
        Ok(bytes) => bytes,
        Err(()) => panic!("chunked body terminated mid-chunk: {body:?}"),
    }
}

fn try_decode_chunked(body: &[u8]) -> Result<Vec<u8>, ()> {
    let mut decoded = Vec::new();
    let mut cursor = 0_usize;
    loop {
        let line_end = body[cursor..]
            .windows(2)
            .position(|window| window == b"\r\n")
            .map(|position| cursor + position)
            .ok_or(())?;
        let size_text = std::str::from_utf8(&body[cursor..line_end]).map_err(|_| ())?;
        let size_text = size_text.split(';').next().unwrap_or_default().trim();
        let size = usize::from_str_radix(size_text, 16).map_err(|_| ())?;
        cursor = line_end + 2;
        if size == 0 {
            return Ok(decoded);
        }
        let end = cursor.checked_add(size).ok_or(())?;
        if body.len() < end + 2 {
            return Err(());
        }
        decoded.extend_from_slice(&body[cursor..end]);
        cursor = end + 2;
    }
}

// ---------------------------------------------------------------------------
// MCP-over-HTTP session and server supervision
// ---------------------------------------------------------------------------

pub(super) struct HttpMcpServer {
    pub(super) child: Child,
    pub(super) port: u16,
    session: Option<String>,
    next_id: u64,
}

impl HttpMcpServer {
    pub(super) fn spawn_command(ports: [u16; 2], command: impl Fn(u16) -> Command) -> Self {
        let mut attempts = Vec::new();
        for port in ports {
            if std::net::TcpListener::bind(("127.0.0.1", port)).is_err() {
                continue;
            }
            let mut child = command(port)
                .spawn()
                .expect("healthmd mcp serve-data should launch");
            if wait_for_listener(&mut child, port) {
                return Self {
                    child,
                    port,
                    session: None,
                    next_id: 0,
                };
            }
            let _ = child.kill();
            let _ = child.wait();
            attempts.push(port);
        }
        panic!("no loopback candidate port answered; attempted {attempts:?} of {ports:?}");
    }

    pub(super) fn raw(&self) -> RawHttp {
        RawHttp { port: self.port }
    }

    /// Perform the initialize handshake the transport requires, capturing the session header.
    pub(super) fn initialize(&mut self) -> Value {
        let response = self.raw().post(
            &format!("127.0.0.1:{}", self.port),
            "/mcp",
            &json!({
                "jsonrpc": "2.0",
                "id": self.allocate_id(),
                "method": "initialize",
                "params": {"protocolVersion": PROTOCOL_VERSION, "capabilities": {}}
            })
            .to_string(),
            &[],
        );
        assert_eq!(
            response.status, 200,
            "initialize must succeed: {:?}",
            response.body
        );
        let session = response
            .header("mcp-session-id")
            .expect("initialize returns mcp-session-id")
            .to_owned();
        let result = response.json();
        self.session = Some(session);
        self.notify("notifications/initialized");
        result
    }

    /// Send a notification; the transport answers `202 Accepted` with no body.
    fn notify(&mut self, method: &str) {
        let mut extra = Vec::new();
        if let Some(session) = &self.session {
            extra.push(("mcp-session-id", session.as_str()));
            extra.push(("mcp-protocol-version", PROTOCOL_VERSION));
        }
        let response = self.raw().post(
            &format!("127.0.0.1:{}", self.port),
            "/mcp",
            &json!({"jsonrpc": "2.0", "method": method}).to_string(),
            &extra,
        );
        assert_eq!(response.status, 202, "notification must be accepted");
        assert!(response.body.is_empty(), "notifications carry no body");
    }

    pub(super) fn request(&mut self, method: &str, params: &Value) -> HttpResponse {
        self.next_id += 1;
        let id = self.next_id;
        self.request_body(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        }))
    }

    pub(super) fn request_body(&self, body: &Value) -> HttpResponse {
        let response = self.post_session(body);
        assert_eq!(
            response.status, 200,
            "request must succeed: {:?}",
            response.body
        );
        response
    }

    pub(super) fn post_session(&self, body: &Value) -> HttpResponse {
        let mut extra = Vec::new();
        if let Some(session) = &self.session {
            extra.push(("mcp-session-id", session.as_str()));
            extra.push(("mcp-protocol-version", PROTOCOL_VERSION));
        }
        self.raw().post(
            &format!("127.0.0.1:{}", self.port),
            "/mcp",
            &body.to_string(),
            &extra,
        )
    }

    /// Post an arbitrary JSON-RPC document with a custom `Host` (validation checks).
    pub(super) fn post_with_host(&self, host: &str, body: &Value) -> HttpResponse {
        let mut extra = Vec::new();
        if let Some(session) = &self.session {
            extra.push(("mcp-session-id", session.as_str()));
        }
        self.raw().post(host, "/mcp", &body.to_string(), &extra)
    }

    /// Call one fixed MCP tool and return its text payload plus `isError`.
    pub(super) fn call(&mut self, name: &str, arguments: &Value) -> (Value, bool) {
        let response = self.request("tools/call", &json!({"name": name, "arguments": arguments}));
        let value = response.json();
        assert_eq!(value["jsonrpc"], json!("2.0"), "JSON-RPC 2.0 envelope");
        let result = value["result"].as_object().expect("tools/call result");
        assert_eq!(
            serde_json::to_value(result.keys().collect::<Vec<_>>()).unwrap(),
            json!(["content", "isError"]),
            "{name} result envelope must carry exactly content and isError"
        );
        let content = result["content"].as_array().expect("content array");
        assert_eq!(content.len(), 1, "{name} returns exactly one content item");
        assert_eq!(content[0]["type"], json!("text"));
        let payload: Value = serde_json::from_str(content[0]["text"].as_str().expect("text"))
            .unwrap_or_else(|error| panic!("{name} text content is not JSON: {error}"));
        (payload, result["isError"].as_bool().expect("isError"))
    }

    fn allocate_id(&mut self) -> u64 {
        self.next_id += 1;
        self.next_id
    }
}

pub(super) fn serve_command(binary: &std::path::Path, port: u16) -> Command {
    let mut command = Command::new(binary);
    command
        .args([
            "mcp",
            "serve-data",
            "--serve-transport",
            "streamable-http",
            "--bind",
        ])
        .arg(format!("127.0.0.1:{port}"))
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    command
}

impl Drop for HttpMcpServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Wait until the port accepts a connection or the child exits. The transport binds only after
/// the store, grant, and listener policy validate, so an accepting socket means a ready server.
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

#[cfg(target_os = "macos")]
pub(super) fn shutdown(server: &mut HttpMcpServer) {
    assert!(
        Command::new("/bin/kill")
            .args(["-INT", &server.child.id().to_string()])
            .status()
            .unwrap()
            .success()
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(status) = server.child.try_wait().unwrap() {
            assert!(status.success());
            return;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "native HTTP shutdown timed out"
        );
        thread::sleep(Duration::from_millis(25));
    }
}

#[cfg(target_os = "macos")]
pub(super) fn call_success(
    server: &mut HttpMcpServer,
    name: &str,
    arguments: Value,
) -> (Vec<u8>, Value) {
    let response = server.request(
        "tools/call",
        &json!({"name":format!("healthmd_data_{name}"),"arguments":arguments}),
    );
    let reply = response.json();
    assert_eq!(reply["result"]["isError"], false);
    let text = reply["result"]["content"][0]["text"].as_str().unwrap();
    (response.body, serde_json::from_str(text).unwrap())
}

/// Return the exact non-cursor responses and verify chunk continuation within this session.
#[cfg(target_os = "macos")]
pub(super) fn qualification_reads(
    server: &mut HttpMcpServer,
    digest: &str,
    kind: &str,
    revision: &str,
) -> Vec<Vec<u8>> {
    let chunk_page = |cursor: Option<&str>| json!({"max_items":1,"max_bytes":2052,"cursor":cursor});
    let catalog = call_success(server, "catalog", json!({}));
    assert_eq!(catalog.1["receipt"]["source_kind"], kind);
    assert_eq!(catalog.1["receipt"]["index_revision"], revision);
    let artifacts = call_success(server, "artifacts", json!({}));
    let records = call_success(
        server,
        "records",
        json!({
            "metrics":{"type":"explicit","metric_ids":["healthmd.raw-snapshot#wire:steps"]},
            "detail_level":"lossless",
        }),
    );
    let record = call_success(
        server,
        "record_read",
        json!({"record_id":records.1["items"][0]["record_id"]}),
    );
    let artifact = call_success(server, "artifact_read", json!({"artifact_id":digest}));
    let (_, head) = call_success(
        server,
        "artifact_read",
        json!({"artifact_id":digest,"page":chunk_page(None)}),
    );
    let (_, next) = call_success(
        server,
        "artifact_read",
        json!({"artifact_id":digest,"page":chunk_page(head["next_cursor"].as_str())}),
    );
    assert_eq!(head["items"][0]["byte_count"], 3);
    assert_eq!(next["items"][0]["offset"], 3);
    vec![catalog.0, artifacts.0, records.0, record.0, artifact.0]
}
