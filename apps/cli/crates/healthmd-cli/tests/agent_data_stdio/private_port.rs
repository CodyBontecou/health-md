//! Synthetic installed-process conformance. Only the native test owner has store paths or keys.

use super::*;
use base64::engine::general_purpose::STANDARD;
use healthmd_cli::mcp::{
    DataServeOptions, DirectoryArtifactStore, ObjectStoreArtifactStore, SqliteArtifactStore,
    data_snapshot::{
        NativeAgentDataCapability, NativeAgentDataCursor, NativeAgentDataLineCapability,
        NativeAgentDataSnapshot,
    },
};
use healthmd_operations::{
    AgentDataQueryRequest, ArtifactStore, BackendError, CallContext, CallerIdentity,
};
use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader};

const MAX_REPLY_BYTES: u64 = 4 * (64_u64 * 1024 * 1024).div_ceil(3) + 4096;
const CHILD_PORT: &str = "HEALTHMD_AGENT_DATA_PREVIEW_CHILD_PORT";
const CHILD_GRANT: &str = "HEALTHMD_AGENT_DATA_PREVIEW_CHILD_GRANT";
const CHILD_INDEX: &str = "HEALTHMD_AGENT_DATA_PREVIEW_CHILD_INDEX";

enum Store {
    Directory(DirectoryArtifactStore),
    Database(SqliteArtifactStore),
    Object(ObjectStoreArtifactStore),
}

impl Store {
    fn backing(&self) -> &'static str {
        match self {
            Self::Directory(_) => "directory",
            Self::Database(_) => "database",
            Self::Object(_) => "object_store",
        }
    }
    fn cursor(&self) -> NativeAgentDataCursor {
        match self {
            Self::Directory(store) => store.native_cursor(),
            Self::Database(store) => store.native_cursor(),
            Self::Object(store) => store.native_cursor(),
        }
    }
    async fn snapshot(&self) -> NativeAgentDataSnapshot {
        match self {
            Self::Directory(store) => store.native_snapshot().await,
            Self::Database(store) => store.native_snapshot().await,
            Self::Object(store) => store.native_snapshot().await,
        }
        .unwrap()
    }
    async fn expected(&self, query: AgentDataQueryRequest) -> Result<Value, BackendError> {
        let context = CallContext {
            caller: CallerIdentity::local_read_only(),
            cancellation: tokio_util::sync::CancellationToken::new(),
            session_id: None,
            progress: None,
        };
        match self {
            Self::Directory(store) => store.query_page(&context, query).await,
            Self::Database(store) => store.query_page(&context, query).await,
            Self::Object(store) => store.query_page(&context, query).await,
        }
    }
}

struct Preview {
    input: tokio::process::ChildStdin,
    output: BufReader<tokio::process::ChildStdout>,
    child: tokio::process::Child,
    cursor: NativeAgentDataCursor,
    snapshot: Option<NativeAgentDataSnapshot>,
    tokens: BTreeMap<String, NativeAgentDataCapability>,
    line_tokens: BTreeMap<String, NativeAgentDataLineCapability>,
    next_token: u64,
    next_line_token: u64,
    reads: usize,
    chunk_requests: Vec<(u64, usize)>,
    record_lines_read: usize,
}

