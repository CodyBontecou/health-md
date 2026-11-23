//! Build-only read-only Agent Data comparison using the configured native store.

use std::{collections::HashMap, path::Path, sync::Arc, time::Duration};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_cli::mcp::{
    self, DataServeOptions, DataStoreOpenError, DirectoryArtifactStore, ObjectStoreArtifactStore,
    SqliteArtifactStore,
    data_snapshot::{
        NativeAgentDataCapability, NativeAgentDataCursor, NativeAgentDataLineCapability,
        NativeAgentDataSnapshot,
    },
};
use healthmd_client::direct::{PrivateAgentDataProcess, PrivateAgentDataRunner};
use healthmd_operations::{
    AgentDataQueryRequest, ArtifactStore, BackendCapabilities, BackendError, CallContext,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    sync::mpsc,
    task::JoinHandle,
    time::{Instant, timeout, timeout_at},
};

include!(env!("HEALTHMD_INSTALLED_AGENT_DATA_SHADOW_CONFIG"));

const FRAME_BUDGET: usize = 32;
const OBSERVATION_BUDGET: usize = 8;
const MAXIMUM_REPLY_BYTES: usize = 1_048_576;
const QUERY_TIMEOUT: Duration = Duration::from_secs(3);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);
const DRAIN_TIMEOUT: Duration = Duration::from_secs(25);

enum NativeStore {
    Directory(DirectoryArtifactStore),
    Database(SqliteArtifactStore),
    Object(ObjectStoreArtifactStore),
}

impl NativeStore {
    fn kind(&self) -> &'static str {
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

    async fn snapshot(&self) -> Result<NativeAgentDataSnapshot, BackendError> {
        match self {
            Self::Directory(store) => store.native_snapshot().await,
            Self::Database(store) => store.native_snapshot().await,
            Self::Object(store) => store.native_snapshot().await,
        }
    }

    fn native(&self) -> &dyn ArtifactStore {
        match self {
            Self::Directory(store) => store,
            Self::Database(store) => store,
            Self::Object(store) => store,
        }
    }
    fn into_native(self) -> Arc<dyn ArtifactStore> {
        match self {
            Self::Directory(store) => Arc::new(store),
            Self::Database(store) => Arc::new(store),
            Self::Object(store) => Arc::new(store),
        }
    }
}

type Comparison = (AgentDataQueryRequest, Value);

struct ObservedStore {
    native: NativeStore,
    revision: String,
    observations: mpsc::Sender<Comparison>,
}

#[async_trait::async_trait]
impl ArtifactStore for ObservedStore {
    fn capabilities(&self) -> BackendCapabilities {
        self.native.native().capabilities()
    }

    async fn readiness(&self, context: &CallContext) -> Result<Value, BackendError> {
        self.native.native().readiness(context).await
    }

    async fn doctor(&self, context: &CallContext) -> Result<Value, BackendError> {
        self.native.native().doctor(context).await
    }

    async fn query_page(
        &self,
        context: &CallContext,
        request: AgentDataQueryRequest,
    ) -> Result<Value, BackendError> {
        let result = self
            .native
            .native()
            .query_page(context, request.clone())
            .await;
        if let Ok(page) = &result
            && !context.cancellation.is_cancelled()
            && page
                .pointer("/receipt/index_revision")
                .and_then(Value::as_str)
                == Some(self.revision.as_str())
        {
            let _ = self.observations.try_send((request, page.clone()));
        }
        result
    }
}

pub(super) async fn serve(options: DataServeOptions) -> Result<(), DataStoreOpenError> {
    let (store, worker) = configure(options).await?;
    mcp::serve_configured_data_store(store).await;
    drain(worker).await;
    Ok(())
}

