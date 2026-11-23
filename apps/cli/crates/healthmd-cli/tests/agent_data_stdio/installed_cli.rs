//! End-to-end qualification of the private build through the actual serve-data CLI.

use super::*;
use std::{path::Path, time::UNIX_EPOCH};
use tokio::{
    io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader},
    process::{
        Child as AsyncChild, ChildStdin as AsyncStdin, ChildStdout, Command as AsyncCommand,
    },
};

const STDIO_DEADLINE: Duration = Duration::from_secs(45);
const FIXTURE_GRANT: &str = "a99fd36f1072dd74ca7fbf5e6ff7b81b871b420a1240ea13e621218db81bd85b";
const DIRECTORY_REVISION: &str = "8ce17b8072b6b62e5d2e8e691d32a0e7f005c64769d81041a90d04bf846dfd1d";
const OBJECT_REVISION: &str = "9339749aa35d907743a4315b0f4ba8076b4c68199d5a2a148b9b6858dfd092b7";

struct Cli {
    child: AsyncChild,
    input: AsyncStdin,
    output: BufReader<ChildStdout>,
    stderr: PathBuf,
    next_id: usize,
}

impl Cli {
    async fn open(binary: &Path, endpoint: &StoreEndpoint) -> Self {
        let stderr = endpoint.grant.with_extension(format!(
            "{}.stderr",
            INDEX_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        let mut child = AsyncCommand::new(binary)
            .args(endpoint.argv())
            .env_clear()
            .envs(endpoint.environment())
            .env(
                "NODE_OPTIONS",
                "--require=/nonexistent/agent-data-test-preload.cjs",
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(std::fs::File::create(&stderr).unwrap())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut client = Self {
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child,
            stderr,
            next_id: 0,
        };
        let result = client
            .request(
                "initialize",
                json!({"protocolVersion":PROTOCOL_VERSION,"capabilities":{}}),
            )
            .await;
        assert_eq!(result["protocolVersion"], PROTOCOL_VERSION);
        client
            .send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await;
        client
    }

    async fn send(&mut self, frame: Value) {
        let mut bytes = serde_json::to_vec(&frame).unwrap();
        bytes.push(b'\n');
        self.input.write_all(&bytes).await.unwrap();
        self.input.flush().await.unwrap();
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        self.send(json!({"jsonrpc":"2.0","id":self.next_id,"method":method,"params":params}))
            .await;
        let mut line = String::new();
        self.output.read_line(&mut line).await.unwrap();
        let reply: Value = serde_json::from_str(&line).expect("one complete CLI JSON-RPC response");
        assert_eq!(reply["id"], self.next_id);
        reply["result"].clone()
    }

    async fn tool(&mut self, name: &str, arguments: Value) -> (Value, String) {
        let reply = self
            .request(
                "tools/call",
                json!({"name":format!("healthmd_data_{name}"),"arguments":arguments}),
            )
            .await;
        assert_eq!(
            reply["isError"], false,
            "{name} must succeed in the fixed synthetic corpus"
        );
        let bytes = reply["content"][0]["text"].as_str().unwrap().to_owned();
        (serde_json::from_str(&bytes).unwrap(), bytes)
    }

    async fn close(self) -> String {
        let Self {
            mut child,
            input,
            mut output,
            stderr,
            ..
        } = self;
        drop(input);
        let mut remaining = String::new();
        assert_eq!(output.read_line(&mut remaining).await.unwrap(), 0);
        assert!(child.wait().await.unwrap().success());
        std::fs::read_to_string(stderr).unwrap()
    }
}

/// Keep the original fixture bytes and make native directory revisions reproducible.
fn frozen_corpus() -> Corpus {
    let corpus = Corpus::build();
    let modified = UNIX_EPOCH + Duration::from_secs(1_767_322_245);
    let times = std::fs::FileTimes::new().set_modified(modified);
    for entry in std::fs::read_dir(corpus.exports()).unwrap() {
        std::fs::File::options()
            .write(true)
            .open(entry.unwrap().path())
            .unwrap()
            .set_times(times)
            .unwrap();
    }
    corpus
}

async fn sequence(cli: &mut Cli) -> (String, Vec<String>) {
    let catalog = cli.tool("catalog", json!({})).await;
    let revision = catalog.0["receipt"]["index_revision"]
        .as_str()
        .unwrap()
        .to_owned();
    let artifacts = cli.tool("artifacts", json!({})).await;
    let records = cli
        .tool(
            "records",
            json!({
                "metrics":{"type":"explicit","metric_ids":["healthmd.raw-snapshot#wire:steps"]},
                "detail_level":"lossless",
            }),
        )
        .await;
    let record = cli
        .tool(
            "record_read",
            json!({"record_id":records.0["items"][0]["record_id"]}),
        )
        .await;
    let digest = healthmd_protocol::transfer::sha256_hex(&snapshot_ndjson_bytes());
    let download = cli
        .tool("artifact_read", json!({"artifact_id":digest}))
        .await;
    let head = cli
        .tool(
            "artifact_read",
            json!({"artifact_id":digest,"page":page(1,2052,None)}),
        )
        .await;
    let cursor = head.0["next_cursor"].as_str().unwrap();
    let next = cli
        .tool(
            "artifact_read",
            json!({"artifact_id":digest,"page":page(1,2052,Some(cursor))}),
        )
        .await;
    assert_eq!(head.0["items"][0]["byte_count"], 3);
    assert_eq!(next.0["items"][0]["offset"], 3);
    assert_eq!(cli.request("ping", json!({})).await, json!({}));
    (
        revision,
        vec![catalog.1, artifacts.1, records.1, record.1, download.1],
    )
}

async fn qualify() {
    let stock = Path::new(env!("CARGO_BIN_EXE_healthmd"));
    let candidate = std::env::var_os("HEALTHMD_AGENT_DATA_SHADOW_CLI").map(PathBuf::from);
    let unavailable = std::env::var_os("HEALTHMD_AGENT_DATA_SHADOW_EXPECT_UNAVAILABLE").is_some();
    let corpus = frozen_corpus();
    let grant = corpus.grant_bulk();
    let grant: healthmd_operations::data::AgentDataGrant =
        serde_json::from_slice(&std::fs::read(&grant).unwrap()).unwrap();
    let grant_digest =
        healthmd_protocol::transfer::sha256_hex(&serde_json::to_vec(&grant).unwrap());
    assert_eq!(grant_digest, FIXTURE_GRANT);
    let grant_path = corpus.grant_bulk();
    let directory = StoreEndpoint::directory(
        corpus.exports(),
        grant_path.clone(),
        corpus.root.path().join("indexes/qualify.json"),
    );
    let object = corpus.object_store_endpoint(&grant_path);
    for (endpoint, pinned_revision) in
        [(&directory, DIRECTORY_REVISION), (&object, OBJECT_REVISION)]
    {
        let mut incumbent = Cli::open(stock, endpoint).await;
        let (revision, expected) = sequence(&mut incumbent).await;
        assert_eq!(revision, pinned_revision);
        assert_eq!(incumbent.close().await, "");
        let kind = endpoint.expected_source_kind();
        println!("qualification-pin {kind} {revision} {grant_digest}");

        if let Some(candidate) = &candidate {
            let mut shadow = Cli::open(candidate, endpoint).await;
            assert!(
                sequence(&mut shadow).await == (revision, expected),
                "native stdio bytes must match"
            );
            let observed = shadow.close().await;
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
            if unavailable {
                assert_eq!(observed, "healthmd Agent Data shadow: unavailable\n");
                println!("qualification-fallback {kind} unchanged native responses");
            } else {
                assert_eq!(observed.lines().collect::<Vec<_>>(), expected);
                println!("qualification-match {kind} seven exact comparisons and clean EOF");
            }

            let scoped = endpoint.with_grant(&corpus.grant_steps_only());
            let mut refused = Cli::open(candidate, &scoped).await;
            assert_eq!(
                refused.tool("artifacts", json!({})).await.0["items"],
                json!([])
            );
            assert_eq!(refused.close().await, "");
            println!("qualification-unadmitted-grant {kind} no comparison");
        }
        endpoint.assert_double_clean("installed command qualification");
    }
    if let Some(candidate) = &candidate {
        std::fs::write(corpus.exports().join("unadmitted.json"), BROKEN_JSON).unwrap();
        let mut refused = Cli::open(candidate, &directory).await;
        assert_eq!(
            refused.tool("artifacts", json!({})).await.0["items"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
        assert_eq!(refused.close().await, "");
        println!("qualification-unadmitted-index directory no comparison");
    }
}

#[test]
#[ignore = "standalone synthetic CLI qualification and loopback object-store witness"]
fn actual_serve_data_commands() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            tokio::time::timeout(STDIO_DEADLINE, qualify())
                .await
                .unwrap();
        });
}
