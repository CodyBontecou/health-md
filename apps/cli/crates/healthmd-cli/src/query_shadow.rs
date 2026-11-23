//! Explicit native-owned comparison of an already completed query against a sealed preview.

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_client::ClientError;
use healthmd_client::direct::{PrivateAgentDataProcess, PrivateAgentDataRunner};
use healthmd_operations::{
    BackendCapabilities, BackendError, CallContext, HealthDataBackend, QueryDetailLevel,
    QueryInvocation, QueryPageRequest, query_invocation,
};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use tokio::time::{Instant, timeout_at};
use tokio_util::sync::CancellationToken;

use crate::mcp::{QueryError, ServeOptions, execute_query_invocation, open_direct_query_backend};

const CAPTURE_BYTES: usize = healthmd_protocol::MAXIMUM_PACKET_BYTES;
const CAPTURE_PAGES: usize = 64;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);
const REPLAY_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QueryComparison {
    Skipped,
    Match,
    Mismatch,
    Unavailable,
}

#[derive(Default)]
struct Capture {
    pages: Vec<Value>,
    bytes: usize,
    closed: bool,
}

impl Capture {
    fn record(&mut self, request: &[u8], response: &Value, detail: QueryDetailLevel) {
        if self.closed {
            return;
        }
        let Ok(response) = serde_json::to_vec(response) else {
            self.close();
            return;
        };
        let next = self
            .bytes
            .saturating_add(request.len())
            .saturating_add(response.len());
        if next > CAPTURE_BYTES || self.pages.len() == CAPTURE_PAGES {
            self.close();
            return;
        }
        self.bytes = next;
        self.pages.push(json!({
            "query": STANDARD.encode(request),
            "response": STANDARD.encode(response),
            "detail": match detail {
                QueryDetailLevel::Summary => "summary",
                QueryDetailLevel::Lossless => "lossless",
            }
        }));
    }

    fn close(&mut self) {
        self.closed = true;
        self.pages.clear();
    }
}

struct ObservedBackend {
    native: Arc<dyn HealthDataBackend>,
    capture: Mutex<Capture>,
}

#[async_trait::async_trait]
impl HealthDataBackend for ObservedBackend {
    fn capabilities(&self) -> BackendCapabilities {
        self.native.capabilities()
    }

    async fn readiness(&self, context: &CallContext) -> Result<Value, BackendError> {
        self.native.readiness(context).await
    }

    async fn doctor(&self, context: &CallContext) -> Result<Value, BackendError> {
        self.native.doctor(context).await
    }

    async fn query_page(
        &self,
        context: &CallContext,
        request: QueryPageRequest,
    ) -> Result<Value, BackendError> {
        let bytes = serde_json::to_vec(&request.query);
        let detail = request.detail_level;
        let result = self.native.query_page(context, request).await;
        if let Ok(mut capture) = self.capture.lock() {
            if let (Ok(request), Ok(response)) = (&bytes, &result) {
                capture.record(request, response, detail);
            } else {
                capture.close();
            }
        }
        result
    }
}

/// Compare one explicitly admitted native query. The incumbent result remains authoritative.
/// The owner supplies the exact argv and a sealed runner. The preview cannot request native I/O.
pub async fn execute_with_query_comparison(
    native: Arc<dyn HealthDataBackend>,
    runner: &PrivateAgentDataRunner,
    argv: &[String],
    operation: &str,
    arguments: &Value,
    cancellation: CancellationToken,
) -> (Result<Value, QueryError>, QueryComparison) {
    let Ok(invocation) = query_invocation(operation, arguments) else {
        return (Err(QueryError::InvalidArguments), QueryComparison::Skipped);
    };
    compare_invocation(native, runner, argv, invocation, cancellation).await
}

