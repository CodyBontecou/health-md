use super::*;

#[path = "../fixtures/agent_data_http_client.rs"]
mod http_client;
use http_client::{HttpMcpServer, qualification_reads, serve_command, shutdown};

fn spawn(
    binary: &Path,
    arguments: &[String],
    diagnostics: &Path,
    ports: [u16; 2],
) -> HttpMcpServer {
    HttpMcpServer::spawn_command(ports, |port| {
        let mut command = serve_command(binary, port);
        command
            .env_clear()
            .args(&arguments[2..])
            .stderr(std::fs::File::create(diagnostics).unwrap());
        apply_common_environment(&mut command, Some(&fixture("object-store-tls-ca.pem")));
        command
    })
}

fn cancelled_listing(server: &HttpMcpServer, double: &TlsS3Double, diagnostics: &Path) -> Vec<u8> {
    let (entered, release) = double.hold_next_listing();
    thread::scope(|scope| {
        let pending = scope.spawn(|| {
            server.request_body(&json!({
                "jsonrpc":"2.0", "id":99, "method":"tools/call",
                "params":{"name":"healthmd_data_catalog","arguments":{}},
            }))
        });
        entered
            .recv_timeout(Duration::from_secs(5))
            .expect("a verified TLS listing is in flight");
        let accepted = server.post_session(&json!({
            "jsonrpc":"2.0", "method":"notifications/cancelled",
            "params":{"requestId":99,"reason":"synthetic cancellation"},
        }));
        assert_eq!(accepted.status, 202);
        assert!(accepted.body.is_empty());
        let ping = server.request_body(&json!({"jsonrpc":"2.0","id":100,"method":"ping"}));
        assert_eq!(ping.json()["result"], json!({}));
        assert!(std::fs::read(diagnostics).unwrap().is_empty());
        release.send(()).unwrap();

        let response = pending.join().unwrap();
        let reply = response.json();
        assert_eq!(reply["id"], 99);
        assert_eq!(reply["result"]["isError"], true);
        let error: Value =
            serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(error["error"], "healthmd_request_cancelled");
        response.body
    })
}

#[test]
#[ignore = "requires the sealed macOS private CLI with native HTTP and object-store TLS"]
fn installed_http_and_s3_tls_preserve_native_responses_and_cancellation() {
    let corpus = Corpus::build();
    let double = TlsS3Double::spawn(corpus.objects());
    let url = format!("https://127.0.0.1:{}", double.port);
    let grant = corpus.grant_bulk();
    let arguments =
        object_store_arguments(&url, &grant, &fresh_index(&corpus, "private-http-tls.json"));
    let digest = healthmd_protocol::transfer::sha256_hex(&snapshot_ndjson_bytes());
    let stock_binary = Path::new(env!("CARGO_BIN_EXE_healthmd"));
    let stock_log = corpus.root.path().join("http-stock.stderr");
    let mut stock = spawn(stock_binary, &arguments, &stock_log, [48_321, 48_323]);
    assert_eq!(
        stock.initialize()["result"]["protocolVersion"],
        http_client::PROTOCOL_VERSION
    );
    let cancelled = cancelled_listing(&stock, &double, &stock_log);
    let expected = qualification_reads(&mut stock, &digest, "object_store", PRIVATE_TLS_REVISION);
    shutdown(&mut stock);
    assert!(std::fs::read(&stock_log).unwrap().is_empty());

    if let Some(candidate) = std::env::var_os("HEALTHMD_AGENT_DATA_SHADOW_CLI") {
        let binary = Path::new(&candidate);
        let diagnostics = corpus.root.path().join("http-shadow.stderr");
        let mut shadow = spawn(binary, &arguments, &diagnostics, [48_331, 48_333]);
        let frame = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
            "params":{"name":"healthmd_data_catalog","arguments":{}}});
        let host = shadow.post_with_host("untrusted.example", &frame);
        let origin = shadow.raw().post(
            &format!("127.0.0.1:{}", shadow.port),
            "/mcp",
            &frame.to_string(),
            &[("origin", "https://untrusted.example")],
        );
        assert_eq!((host.status, origin.status), (403, 403));
        assert!(host.body.is_empty() && origin.body.is_empty());
        shadow.initialize();
        assert_eq!(cancelled_listing(&shadow, &double, &diagnostics), cancelled);
        assert!(
            qualification_reads(&mut shadow, &digest, "object_store", PRIVATE_TLS_REVISION)
                == expected
        );
        shutdown(&mut shadow);
        let observed = std::fs::read_to_string(&diagnostics).unwrap();
        let events = [
            "catalog",
            "artifacts",
            "records",
            "record_read",
            "artifact_read",
            "artifact_read",
            "artifact_read",
        ]
        .map(|op| format!("healthmd Agent Data shadow: object_store {op} match"));
        assert_eq!(observed.lines().collect::<Vec<_>>(), events);

        let scoped_grant = corpus.write_grant("no-bulk-http-tls.json", &super::grant(false));
        let scoped_args = object_store_arguments(
            &url,
            &scoped_grant,
            &fresh_index(&corpus, "private-http-tls-scoped.json"),
        );
        let mut scoped = spawn(binary, &scoped_args, &diagnostics, [48_341, 48_343]);
        scoped.initialize();
        let (denial, failed) = scoped.call(
            "healthmd_data_artifact_read",
            &json!({"artifact_id":digest}),
        );
        assert!(failed);
        assert_eq!(denial["error"], "healthmd_agent_bulk_download_denied");
        shutdown(&mut scoped);
        assert!(std::fs::read(&diagnostics).unwrap().is_empty());

        let reject = |binary: &Path| {
            let mut command = serve_command(binary, 48_351);
            command
                .env_clear()
                .args(&arguments[2..])
                .stdout(Stdio::piped());
            apply_common_environment(&mut command, None);
            command.output().unwrap()
        };
        let stock_refusal = reject(stock_binary);
        let shadow_refusal = reject(binary);
        assert!(!stock_refusal.status.success());
        assert_eq!(stock_refusal.status.code(), shadow_refusal.status.code());
        assert!(stock_refusal.stdout.is_empty() && shadow_refusal.stdout.is_empty());
        assert_eq!(stock_refusal.stderr, shadow_refusal.stderr);
        assert!(String::from_utf8_lossy(&shadow_refusal.stderr).contains("TLS"));
        println!(
            "qualification-http-tls five exact bodies, two cursor pages, active cancellation, policy refusals and native untrusted-CA error"
        );
    }
    let requests = double.requests();
    let bucket = format!("/{BUCKET}");
    assert!(requests.iter().all(|(method, target)| {
        matches!(method.as_str(), "GET" | "HEAD")
            && target
                .strip_prefix(&bucket)
                .is_some_and(|rest| rest.starts_with(['/', '?']))
    }));
    assert!(requests.iter().any(|(method, _)| method == "HEAD"));
    double.assert_no_failures("native HTTP retained signed read-only TLS egress");
}