#[cfg(feature = "streamable-http")]
pub(super) async fn serve_http(
    options: DataServeOptions,
    http_options: mcp::HttpServerOptions,
) -> Result<(), mcp::DataHttpServeError> {
    http_options
        .validate_unauthenticated()
        .map_err(mcp::DataHttpServeError::Http)?;
    let (store, worker) = configure(options)
        .await
        .map_err(mcp::DataHttpServeError::Store)?;
    let result = mcp::serve_configured_data_http(store, http_options).await;
    drain(worker).await;
    result
}

async fn configure(
    options: DataServeOptions,
) -> Result<(Arc<dyn ArtifactStore>, Option<JoinHandle<()>>), DataStoreOpenError> {
    let database_options = matches!(&options, DataServeOptions::Database { .. })
        .then(|| options.clone());
    let store = match options {
        options @ DataServeOptions::Directory { .. } => {
            NativeStore::Directory(DirectoryArtifactStore::open(options)?)
        }
        options @ DataServeOptions::ObjectStore { .. } => {
            NativeStore::Object(ObjectStoreArtifactStore::open(options)?)
        }
        options @ DataServeOptions::Database { .. } => {
            NativeStore::Database(SqliteArtifactStore::open(options)?)
        }
    };

    let Some((snapshot, revision)) = admitted(&store, database_options).await else {
        return Ok((store.into_native(), None));
    };
    let Ok(runner) =
        PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    else {
        eprintln!("healthmd Agent Data shadow: unavailable");
        return Ok((store.into_native(), None));
    };

    let (send, receive) = mpsc::channel(OBSERVATION_BUDGET);
    let kind = store.kind();
    let cursor = store.cursor();
    let worker = tokio::spawn(compare_queries(runner, kind, snapshot, cursor, receive));
    let observed = ObservedStore {
        native: store,
        revision,
        observations: send,
    };
    Ok((Arc::new(observed), Some(worker)))
}

async fn drain(worker: Option<JoinHandle<()>>) {
    if let Some(mut worker) = worker
        && timeout(DRAIN_TIMEOUT, &mut worker).await.is_err()
    {
        worker.abort();
        let _ = worker.await;
        eprintln!("healthmd Agent Data shadow: drain_timeout");
    }
}

async fn admitted(
    store: &NativeStore,
    database_options: Option<DataServeOptions>,
) -> Option<(NativeAgentDataSnapshot, String)> {
    let snapshot = store.snapshot().await.ok()?;
    let (revision, grant) = snapshot.qualification_identity().ok()?;
    if !ADMISSIONS.contains(&(store.kind(), revision, grant.as_str())) {
        return None;
    }
    if let Some(options) = database_options {
        // Shadow byte verification must have its own SQLite connection and mutex.
        let isolated = tokio::task::spawn_blocking(move || SqliteArtifactStore::open(options))
            .await
            .ok()?
            .ok()?;
        let comparison = isolated.native_snapshot().await.ok()?;
        if comparison.qualification_identity().ok()? != (revision, grant) {
            return None;
        }
        return Some((comparison, revision.to_owned()));
    }
    let revision = revision.to_owned();
    Some((snapshot, revision))
}

