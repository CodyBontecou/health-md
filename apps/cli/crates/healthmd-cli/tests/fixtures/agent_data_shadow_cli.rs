//! Shared stdio driver for the private Agent Data CLI qualification.

use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::{
    io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader},
    process::{
        Child as AsyncChild, ChildStdin as AsyncStdin, ChildStdout, Command as AsyncCommand,
    },
};

pub(super) struct Cli {
    child: AsyncChild,
    input: AsyncStdin,
    output: BufReader<ChildStdout>,
    stderr: PathBuf,
    next_id: usize,
}

impl Cli {
    pub(super) async fn open(
        binary: &Path,
        arguments: &[String],
        environment: &[(String, String)],
        stderr: PathBuf,
    ) -> Self {
        let mut child = AsyncCommand::new(binary)
            .args(arguments)
            .env_clear()
            .envs(environment.iter().map(|(key, value)| (key, value)))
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
                json!({"protocolVersion":"2025-11-25","capabilities":{}}),
            )
            .await;
        assert_eq!(result["protocolVersion"], "2025-11-25");
        client
            .send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await;
        client
    }

    pub(super) async fn send(&mut self, frame: Value) {
        let mut bytes = serde_json::to_vec(&frame).unwrap();
        bytes.push(b'\n');
        self.input.write_all(&bytes).await.unwrap();
        self.input.flush().await.unwrap();
    }

    pub(super) async fn request(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        self.send(json!({"jsonrpc":"2.0","id":self.next_id,"method":method,"params":params}))
            .await;
        let reply = self.reply().await;
        assert_eq!(reply["id"], self.next_id);
        reply["result"].clone()
    }

    pub(super) async fn reply(&mut self) -> Value {
        let mut line = String::new();
        self.output.read_line(&mut line).await.unwrap();
        serde_json::from_str(&line).expect("one complete CLI JSON-RPC response")
    }

    pub(super) async fn tool(&mut self, name: &str, arguments: Value) -> (Value, String) {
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

    pub(super) async fn close(self) -> String {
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

    pub(super) fn diagnostics(&self) -> String {
        std::fs::read_to_string(&self.stderr).unwrap()
    }
}

pub(super) async fn sequence(cli: &mut Cli, digest: &str) -> (String, Vec<String>) {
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

fn page(max_items: usize, max_bytes: usize, cursor: Option<&str>) -> Value {
    json!({"max_items":max_items,"max_bytes":max_bytes,"cursor":cursor})
}
