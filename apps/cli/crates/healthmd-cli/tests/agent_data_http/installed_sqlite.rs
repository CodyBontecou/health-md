use super::*;
use std::{path::Path, time::Instant};

#[path = "../fixtures/frozen_agent_data_database.rs"]
mod frozen_database_fixture;
use frozen_database_fixture::{DATABASE_REVISION, freeze_empty_database, import_database};

fn spawn(
    binary: &Path,
    database: &Path,
    grant: &Path,
    diagnostics: &Path,
    ports: [u16; 2],
) -> HttpMcpServer {
    HttpMcpServer::spawn_command(ports, |port| {
        let mut command = serve_command(binary, port);
        command
            .env_clear()
            .arg("--database")
            .arg(database)
            .arg("--grant")
            .arg(grant)
            .stderr(std::fs::File::create(diagnostics).unwrap());
        command
    })
}

fn shutdown(server: &mut HttpMcpServer) {
    assert!(
        Command::new("/bin/kill")
            .args(["-INT", &server.child.id().to_string()])
            .status()
            .unwrap()
            .success()
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(status) = server.child.try_wait().unwrap() {
            assert!(status.success());
            return;
        }
        assert!(Instant::now() < deadline, "native HTTP shutdown timed out");
        thread::sleep(Duration::from_millis(25));
    }
}

fn call(server: &mut HttpMcpServer, name: &str, arguments: Value) -> (Vec<u8>, Value) {
    let raw = server.request(
        "tools/call",
        &json!({"name":format!("healthmd_data_{name}"),"arguments":arguments}),
    );
    let reply = raw.json();
    assert_eq!(reply["result"]["isError"], false);
    let text = reply["result"]["content"][0]["text"].as_str().unwrap();
    (raw.body, serde_json::from_str(text).unwrap())
}

fn sequence(server: &mut HttpMcpServer, digest: &str) -> Vec<Vec<u8>> {
    let initialize = server.initialize();
    assert_eq!(initialize["result"]["protocolVersion"], PROTOCOL_VERSION);
    let catalog = call(server, "catalog", json!({}));
    assert_eq!(catalog.1["receipt"]["index_revision"], DATABASE_REVISION);
    let artifacts = call(server, "artifacts", json!({}));
    let records = call(
        server,
        "records",
        json!({
            "metrics":{"type":"explicit","metric_ids":["healthmd.raw-snapshot#wire:steps"]},
            "detail_level":"lossless",
        }),
    );
    let record = call(
        server,
        "record_read",
        json!({"record_id":records.1["items"][0]["record_id"]}),
    );
    let artifact = call(server, "artifact_read", json!({"artifact_id":digest}));
    let (_, head) = call(
        server,
        "artifact_read",
        json!({"artifact_id":digest,"page":page(1,2052,None)}),
    );
    let (_, next) = call(
        server,
        "artifact_read",
        json!({"artifact_id":digest,"page":page(1,2052,head["next_cursor"].as_str())}),
    );
    assert_eq!(head["items"][0]["byte_count"], 3);
    assert_eq!(next["items"][0]["offset"], 3);
    assert_eq!(
        server.request("ping", &json!({})).json()["result"],
        json!({})
    );
    vec![catalog.0, artifacts.0, records.0, record.0, artifact.0]
}