async fn compare_queries(
    runner: PrivateAgentDataRunner,
    kind: &str,
    snapshot: NativeAgentDataSnapshot,
    cursor: NativeAgentDataCursor,
    mut observations: mpsc::Receiver<Comparison>,
) {
    let Some(initial) = observations.recv().await else {
        return;
    };
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    let Ok(mut child) = runner.start(deadline).await else {
        eprintln!("healthmd Agent Data shadow: {kind} startup unavailable");
        return;
    };
    let mut bridge = Bridge {
        snapshot: &snapshot,
        cursor: &cursor,
        artifacts: HashMap::new(),
        lines: HashMap::new(),
        next_token: 0,
        next_line_token: 0,
        remaining: FRAME_BUDGET,
    };
    let initialized = timeout_at(deadline, async {
        child
            .send(json!({"version":2,"backing":kind,"productVersion":env!("CARGO_PKG_VERSION")}))
            .await
            .map_err(|_| ())?;
        bridge.exchange(&mut child).await
    })
    .await;
    if !matches!(&initialized, Ok(Ok(ready)) if *ready == json!({"ready":1})) {
        let outcome = if initialized.is_err() {
            "timeout"
        } else {
            "unavailable"
        };
        retire_preview(child, kind, "initialization", outcome).await;
        return;
    }

    let mut pending = Some(initial);
    for id in 1..=OBSERVATION_BUDGET {
        let Some((query, native)) = pending.take() else {
            break;
        };
        let operation = query.operation_name();
        bridge.remaining = FRAME_BUDGET;
        match timeout(
            QUERY_TIMEOUT,
            compare(&mut child, &mut bridge, id, &query, native),
        )
        .await
        {
            Ok(Ok(matched)) => {
                let outcome = if matched { "match" } else { "mismatch" };
                eprintln!("healthmd Agent Data shadow: {kind} {operation} {outcome}");
            }
            result => {
                let outcome = if result.is_err() {
                    "timeout"
                } else {
                    "unavailable"
                };
                retire_preview(child, kind, operation, outcome).await;
                return;
            }
        }
        if id < OBSERVATION_BUDGET {
            pending = observations.recv().await;
        }
    }
    if child.close(Instant::now() + QUERY_TIMEOUT).await.is_err() {
        eprintln!("healthmd Agent Data shadow: {kind} shutdown unavailable");
    }
}

async fn retire_preview(child: PrivateAgentDataProcess, kind: &str, stage: &str, outcome: &str) {
    let custody = if child.terminate().await.is_ok() {
        "reaped"
    } else {
        "reap_failed"
    };
    eprintln!("healthmd Agent Data shadow: {kind} {stage} {outcome} {custody}");
}

async fn compare(
    child: &mut PrivateAgentDataProcess,
    bridge: &mut Bridge<'_>,
    id: usize,
    query: &AgentDataQueryRequest,
    native: Value,
) -> Result<bool, ()> {
    let Value::Object(mut arguments) = serde_json::to_value(&query.operation).map_err(|_| ())?
    else {
        return Err(());
    };
    arguments.remove("type");
    arguments.insert(
        "page".into(),
        serde_json::to_value(&query.page).map_err(|_| ())?,
    );
    let request = serde_json::to_vec(
        &json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{
            "name":format!("healthmd_data_{}", query.operation_name()), "arguments":arguments,
        }}),
    )
    .map_err(|_| ())?;
    child
        .send(json!({"request":STANDARD.encode(request)}))
        .await
        .map_err(|_| ())?;

    let reply = bridge.exchange(child).await?;
    let wire = decode(
        reply.get("reply").and_then(Value::as_str).ok_or(())?,
        MAXIMUM_REPLY_BYTES,
    )?;
    let candidate: Value = serde_json::from_slice(&wire).map_err(|_| ())?;
    let serialized = serde_json::to_string(&native).map_err(|_| ())?;
    Ok(candidate.get("id") == Some(&json!(id))
        && candidate.pointer("/result/isError") == Some(&Value::Bool(false))
        && candidate
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            == Some(serialized.as_str()))
}

struct Bridge<'a> {
    snapshot: &'a NativeAgentDataSnapshot,
    cursor: &'a NativeAgentDataCursor,
    artifacts: HashMap<String, NativeAgentDataCapability>,
    lines: HashMap<String, NativeAgentDataLineCapability>,
    next_token: usize,
    next_line_token: usize,
    remaining: usize,
}

#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum NativeCall {
    Grant,
    Catalog,
    Artifacts,
    Records,
    Read {
        token: String,
    },
    ReadChunk {
        token: String,
        offset: String,
        maximum_bytes: usize,
    },
    ReadNdjsonRecord {
        artifact_token: String,
        line_token: String,
    },
    Sign {
        bytes: String,
    },
    Verify {
        bytes: String,
        signature: String,
    },
}