/// Use the same Direct owner and normalized request as the native CLI query entry point.
/// The caller admits the exact argv and supplies the sealed preview explicitly.
pub async fn execute_direct_query_with_comparison(
    options: &ServeOptions,
    runner: &PrivateAgentDataRunner,
    argv: &[String],
    operation: &str,
    arguments: &Value,
    cancellation: CancellationToken,
) -> (Result<Value, QueryError>, QueryComparison) {
    let Ok(invocation) = query_invocation(operation, arguments) else {
        return (Err(QueryError::InvalidArguments), QueryComparison::Skipped);
    };
    let native = match open_direct_query_backend(options) {
        Ok(native) => native,
        Err(error) => return (Err(error), QueryComparison::Skipped),
    };
    compare_invocation(native, runner, argv, invocation, cancellation).await
}

async fn compare_invocation(
    native: Arc<dyn HealthDataBackend>,
    runner: &PrivateAgentDataRunner,
    argv: &[String],
    invocation: QueryInvocation,
    cancellation: CancellationToken,
) -> (Result<Value, QueryError>, QueryComparison) {
    let observed = Arc::new(ObservedBackend {
        native,
        capture: Mutex::default(),
    });
    let outcome =
        execute_query_invocation(observed.clone(), invocation, cancellation.clone()).await;
    let Ok(ref expected) = outcome else {
        return (outcome, QueryComparison::Skipped);
    };
    let pages = observed.capture.lock().ok().and_then(|mut capture| {
        (!capture.closed && !capture.pages.is_empty()).then(|| std::mem::take(&mut capture.pages))
    });
    let Some(pages) = pages else {
        return (outcome, QueryComparison::Skipped);
    };
    if cancellation.is_cancelled() {
        return (outcome, QueryComparison::Skipped);
    }
    let comparison = compare(runner, argv, pages, expected, &cancellation).await;
    (outcome, comparison)
}

async fn compare(
    runner: &PrivateAgentDataRunner,
    argv: &[String],
    pages: Vec<Value>,
    expected: &Value,
    cancellation: &CancellationToken,
) -> QueryComparison {
    let Ok(mut expected) = serde_json::to_vec_pretty(expected) else {
        return QueryComparison::Unavailable;
    };
    expected.push(b'\n');
    let receipt = json!({
        "exit": 0, "stdoutBytes": expected.len(), "stdoutSha256": format!("{:x}", Sha256::digest(&expected)),
        "stderrBytes": 0, "consumed": pages.len(),
    });
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    let mut child = match runner.start_cancellable(deadline, cancellation).await {
        Ok(child) => child,
        Err(ClientError::WaitCancelled) => return QueryComparison::Skipped,
        Err(_) => return QueryComparison::Unavailable,
    };
    let deadline = Instant::now() + REPLAY_TIMEOUT;
    let observed = tokio::select! {
        biased;
        () = cancellation.cancelled() => None,
        result = timeout_at(deadline, replay(&mut child, argv, pages)) => result.ok().and_then(Result::ok),
    };
    let Some(observed) = observed else {
        if child.terminate().await.is_err() {
            return QueryComparison::Unavailable;
        }
        return if cancellation.is_cancelled() {
            QueryComparison::Skipped
        } else {
            QueryComparison::Unavailable
        };
    };
    match child.close_cancellable(deadline, cancellation).await {
        Ok(()) => {}
        Err(ClientError::WaitCancelled) => return QueryComparison::Skipped,
        Err(_) => return QueryComparison::Unavailable,
    }
    if cancellation.is_cancelled() {
        QueryComparison::Skipped
    } else if observed == receipt {
        QueryComparison::Match
    } else {
        QueryComparison::Mismatch
    }
}

async fn replay(
    child: &mut PrivateAgentDataProcess,
    argv: &[String],
    pages: Vec<Value>,
) -> Result<Value, healthmd_client::ClientError> {
    child
        .send(json!({ "version":1, "role":"direct_query_replay", "argv":argv, "pages":pages }))
        .await?;
    child.receive().await
}