impl Preview {
    async fn open(store: &Store) -> Self {
        let node = PathBuf::from(std::env::var_os("HEALTHMD_AGENT_DATA_TEST_NODE").unwrap());
        let package = PathBuf::from(std::env::var_os("HEALTHMD_AGENT_DATA_TEST_PACKAGE").unwrap());
        assert!(node.is_absolute() && package.is_absolute());
        let dist = package.join("dist");
        let mut child = tokio::process::Command::new(node)
            .env_clear()
            .kill_on_drop(true)
            .arg("--permission")
            .arg(format!("--allow-fs-read={}/*", dist.display()))
            .arg(dist.join("desktop/internal/private-agent-data-runner.mjs"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let mut preview = Self {
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child,
            cursor: store.cursor(),
            snapshot: None,
            tokens: BTreeMap::new(),
            line_tokens: BTreeMap::new(),
            next_token: 0,
            next_line_token: 0,
            reads: 0,
            chunk_requests: Vec::new(),
            record_lines_read: 0,
        };
        preview.send(json!({"probe":1})).await;
        let attestation = preview.exchange(store).await;
        assert_eq!(attestation["version"], 1);
        assert!(!attestation["loadedLibraries"].as_array().unwrap().is_empty());
        preview.send(json!({"version":2,"backing":store.backing(),"productVersion":env!("CARGO_PKG_VERSION")})).await;
        assert_eq!(preview.exchange(store).await, json!({"ready":1}));
        preview
    }

    async fn send(&mut self, value: Value) {
        let mut bytes = serde_json::to_vec(&value).unwrap();
        bytes.push(b'\n');
        self.input.write_all(&bytes).await.unwrap();
    }

    async fn exchange(&mut self, store: &Store) -> Value {
        loop {
            use tokio::io::AsyncReadExt as _;
            let mut bytes = Vec::new();
            (&mut self.output)
                .take(MAX_REPLY_BYTES)
                .read_until(b'\n', &mut bytes)
                .await
                .unwrap();
            assert_eq!(
                bytes.last(),
                Some(&b'\n'),
                "private preview failed to reply"
            );
            let value: Value = serde_json::from_slice(&bytes).unwrap();
            let Some(method) = value["method"].as_str() else {
                return value;
            };
            let response = match method {
                "grant" => store.snapshot().await.grant().unwrap(),
                "catalog" | "artifacts" | "records" => {
                    let snapshot = store.snapshot().await;
                    self.tokens.clear();
                    self.line_tokens.clear();
                    let mut bind = |capability| {
                        self.next_token = self.next_token.checked_add(1).unwrap();
                        let token = self.next_token.to_string();
                        self.tokens.insert(token.clone(), capability);
                        json!(token)
                    };
                    let projection = match method {
                        "catalog" => snapshot.catalog(),
                        "artifacts" => snapshot.artifacts(&mut bind),
                        _ => snapshot.records_with_ndjson_lines(&mut bind, |capability| {
                            // Distinct namespaces prevent token type substitution.
                            self.next_line_token = self.next_line_token.checked_add(1).unwrap();
                            let token = format!("line-{}", self.next_line_token);
                            self.line_tokens.insert(token.clone(), capability);
                            json!(token)
                        }),
                    };
                    self.snapshot = Some(snapshot);
                    projection
                }
                "read" => {
                    let token = value["token"].as_str().unwrap();
                    if let Some(capability) = self.tokens.get(token) {
                        match self
                            .snapshot
                            .as_ref()
                            .unwrap()
                            .read_verified_artifact(capability)
                            .await
                        {
                            Ok(bytes) => {
                                self.reads += 1;
                                json!({"status":"success","bytes":STANDARD.encode(bytes)})
                            }
                            Err(error) => read_failure(&error),
                        }
                    } else {
                        json!({"status":"failure","reason":"index_invalid"})
                    }
                }
                "read_chunk" => {
                    let token = value["token"].as_str().unwrap();
                    let offset = value["offset"].as_str().unwrap().parse().unwrap();
                    let maximum = usize::try_from(value["maximumBytes"].as_u64().unwrap()).unwrap();
                    self.chunk_requests.push((offset, maximum));
                    if let Some(capability) = self.tokens.get(token) {
                        match self
                            .snapshot
                            .as_ref()
                            .unwrap()
                            .read_verified_artifact_chunk(capability, offset, maximum)
                            .await
                        {
                            Ok((bytes, length)) => {
                                assert!(bytes.len() <= maximum);
                                json!({"status":"success","bytes":STANDARD.encode(bytes),"totalByteCount":length.to_string()})
                            }
                            Err(error) => read_failure(&error),
                        }
                    } else {
                        json!({"status":"failure","reason":"index_invalid"})
                    }
                }
                "read_ndjson_record" => {
                    let artifact = self.tokens.get(value["artifactToken"].as_str().unwrap());
                    let line = self.line_tokens.get(value["lineToken"].as_str().unwrap());
                    if let (Some(artifact), Some(line)) = (artifact, line) {
                        match self
                            .snapshot
                            .as_ref()
                            .unwrap()
                            .read_verified_ndjson_record(artifact, line)
                            .await
                        {
                            Ok(bytes) => {
                                self.record_lines_read += 1;
                                assert!(bytes.len() <= 2_097_152);
                                json!({"status":"success","bytes":STANDARD.encode(bytes)})
                            }
                            Err(error) => read_failure(&error),
                        }
                    } else {
                        json!({"status":"failure","reason":"index_invalid"})
                    }
                }
                "sign" => json!(
                    STANDARD.encode(self.cursor.sign(&decode(&value["bytes"], 8192)).unwrap())
                ),
                "verify" => json!(
                    self.cursor
                        .verify(
                            &decode(&value["bytes"], 8192),
                            &decode(&value["signature"], 32)
                        )
                        .unwrap()
                ),
                _ => panic!("unsupported private preview method"),
            };
            self.send(json!({"value":response})).await;
        }
    }

    async fn query(&mut self, store: &Store, id: u32, operation: Value, page: Value) -> Value {
        let name = operation["type"].as_str().unwrap();
        let expected = store.expected(AgentDataQueryRequest::from_value(json!({
            "schema":"healthmd.agent_data_query","schema_version":1,"operation":operation,"page":page,
        })).unwrap()).await;
        let mut arguments = operation.as_object().unwrap().clone();
        arguments.remove("type");
        arguments.insert("page".into(), page);
        let frame = json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":format!("healthmd_data_{name}"),"arguments":arguments}});
        self.send(json!({"request":STANDARD.encode(serde_json::to_vec(&frame).unwrap())}))
            .await;
        let reply = self.exchange(store).await;
        let message: Value = serde_json::from_slice(&decode(&reply["reply"], 1_048_576)).unwrap();
        assert_eq!(message["id"], id);
        let (is_error, expected) = match expected {
            Ok(value) => (false, value),
            Err(error) => (true, json!({"error":error.code,"message":error.message})),
        };
        assert_eq!(message["result"]["isError"], is_error);
        assert_eq!(
            message["result"]["content"][0]["text"].as_str().unwrap(),
            serde_json::to_string(&expected).unwrap()
        );
        expected
    }

    async fn close(mut self) {
        self.send(json!({"close":true})).await;
        drop(self.input);
        assert!(self.child.wait().await.unwrap().success());
    }
}

fn read_failure(error: &BackendError) -> Value {
    let reason = match error.code.as_str() {
        "healthmd_agent_source_changed" => "source_changed",
        "healthmd_agent_cursor_invalid" => "cursor_invalid",
        "healthmd_agent_store_corrupt" => "store_corrupt",
        _ => "index_invalid",
    };
    json!({"status":"failure","reason":reason})
}

fn decode(value: &Value, maximum: usize) -> Vec<u8> {
    let value = value.as_str().unwrap();
    assert!(value.len() <= MAX_REPLY_BYTES as usize);
    let bytes = STANDARD.decode(value).unwrap();
    assert!(bytes.len() <= maximum);
    bytes
}

async fn compare(store: Store) {
    let mut preview = Preview::open(&store).await;
    let grant = preview.snapshot.as_ref().unwrap().grant().unwrap();
    let grant: Value = serde_json::from_str(grant["grantJson"].as_str().unwrap()).unwrap();
    let bulk = grant["bulk_download"].as_bool().unwrap();
    let raw_allowed = grant["detail_levels"]
        .as_array()
        .unwrap()
        .contains(&json!("lossless"));
    let page = json!({"max_items":250,"max_bytes":262144,"cursor":null});
    let head = preview
        .query(
            &store,
            1,
            json!({"type":"catalog"}),
            json!({"max_items":1,"max_bytes":262144,"cursor":null}),
        )
        .await;
    if bulk {
        let cursor = head["next_cursor"].as_str().unwrap();
        preview
            .query(
                &store,
                2,
                json!({"type":"catalog"}),
                json!({"max_items":1,"max_bytes":262144,"cursor":cursor}),
            )
            .await;
    }
    let artifacts = preview
        .query(&store, 3, json!({"type":"artifacts"}), page.clone())
        .await;
    let records = preview.query(&store, 4, json!({"type":"records","metrics":{"type":"explicit","metric_ids":["healthmd.health_data#/activity/steps"]},"sources":{"type":"all_available"},"dates":{"type":"all_available"},"times":{"type":"all_available"},"detail_level":"common"}), page.clone()).await;
    preview
        .query(
            &store,
            5,
            json!({"type":"record_read","record_id":records["items"][0]["record_id"]}),
            page.clone(),
        )
        .await;
    let digest = healthmd_protocol::transfer::sha256_hex(&snapshot_ndjson_bytes());
    let available = artifacts["items"].as_array().unwrap();
    if bulk {
        assert!(available.iter().any(|row| row["artifact_id"] == digest));
    } else {
        assert!(available.is_empty());
    }
    let reads = preview.reads;
    let download = json!({"type":"artifact_read","artifact_id":digest});
    let artifact = preview
        .query(
            &store,
            6,
            download.clone(),
            json!({"max_items":1,"max_bytes":2052,"cursor":null}),
        )
        .await;
    assert!(reads >= 2);
    if bulk {
        assert_eq!(artifact["items"][0]["byte_count"], 3);
        let cursor = artifact["next_cursor"].as_str().unwrap();
        let next = preview
            .query(
                &store,
                7,
                download,
                json!({
                    "max_items":1,"max_bytes":2052,"cursor":cursor,
                }),
            )
            .await;
        assert_eq!(next["items"][0]["offset"], 3);
        assert_eq!(preview.chunk_requests, [(0, 3), (3, 3)]);
    } else {
        assert_eq!(artifact["error"], "healthmd_agent_bulk_download_denied");
        assert!(preview.chunk_requests.is_empty());
    }
    assert_eq!(preview.reads, reads);
    let raw_records = preview.query(&store, 8, json!({
        "type":"records",
        "metrics":{"type":"explicit","metric_ids":["healthmd.raw-snapshot#wire:steps"]},
        "sources":{"type":"all_available"},"dates":{"type":"all_available"},"times":{"type":"all_available"},
        "detail_level":"lossless",
    }), json!({"max_items":250,"max_bytes":262144,"cursor":null})).await;
    if raw_allowed {
        let rows = raw_records["items"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        preview
            .query(
                &store,
                9,
                json!({"type":"record_read","record_id":rows[0]["record_id"]}),
                json!({"max_items":250,"max_bytes":262144,"cursor":null}),
            )
            .await;
        assert_eq!(preview.record_lines_read, 2);
    } else {
        assert!(raw_records["items"].as_array().unwrap().is_empty());
        assert_eq!(preview.record_lines_read, 0);
    }
    assert_eq!(preview.reads, reads);
    preview.close().await;
}

fn qualify(store: Store) {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            tokio::time::timeout(Duration::from_secs(45), compare(store))
                .await
                .unwrap();
        });
}

fn common_and_raw_steps_grant(corpus: &Corpus) -> PathBuf {
    corpus.write_grant(
        "common-and-raw-steps.json",
        &grant(
            json!({"type":"explicit","metric_ids":[
                "healthmd.health_data#/activity/steps", "healthmd.raw-snapshot#wire:steps",
            ]}),
            all_available(),
            all_available(),
            all_available(),
            json!(["common", "lossless"]),
            false,
        ),
    )
}

#[test]
#[ignore = "requires an explicitly supplied packed preview and pinned Node runtime"]
fn installed_private_directory_compares_all_five_native_tools() {
    let corpus = Corpus::build();
    for (scope, grant) in [
        ("bulk", corpus.grant_bulk()),
        ("steps", corpus.grant_steps_only()),
        ("common-and-raw-steps", common_and_raw_steps_grant(&corpus)),
    ] {
        let store = DirectoryArtifactStore::open(DataServeOptions::Directory {
            directory: corpus.exports(),
            grant,
            index: Some(
                corpus
                    .root
                    .path()
                    .join(format!("indexes/private-{scope}.json")),
            ),
        })
        .unwrap();
        qualify(Store::Directory(store));
    }
}

#[test]
#[ignore = "requires an explicitly supplied packed preview and pinned Node runtime"]
fn installed_private_database_compares_all_five_native_tools() {
    let corpus = Corpus::build();
    for grant in [
        corpus.grant_bulk(),
        corpus.grant_steps_only(),
        common_and_raw_steps_grant(&corpus),
    ] {
        let endpoint = corpus.database_endpoint(&grant);
        let StoreBacking::Database { database } = endpoint.backing else {
            unreachable!()
        };
        let store = SqliteArtifactStore::open(DataServeOptions::Database { database, grant })
            .unwrap();
        qualify(Store::Database(store));
    }
}

#[tokio::test]
#[ignore = "requires an explicitly supplied packed preview and pinned Node runtime"]
async fn installed_private_database_preserves_refresh_and_payload_integrity() {
    let corpus = Corpus::build();
    let grant = corpus.grant_bulk();
    let endpoint = corpus.database_endpoint(&grant);
    let StoreBacking::Database { database } = endpoint.backing else {
        unreachable!()
    };
    let store = Store::Database(
        SqliteArtifactStore::open(DataServeOptions::Database {
            database: database.clone(),
            grant,
        })
        .unwrap(),
    );
    tokio::time::timeout(Duration::from_secs(45), async {
        let mut preview = Preview::open(&store).await;
        let head = preview
            .query(
                &store,
                1,
                json!({"type":"catalog"}),
                json!({"max_items":1,"max_bytes":262144,"cursor":null}),
            )
            .await;
        let mut changed_day = bare_daily();
        changed_day["activity"]["steps"] = json!(54321);
        write_json(&corpus.exports().join("bare.json"), &changed_day);
        healthmd_cli::mcp::import_data(database.clone(), corpus.exports())
            .await
            .unwrap();
        let stale = preview
            .query(
                &store,
                2,
                json!({"type":"catalog"}),
                json!({"max_items":1,"max_bytes":262144,"cursor":head["next_cursor"].as_str().unwrap()}),
            )
            .await;
        assert_eq!(stale["error"], "healthmd_agent_cursor_stale");

        let digest = healthmd_protocol::transfer::sha256_hex(&snapshot_ndjson_bytes());
        let raw_records = preview.query(&store, 3, json!({
            "type":"records",
            "metrics":{"type":"explicit","metric_ids":["healthmd.raw-snapshot#wire:steps"]},
            "sources":{"type":"all_available"},"dates":{"type":"all_available"},"times":{"type":"all_available"},
            "detail_level":"lossless",
        }), json!({"max_items":250,"max_bytes":262144,"cursor":null})).await;
        let raw_id = raw_records["items"][0]["record_id"].as_str().unwrap();
        let reads = preview.reads;
        let record_lines_read = preview.record_lines_read;
        // Mutate only the disposable synthetic database after the verified bytes were indexed.
        let writer = rusqlite::Connection::open(&database).unwrap();
        assert_eq!(
            writer
                .execute(
                    "UPDATE artifacts SET payload = zeroblob(byte_count) WHERE artifact_id = ?1",
                    [&digest],
                )
                .unwrap(),
            1
        );
        drop(writer);
        let chunk = preview
            .query(
                &store,
                4,
                json!({"type":"artifact_read","artifact_id":digest}),
                json!({"max_items":1,"max_bytes":2052,"cursor":null}),
            )
            .await;
        let record = preview
            .query(
                &store,
                5,
                json!({"type":"record_read","record_id":raw_id}),
                json!({"max_items":250,"max_bytes":262144,"cursor":null}),
            )
            .await;
        assert_eq!(chunk["error"], "healthmd_agent_store_corrupt");
        assert_eq!(record["error"], "healthmd_agent_store_corrupt");
        assert_eq!(preview.chunk_requests, [(0, 3)]);
        assert_eq!(preview.reads, reads);
        assert_eq!(preview.record_lines_read, record_lines_read);
        preview.close().await;
    })
    .await
    .unwrap();
}

#[test]
#[ignore = "requires an explicitly supplied packed preview and pinned Node runtime"]
fn installed_private_object_compares_all_five_native_tools() {
    if let Ok(port) = std::env::var(CHILD_PORT) {
        let port: u16 = port.parse().unwrap();
        assert!(OBJECT_STORE_DOUBLE_PORTS.contains(&port));
        let store = ObjectStoreArtifactStore::open(DataServeOptions::ObjectStore {
            url: format!("http://127.0.0.1:{port}"),
            bucket: OBJECT_BUCKET.into(),
            prefix: Some("exports/".into()),
            grant: PathBuf::from(std::env::var_os(CHILD_GRANT).unwrap()),
            index: Some(PathBuf::from(std::env::var_os(CHILD_INDEX).unwrap())),
        })
        .unwrap();
        qualify(Store::Object(store));
        return;
    }
    let corpus = Corpus::build();
    for grant in [
        corpus.grant_bulk(),
        corpus.grant_steps_only(),
        common_and_raw_steps_grant(&corpus),
    ] {
        let endpoint = corpus.object_store_endpoint(&grant);
        let StoreBacking::ObjectStore { double, index } = &endpoint.backing else {
            unreachable!()
        };
        let output = Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "private_port::installed_private_object_compares_all_five_native_tools",
            ])
            .envs(endpoint.environment())
            .env(CHILD_PORT, double.port.to_string())
            .env(CHILD_GRANT, &endpoint.grant)
            .env(CHILD_INDEX, index)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        endpoint.assert_double_clean("installed private TypeScript preview");
    }
}