impl Bridge<'_> {
    async fn exchange(&mut self, child: &mut PrivateAgentDataProcess) -> Result<Value, ()> {
        loop {
            self.remaining = self.remaining.checked_sub(1).ok_or(())?;
            let frame = child.receive().await.map_err(|_| ())?;
            if frame.get("method").is_none() {
                return Ok(frame);
            }
            let call = serde_json::from_value(frame).map_err(|_| ())?;
            let value = self.call(call).await?;
            child.send(json!({"value":value})).await.map_err(|_| ())?;
        }
    }

    async fn call(&mut self, call: NativeCall) -> Result<Value, ()> {
        Ok(match call {
            NativeCall::Grant => self.snapshot.grant().map_err(|_| ())?,
            NativeCall::Catalog => self.snapshot.catalog(),
            NativeCall::Artifacts | NativeCall::Records => {
                self.artifacts.clear();
                self.lines.clear();
                let mut bind_artifact = |capability| {
                    let token = next_token(&mut self.next_token, "artifact");
                    self.artifacts.insert(token.clone(), capability);
                    json!(token)
                };
                if matches!(call, NativeCall::Artifacts) {
                    self.snapshot.artifacts(&mut bind_artifact)
                } else {
                    self.snapshot
                        .records_with_ndjson_lines(&mut bind_artifact, |capability| {
                            let token = next_token(&mut self.next_line_token, "line");
                            self.lines.insert(token.clone(), capability);
                            json!(token)
                        })
                }
            }
            NativeCall::Read { token } => {
                let result = self
                    .snapshot
                    .read_verified_artifact(self.artifacts.get(&token).ok_or(())?)
                    .await;
                payload(result)
            }
            NativeCall::ReadChunk {
                token,
                offset,
                maximum_bytes,
            } => {
                let offset = offset.parse().map_err(|_| ())?;
                match self
                    .snapshot
                    .read_verified_artifact_chunk(
                        self.artifacts.get(&token).ok_or(())?,
                        offset,
                        maximum_bytes,
                    )
                    .await
                {
                    Ok((bytes, count)) => {
                        json!({"status":"success","bytes":STANDARD.encode(bytes),"totalByteCount":count.to_string()})
                    }
                    Err(error) => failure(&error),
                }
            }
            NativeCall::ReadNdjsonRecord {
                artifact_token,
                line_token,
            } => {
                let result = self
                    .snapshot
                    .read_verified_ndjson_record(
                        self.artifacts.get(&artifact_token).ok_or(())?,
                        self.lines.get(&line_token).ok_or(())?,
                    )
                    .await;
                payload(result)
            }
            NativeCall::Sign { bytes } => {
                json!(STANDARD.encode(self.cursor.sign(&decode(&bytes, 8192)?).map_err(|_| ())?))
            }
            NativeCall::Verify { bytes, signature } => json!(
                self.cursor
                    .verify(&decode(&bytes, 8192)?, &decode(&signature, 32)?)
                    .map_err(|_| ())?
            ),
        })
    }
}

fn next_token(index: &mut usize, kind: &str) -> String {
    *index += 1;
    format!("{kind}-{index}")
}

fn decode(value: &str, maximum: usize) -> Result<Vec<u8>, ()> {
    if value.len() > 4 * maximum.div_ceil(3) {
        return Err(());
    }
    let bytes = STANDARD.decode(value).map_err(|_| ())?;
    if bytes.len() > maximum {
        return Err(());
    }
    Ok(bytes)
}

fn payload(result: Result<Vec<u8>, BackendError>) -> Value {
    match result {
        Ok(bytes) => json!({"status":"success","bytes":STANDARD.encode(bytes)}),
        Err(error) => failure(&error),
    }
}

fn failure(error: &BackendError) -> Value {
    let reason = match error.code.as_str() {
        "healthmd_agent_source_changed" => "source_changed",
        "healthmd_agent_cursor_invalid" => "cursor_invalid",
        "healthmd_agent_store_corrupt" => "store_corrupt",
        _ => "index_invalid",
    };
    json!({"status":"failure","reason":reason})
}
