use super::*;
use std::{
    path::Path,
    time::{Instant, UNIX_EPOCH},
};

#[path = "../fixtures/frozen_agent_data_database.rs"]
mod frozen_database_fixture;
use frozen_database_fixture::{DATABASE_REVISION, freeze_empty_database, import_database};

#[path = "../fixtures/agent_data_s3_double.rs"]
mod object_fixture;
use object_fixture::{
    OBJECT_BUCKET, OBJECT_STORE_DOUBLE_PORTS, OBJECT_TEST_ACCESS_KEY_ID,
    OBJECT_TEST_SECRET_ACCESS_KEY, S3Double,
};

enum Backing {
    Directory { exports: PathBuf, index: PathBuf },
    Database(PathBuf),
    Object { double: S3Double, index: PathBuf },
}

impl Backing {
    fn kind_and_revision(&self) -> (&'static str, &'static str) {
        match self {
            Self::Directory { .. } => (
                "directory",
                "8ce17b8072b6b62e5d2e8e691d32a0e7f005c64769d81041a90d04bf846dfd1d",
            ),
            Self::Database(_) => ("database", DATABASE_REVISION),
            Self::Object { .. } => (
                "object_store",
                "9339749aa35d907743a4315b0f4ba8076b4c68199d5a2a148b9b6858dfd092b7",
            ),
        }
    }

    fn add_to(&self, command: &mut Command) {
        match self {
            Self::Directory { exports, index } => {
                command
                    .arg("--directory")
                    .arg(exports)
                    .arg("--index")
                    .arg(index);
            }
            Self::Database(database) => {
                command.arg("--database").arg(database);
            }
            Self::Object { double, index } => {
                command
                    .arg("--object-store-url")
                    .arg(format!("http://127.0.0.1:{}", double.port))
                    .args(["--bucket", OBJECT_BUCKET, "--prefix", "exports/"])
                    .arg("--index")
                    .arg(index)
                    .env(
                        "HEALTHMD_OBJECT_STORE_ACCESS_KEY_ID",
                        OBJECT_TEST_ACCESS_KEY_ID,
                    )
                    .env(
                        "HEALTHMD_OBJECT_STORE_SECRET_ACCESS_KEY",
                        OBJECT_TEST_SECRET_ACCESS_KEY,
                    );
            }
        }
    }
}

fn spawn(
    binary: &Path,
    backing: &Backing,
    grant: &Path,
    diagnostics: &Path,
    ports: [u16; 2],
) -> HttpMcpServer {
    HttpMcpServer::spawn_command(ports, |port| {
        let mut command = serve_command(binary, port);
        command
            .env_clear()
            .arg("--grant")
            .arg(grant)
            .stderr(std::fs::File::create(diagnostics).unwrap());
        backing.add_to(&mut command);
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

fn sequence(server: &mut HttpMcpServer, backing: &Backing, digest: &str) -> Vec<Vec<u8>> {
    let initialize = server.initialize();
    assert_eq!(initialize["result"]["protocolVersion"], PROTOCOL_VERSION);
    let catalog = call(server, "catalog", json!({}));
    let (kind, revision) = backing.kind_and_revision();
    assert_eq!(catalog.1["receipt"]["source_kind"], kind);
    assert_eq!(catalog.1["receipt"]["index_revision"], revision);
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
fn installed_http_backings_preserve_native_transport() {
    let corpus = Corpus::build();
    let root = corpus.root.path();
    let database = root.join("synthetic.sqlite");
    freeze_empty_database(&database, &root.join("empty"));
    let exports = root.join("exports");
    import_database(&database, &exports);
    // Re-create the stdio qualification corpus without changing the existing HTTP corpus.
    std::fs::write(exports.join("notes.txt"), b"not health data").unwrap();
    std::fs::write(exports.join("broken.json"),
        br#"{"schema":"healthmd.health_data","schema_version":8,"date":"2026-13-45","type":"health-data"}"#,
    ).unwrap();
    let modified = UNIX_EPOCH + Duration::from_secs(1_767_322_245);
    let times = std::fs::FileTimes::new().set_modified(modified);
    let mut objects = std::collections::BTreeMap::new();
    for entry in std::fs::read_dir(&exports).unwrap() {
        let entry = entry.unwrap();
        std::fs::File::options()
            .write(true)
            .open(entry.path())
            .unwrap()
            .set_times(times)
            .unwrap();
        objects.insert(
            format!("exports/{}", entry.file_name().to_str().unwrap()),
            std::fs::read(entry.path()).unwrap(),
        );
    }
    let grant = corpus.grant_bulk();
    let grant_json: Value = serde_json::from_slice(&std::fs::read(&grant).unwrap()).unwrap();
    objects.insert(
        "exports/misplaced-grant.json".to_owned(),
        serde_json::to_vec(&grant_json).unwrap(),
    );
    let backings = [
        Backing::Database(database),
        Backing::Directory {
            exports,
            index: root.join("indexes/qualify-directory.json"),
        },
        Backing::Object {
            double: S3Double::spawn(objects, &OBJECT_STORE_DOUBLE_PORTS),
            index: root.join("indexes/qualify-object.json"),
        },
    ];
    for backing in &backings {
        qualify_backing(&corpus, backing, &grant);
        if let Backing::Object { double, .. } = backing {
            double.assert_read_only_traffic("configured HTTP qualification");
            assert!(
                double
                    .requests()
                    .iter()
                    .any(|(_, target)| target.contains("list-type=2"))
            );
        }
    }
}

fn qualify_backing(corpus: &Corpus, backing: &Backing, grant: &Path) {
    let root = corpus.root.path();
    let digest = healthmd_protocol::transfer::sha256_hex(&snapshot_ndjson_bytes());
    let stock_binary = Path::new(env!("CARGO_BIN_EXE_healthmd"));
    let native_log = root.join("native.stderr");
    let mut stock = spawn(stock_binary, backing, grant, &native_log, [48_271, 48_273]);
    let expected = sequence(&mut stock, backing, &digest);
    shutdown(&mut stock);
    assert!(std::fs::read(&native_log).unwrap().is_empty());
    let Some(candidate) = std::env::var_os("HEALTHMD_AGENT_DATA_SHADOW_CLI") else {
        return;
    };
    let binary = Path::new(&candidate);
    let unavailable = std::env::var_os("HEALTHMD_AGENT_DATA_SHADOW_EXPECT_UNAVAILABLE").is_some();
    let diagnostics = root.join("shadow.stderr");
    let mut observed = spawn(binary, backing, grant, &diagnostics, [48_281, 48_283]);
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
    assert!(sequence(&mut observed, backing, &digest) == expected);
    shutdown(&mut observed);
    let events = std::fs::read_to_string(&diagnostics).unwrap();
    let (kind, _) = backing.kind_and_revision();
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
        .map(|operation| format!("healthmd Agent Data shadow: {kind} {operation} match"));
        assert_eq!(events.lines().collect::<Vec<_>>(), expected);
    }

    let scoped = corpus.grant_steps_only();
    let mut restricted = spawn(binary, backing, &scoped, &diagnostics, [48_291, 48_293]);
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
        "qualification-http {kind} exact native replies, Host/Origin and scoped refusals, unsafe bind refused before backing open"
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
        &Backing::Database(database),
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
