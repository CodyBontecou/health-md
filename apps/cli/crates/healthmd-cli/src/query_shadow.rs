//! Explicit native-owned comparison of an already completed query against a sealed preview.

use std::{
    sync::{Arc, Mutex},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_client::ClientError;
use crate::mcp_export_shadow::{ExportResultInstallation, replay};
use healthmd_operations::{
    BackendCapabilities, BackendError, CallContext, HealthDataBackend, QueryDetailLevel,
    QueryInvocation, QueryPageRequest, query_invocation,
};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use tokio_util::sync::CancellationToken;

use crate::mcp::{QueryError, ServeOptions, execute_query_invocation, open_direct_query_backend};

const CAPTURE_BYTES: usize = healthmd_protocol::MAXIMUM_PACKET_BYTES;
const CAPTURE_PAGES: usize = 64;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QueryComparison {
    Skipped,
    Match,
    Mismatch,
    Unavailable,
}

/// Presentation selected by the native CLI. The renderer remains the incumbent formatter.
pub struct HumanQueryPresentation<'a> {
    pub terminal: bool,
    pub color: bool,
    pub columns: Option<&'a str>,
    pub render: &'a (dyn Fn(&Value) -> String + Sync),
}

/// Terminal settings used for both native delivery and the sealed replay.
#[derive(Clone, Copy)]
pub struct QueryTerminalPresentation<'a> {
    pub terminal: bool,
    pub color: bool,
    pub columns: Option<&'a str>,
}

/// The native output and status already delivered by the CLI.
pub struct PublishedQueryOutput<'a> {
    pub bytes: &'a [u8],
    pub exit: u8,
    pub presentation: Option<QueryTerminalPresentation<'a>>,
}

/// A bounded transcript of pages already handled by native Direct validation.
pub struct CapturedQuery(Vec<Value>);

impl CapturedQuery {
    #[must_use]
    pub fn matches_pin(&self, sha256: &str) -> bool {
        serde_json::to_vec(&self.0)
            .is_ok_and(|bytes| healthmd_protocol::transfer::sha256_hex(&bytes) == sha256)
    }

    /// Compare bytes already delivered by the native CLI.
    pub async fn compare_output(
        self,
        runner: &ExportResultInstallation,
        argv: &[String],
        published: PublishedQueryOutput<'_>,
        cancellation: &CancellationToken,
    ) -> QueryComparison {
        compare(runner, argv, self.0, published, cancellation).await
    }
}

#[derive(Default)]
struct Capture {
    pages: Vec<Value>,
    bytes: usize,
    closed: bool,
    human: bool,
}