#[test]
#[ignore = "requires a separately sealed macOS private CLI build"]
fn installed_sqlite_http_preserves_native_transport() {
    let corpus = Corpus::build();
    let root = corpus.root.path();
    let database = root.join("synthetic.sqlite");
    freeze_empty_database(&database, &root.join("empty"));
    import_database(&database, &root.join("exports"));
    let grant = corpus.grant_bulk();
    let digest = healthmd_protocol::transfer::sha256_hex(&snapshot_ndjson_bytes());
    let stock_binary = Path::new(env!("CARGO_BIN_EXE_healthmd"));
    let native_log = root.join("native.stderr");
    let mut stock = spawn(
        stock_binary,
        &database,
        &grant,
        &native_log,
        [48_271, 48_273],
    );
    let expected = sequence(&mut stock, &digest);
    shutdown(&mut stock);
    assert!(std::fs::read(&native_log).unwrap().is_empty());
    let Some(candidate) = std::env::var_os("HEALTHMD_AGENT_DATA_SHADOW_CLI") else {
        return;
    };
    let binary = Path::new(&candidate);
    let unavailable = std::env::var_os("HEALTHMD_AGENT_DATA_SHADOW_EXPECT_UNAVAILABLE").is_some();
    let diagnostics = root.join("shadow.stderr");
    let mut observed = spawn(binary, &database, &grant, &diagnostics, [48_281, 48_283]);
    let frame = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":"healthmd_data_catalog","arguments":{}}});
    let denied_host = observed.post_with_host("untrusted.example", &frame);
    let denied_origin = observed.raw().post(
        &format!("127.0.0.1:{}", observed.port),
        "/mcp",
        &frame.to_string(),
        &[("origin", "https://untrusted.example")],
    );
    for denial in [denied_host, denied_origin] {
        assert_eq!(denial.status, 403);
        assert!(denial.body.is_empty());
    }
    assert!(sequence(&mut observed, &digest) == expected);
    shutdown(&mut observed);
    let events = std::fs::read_to_string(&diagnostics).unwrap();
    if unavailable {
        assert_eq!(events, "healthmd Agent Data shadow: unavailable\n");
    } else {
        let expected = [
            "catalog",
            "artifacts",
            "records",
            "record_read",
            "artifact_read",
            "artifact_read",
            "artifact_read",
        ]
        .map(|operation| format!("healthmd Agent Data shadow: database {operation} match"));
        assert_eq!(events.lines().collect::<Vec<_>>(), expected);
    }

    let scoped = corpus.grant_steps_only();
    let mut restricted = spawn(binary, &database, &scoped, &diagnostics, [48_291, 48_293]);
    restricted.initialize();
    let (_, listing) = call(&mut restricted, "artifacts", json!({}));
    assert_eq!(listing["items"], json!([]));
    let denial = restricted
        .request(
            "tools/call",
            &json!({
                "name":"healthmd_data_artifact_read", "arguments":{"artifact_id":digest},
            }),
        )
        .json();
    assert_eq!(denial["result"]["isError"], true);
    let error: Value =
        serde_json::from_str(denial["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(error["error"], "healthmd_agent_bulk_download_denied");
    shutdown(&mut restricted);
    assert!(std::fs::read(&diagnostics).unwrap().is_empty());

    let invalid_listener = |binary: &Path| {
        Command::new(binary)
            .args([
                "mcp",
                "serve-data",
                "--serve-transport",
                "streamable-http",
                "--bind",
                "0.0.0.0:48271",
                "--database",
            ])
            .arg(root.join("missing.sqlite"))
            .arg("--grant")
            .arg(&grant)
            .env_clear()
            .output()
            .unwrap()
    };
    let stock_refusal = invalid_listener(stock_binary);
    let candidate_refusal = invalid_listener(binary);
    assert!(!stock_refusal.status.success());
    assert!(String::from_utf8_lossy(&stock_refusal.stderr).contains("loopback"));
    assert_eq!(candidate_refusal.status, stock_refusal.status);
    assert!(
        candidate_refusal.stdout == stock_refusal.stdout
            && candidate_refusal.stderr == stock_refusal.stderr
    );
    println!(
        "qualification-http exact native replies, Host/Origin and scoped refusals, unsafe bind refused before backing open"
    );
}

#[test]
#[ignore = "requires the separately sealed synthetic stalled preview CLI"]
fn stalled_sqlite_http_reaps_preview_while_native_stays_live() {
    let candidate = std::env::var_os("HEALTHMD_AGENT_DATA_STALLED_CLI").unwrap();
    let corpus = Corpus::build();
    let root = corpus.root.path();
    let database = root.join("synthetic.sqlite");
    freeze_empty_database(&database, &root.join("empty"));
    import_database(&database, &root.join("exports"));
    let diagnostics = root.join("stall.stderr");
    let mut server = spawn(
        Path::new(&candidate),
        &database,
        &corpus.grant_bulk(),
        &diagnostics,
        [48_301, 48_303],
    );
    server.initialize();
    assert_eq!(
        call(&mut server, "catalog", json!({})).1["receipt"]["index_revision"],
        DATABASE_REVISION
    );
    assert_eq!(
        server.request("ping", &json!({})).json()["result"],
        json!({})
    );
    let deadline = Instant::now() + Duration::from_secs(25);
    let events = loop {
        let events = std::fs::read_to_string(&diagnostics).unwrap();
        if !events.is_empty() {
            break events;
        }
        assert!(Instant::now() < deadline, "preview was not reaped");
        thread::sleep(Duration::from_millis(25));
    };
    assert_eq!(
        events,
        "healthmd Agent Data shadow: database catalog timeout reaped\n"
    );
    assert_eq!(
        call(&mut server, "artifacts", json!({})).1["items"]
            .as_array()
            .unwrap()
            .len(),
        5
    );
    shutdown(&mut server);
    assert_eq!(std::fs::read_to_string(&diagnostics).unwrap(), events);
    println!(
        "qualification-http stalled preview reaped, native ping and artifacts served, graceful shutdown"
    );
}