impl Capture {
    fn record(&mut self, request: &[u8], response: &Value, detail: QueryDetailLevel) {
        if self.closed {
            return;
        }
        let disclosure = self
            .human
            .then(|| healthmd_client::history::disclosure_message(response));
        let Ok(response) = serde_json::to_vec(response) else {
            self.close();
            return;
        };
        let next = self
            .bytes
            .saturating_add(request.len())
            .saturating_add(response.len())
            .saturating_add(disclosure.as_ref().map_or(0, String::len));
        if next > CAPTURE_BYTES || self.pages.len() == CAPTURE_PAGES {
            self.close();
            return;
        }
        self.bytes = next;
        let mut page = json!({
            "query": STANDARD.encode(request),
            "response": STANDARD.encode(response),
            "detail": match detail {
                QueryDetailLevel::Summary => "summary",
                QueryDetailLevel::Lossless => "lossless",
            }
        });
        if let Some(disclosure) = disclosure {
            page["historyDisclosure"] = Value::String(disclosure);
        }
        self.pages.push(page);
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
    runner: &ExportResultInstallation,
    argv: &[String],
    operation: &str,
    arguments: &Value,
    cancellation: CancellationToken,
) -> (Result<Value, QueryError>, QueryComparison) {
    let Ok(invocation) = query_invocation(operation, arguments) else {
        return (Err(QueryError::InvalidArguments), QueryComparison::Skipped);
    };
    compare_invocation(native, runner, argv, invocation, cancellation, None).await
}

/// Use the same Direct owner and normalized request as the native CLI query entry point.
/// The caller admits the exact argv and supplies the sealed preview explicitly.
pub async fn execute_direct_query_with_comparison(
    options: &ServeOptions,
    runner: &ExportResultInstallation,
    argv: &[String],
    operation: &str,
    arguments: &Value,
    cancellation: CancellationToken,
) -> (Result<Value, QueryError>, QueryComparison) {
    execute_direct_query_with_presentation(
        options,
        runner,
        argv,
        operation,
        arguments,
        cancellation,
        None,
    )
    .await
}

/// Compare native JSON by default, or use the caller's native human presentation.
pub async fn execute_direct_query_with_presentation(
    options: &ServeOptions,
    runner: &ExportResultInstallation,
    argv: &[String],
    operation: &str,
    arguments: &Value,
    cancellation: CancellationToken,
    presentation: Option<HumanQueryPresentation<'_>>,
) -> (Result<Value, QueryError>, QueryComparison) {
    let Ok(invocation) = query_invocation(operation, arguments) else {
        return (Err(QueryError::InvalidArguments), QueryComparison::Skipped);
    };
    let native = match open_direct_query_backend(options, std::convert::identity) {
        Ok(native) => native,
        Err(error) => return (Err(error), QueryComparison::Skipped),
    };
    compare_invocation(
        native,
        runner,
        argv,
        invocation,
        cancellation,
        presentation.as_ref(),
    )
    .await
}

async fn compare_invocation(
    native: Arc<dyn HealthDataBackend>,
    runner: &ExportResultInstallation,
    argv: &[String],
    invocation: QueryInvocation,
    cancellation: CancellationToken,
    presentation: Option<&HumanQueryPresentation<'_>>,
) -> (Result<Value, QueryError>, QueryComparison) {
    let (outcome, capture) =
        capture_invocation(native, invocation, cancellation.clone(), presentation.is_some()).await;
    let (Ok(expected), Some(capture)) = (&outcome, capture) else {
        return (outcome, QueryComparison::Skipped);
    };
    let (expected, terminal) = if let Some(presentation) = presentation {
        let terminal = QueryTerminalPresentation {
            terminal: presentation.terminal,
            color: presentation.color,
            columns: presentation.columns,
        };
        ((presentation.render)(expected).into_bytes(), Some(terminal))
    } else {
        let Ok(mut rendered) = serde_json::to_vec_pretty(expected) else {
            return (outcome, QueryComparison::Unavailable);
        };
        rendered.push(b'\n');
        (rendered, None)
    };
    let published = PublishedQueryOutput { bytes: &expected, exit: 0, presentation: terminal };
    let comparison = capture.compare_output(runner, argv, published, &cancellation).await;
    (outcome, comparison)
}

/// Execute a prevalidated plan through the configured native client, recording bounded pages.
pub async fn capture_direct_query(
    options: &ServeOptions,
    invocation: QueryInvocation,
    cancellation: CancellationToken,
    human: bool,
    configure: impl FnOnce(healthmd_client::direct::DirectClient) -> healthmd_client::direct::DirectClient,
) -> (Result<Value, QueryError>, Option<CapturedQuery>) {
    let native = match open_direct_query_backend(options, configure) {
        Ok(native) => native,
        Err(error) => return (Err(error), None),
    };
    capture_invocation(native, invocation, cancellation, human).await
}

/// Record pages using an admitted synthetic Direct client with loopback-only reads.
#[cfg(all(windows, target_arch = "x86_64", feature = "private-mcp-encrypted-fixture"))]
pub async fn capture_synthetic_direct_query(
    options: &ServeOptions,
    invocation: QueryInvocation,
    cancellation: CancellationToken,
    human: bool,
    client: healthmd_client::direct::DirectClient<crate::synthetic_query_trust::SyntheticTrust>,
) -> (Result<Value, QueryError>, Option<CapturedQuery>) {
    let native = match crate::mcp::open_synthetic_direct_query_backend(options, client) {
        Ok(native) => native,
        Err(error) => return (Err(error), None),
    };
    capture_invocation(native, invocation, cancellation, human).await
}

async fn capture_invocation(
    native: Arc<dyn HealthDataBackend>,
    invocation: QueryInvocation,
    cancellation: CancellationToken,
    human: bool,
) -> (Result<Value, QueryError>, Option<CapturedQuery>) {
    let observed = Arc::new(ObservedBackend {
        native,
        capture: Mutex::new(Capture { human, ..Capture::default() }),
    });
    let outcome = execute_query_invocation(observed.clone(), invocation, cancellation.clone()).await;
    // A traversal-level failure can have a complete validated transcript. Backend failures
    // already close the capture in query_page, and incomplete captures remain ineligible.
    if cancellation.is_cancelled() {
        return (outcome, None);
    }
    let capture = observed.capture.lock().ok().and_then(|mut capture| {
        (!capture.closed && !capture.pages.is_empty())
            .then(|| CapturedQuery(std::mem::take(&mut capture.pages)))
    });
    (outcome, capture)
}

async fn compare(
    runner: &ExportResultInstallation,
    argv: &[String],
    pages: Vec<Value>,
    published: PublishedQueryOutput<'_>,
    cancellation: &CancellationToken,
) -> QueryComparison {
    let receipt = json!({
        "exit": published.exit, "stdoutBytes": published.bytes.len(),
        "stdoutSha256": format!("{:x}", Sha256::digest(published.bytes)),
        "stderrBytes": 0, "consumed": pages.len(),
    });
    let mut frame =
        json!({ "version":1, "role":"direct_query_replay", "argv":argv, "pages":pages });
    if let Some(presentation) = published.presentation {
        frame["version"] = json!(2);
        frame["presentation"] = json!({
            "terminal": presentation.terminal,
            "color": presentation.color,
            "columns": presentation.columns,
        });
    }
    match replay(runner, frame, cancellation).await {
        _ if cancellation.is_cancelled() => QueryComparison::Skipped,
        Ok(observed) if observed == receipt => QueryComparison::Match,
        Ok(_) => QueryComparison::Mismatch,
        Err(ClientError::WaitCancelled) => QueryComparison::Skipped,
        Err(_) => QueryComparison::Unavailable,
    }
}
