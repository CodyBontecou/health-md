mod data_backend;
mod data_object;
#[doc(hidden)]
pub mod data_snapshot;
mod data_sqlite;
mod direct_backend;
#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-direct-query-planner"))]
mod frozen_query_planner;
#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-direct-query-planner"))]
#[doc(hidden)]
pub use frozen_query_planner::{FrozenQueryPlan, FrozenQueryPlanner};
mod ingest;
mod ingest_http;
#[cfg(all(
    feature = "private-oauth-discovery-shadow",
    any(unix, all(windows, target_arch = "x86_64"))
))]
mod private_oauth_preview;

pub use data_backend::{DataServeOptions, DataStoreOpenError, DirectoryArtifactStore};
pub use data_object::ObjectStoreArtifactStore;
#[doc(hidden)]
pub use data_sqlite::ImportIndexObserver;
pub use data_sqlite::SqliteArtifactStore;
pub use ingest::{IngestIndexFamily, IngestObservation, IngestPromotionObserver};
pub use ingest_http::{
    HeadObserver, IngestHeadObservation, IngestHeadRefusal, IngestServeError, IngestServeOptions,
    IngestTransportObservation, IngestTransportOutcome, TransportObserver,
    serve_ingest_gateway, serve_ingest_gateway_observed,
    serve_ingest_gateway_with_head_observer, serve_ingest_gateway_with_transport_observer,
    serve_ingest_gateway_with_comparisons, validate_ingest_gateway_policy,
};
#[cfg(all(
    feature = "private-oauth-discovery-shadow",
    any(unix, all(windows, target_arch = "x86_64"))
))]
#[doc(hidden)]
pub use private_oauth_preview::{PrivateOAuthPreview, PrivateOAuthPreviewConfig};

#[cfg(feature = "streamable-http")]
pub use healthmd_mcp::transport::streamable_http::{HttpServerError, HttpServerOptions};

use std::{collections::HashMap, fmt, io::BufRead, sync::Arc};

use clap::Args;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncWriteExt as _, BufWriter},
    sync::mpsc,
    task::JoinSet,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAXIMUM_INPUT_BYTES: usize = 2 * 1_024 * 1_024;
const MAXIMUM_IN_FLIGHT_REQUESTS: usize = 64;

#[derive(Clone, Debug, Args)]
pub struct ServeOptions {
    /// A paired iPhone device UUID. Required only when multiple devices are paired.
    #[arg(long)]
    pub device_id: Option<Uuid>,
    /// Direct iPhone listener port.
    #[arg(long, default_value_t = 17_647)]
    pub port: u16,
    /// Default timeout for readiness and query operations.
    #[arg(long, default_value_t = 1_200)]
    pub timeout_seconds: u64,
    /// Programmatic wake-window override. MCP users configure this with `HEALTHMD_WAKE_TIMEOUT`.
    #[arg(skip)]
    pub wake_timeout_seconds: Option<u64>,
}

#[cfg(feature = "oauth-resource-server")]
#[derive(Clone, Debug)]
pub struct HttpOAuthOptions {
    pub resource: url::Url,
    pub issuer: url::Url,
    pub jwks_uri: url::Url,
    pub owner_subject: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ServeError;

impl fmt::Display for ServeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("direct client initialization failed")
    }
}

impl std::error::Error for ServeError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum QueryError {
    DirectInitialization,
    InvalidArguments,
    Backend(healthmd_operations::BackendError),
}

impl fmt::Display for QueryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DirectInitialization => {
                formatter.write_str("direct client initialization failed")
            }
            Self::InvalidArguments => formatter.write_str("invalid typed query arguments"),
            Self::Backend(error) => formatter.write_str(&error.message),
        }
    }
}

impl std::error::Error for QueryError {}

#[cfg(feature = "streamable-http")]
#[derive(Debug)]
pub enum HttpServeError {
    Direct(ServeError),
    Http(HttpServerError),
    #[cfg(feature = "oauth-resource-server")]
    OAuthConfiguration(healthmd_mcp::auth::OAuthConfigurationError),
    #[cfg(feature = "oauth-resource-server")]
    OAuthVerifier(healthmd_mcp::auth::AuthorizationError),
}

#[cfg(feature = "streamable-http")]
impl fmt::Display for HttpServeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Direct(error) => error.fmt(formatter),
            Self::Http(error) => error.fmt(formatter),
            #[cfg(feature = "oauth-resource-server")]
            Self::OAuthConfiguration(error) => error.fmt(formatter),
            #[cfg(feature = "oauth-resource-server")]
            Self::OAuthVerifier(error) => error.fmt(formatter),
        }
    }
}

#[cfg(feature = "streamable-http")]
impl std::error::Error for HttpServeError {}

/// Return the complete supported MCP tool catalog or one named tool without opening credentials or a
/// network listener.
///
/// # Errors
///
/// Returns a stable message when `tool_name` is not part of Health.md's fixed surface.
pub fn tool_catalog(tool_name: Option<&str>) -> Result<Value, String> {
    healthmd_mcp::tool_catalog(healthmd_mcp::SurfaceProfile::LocalDirect, tool_name)
}

/// Return the fixed read-only Agent Data tool catalog without opening a data store.
///
/// # Errors
///
/// Returns a stable message when `tool_name` is not part of the Agent Data surface.
pub fn data_tool_catalog(tool_name: Option<&str>) -> Result<Value, String> {
    healthmd_mcp::tool_catalog(healthmd_mcp::SurfaceProfile::DataReadOnly, tool_name)
}

/// Execute one canonical typed query without an MCP transport envelope.
///
/// CLI and MCP adapters both normalize through the shared operation registry and traverse pages
/// through [`healthmd_operations::HealthOperations`].
///
/// # Errors
///
/// Returns a stable error when direct state is unavailable, arguments are invalid, or iPhone query
/// execution fails.
pub async fn query(
    options: ServeOptions,
    operation: &str,
    arguments: Value,
    cancellation: CancellationToken,
) -> Result<Value, QueryError> {
    query_with_client_setup(options, operation, arguments, cancellation, std::convert::identity).await
}

/// Run the shared query with an explicitly configured native client.
#[doc(hidden)]
pub async fn query_with_client_setup(
    options: ServeOptions,
    operation: &str,
    arguments: Value,
    cancellation: CancellationToken,
    configure: impl FnOnce(healthmd_client::direct::DirectClient) -> healthmd_client::direct::DirectClient,
) -> Result<Value, QueryError> {
    let invocation = healthmd_operations::query_invocation(operation, &arguments)
        .map_err(|_| QueryError::InvalidArguments)?;
    query_invocation_with_client_setup(options, invocation, cancellation, configure).await
}

/// Execute an admitted query plan through the native Direct client.
#[doc(hidden)]
pub async fn query_invocation_with_client_setup(
    options: ServeOptions,
    invocation: healthmd_operations::QueryInvocation,
    cancellation: CancellationToken,
    configure: impl FnOnce(healthmd_client::direct::DirectClient) -> healthmd_client::direct::DirectClient,
) -> Result<Value, QueryError> {
    let backend = open_direct_query_backend(&options, configure)?;
    execute_query_invocation(backend, invocation, cancellation).await
}

pub(crate) fn open_direct_query_backend(
    options: &ServeOptions,
    configure: impl FnOnce(healthmd_client::direct::DirectClient) -> healthmd_client::direct::DirectClient,
) -> Result<Arc<dyn healthmd_operations::HealthDataBackend>, QueryError> {
    let backend = direct_backend::DirectIphoneBackend::open_with_client_setup(options, configure)
        .map_err(|_| QueryError::DirectInitialization)?;
    Ok(Arc::new(backend))
}

#[cfg(all(windows, target_arch = "x86_64", feature = "private-direct-query-shadow", feature = "private-mcp-encrypted-fixture"))]
pub(crate) fn open_synthetic_direct_query_backend(
    options: &ServeOptions,
    client: healthmd_client::direct::DirectClient<crate::synthetic_query_trust::SyntheticTrust>,
) -> Result<Arc<dyn healthmd_operations::HealthDataBackend>, QueryError> {
    let backend = direct_backend::DirectIphoneBackend::with_synthetic_client(
        options, client.with_loopback_reads(),
    ).map_err(|_| QueryError::DirectInitialization)?;
    Ok(Arc::new(backend))
}

/// Execute the CLI query adapter against an injected transport-neutral backend.
///
/// This is also the parity seam used to prove that CLI and MCP normalize and execute identical
/// operation inputs.
///
/// # Errors
///
/// Returns a stable error for invalid arguments or backend failure.
pub async fn execute_query_operation(
    backend: Arc<dyn healthmd_operations::HealthDataBackend>,
    operation: &str,
    arguments: &Value,
    cancellation: CancellationToken,
) -> Result<Value, QueryError> {
    let invocation = healthmd_operations::query_invocation(operation, arguments)
        .map_err(|_| QueryError::InvalidArguments)?;
    execute_query_invocation(backend, invocation, cancellation).await
}

pub(crate) async fn execute_query_invocation(
    backend: Arc<dyn healthmd_operations::HealthDataBackend>,
    invocation: healthmd_operations::QueryInvocation,
    cancellation: CancellationToken,
) -> Result<Value, QueryError> {
    let operations = healthmd_operations::HealthOperations::new(
        backend,
        healthmd_operations::SurfaceProfile::LocalDirect,
    );
    operations
        .query(
            &healthmd_operations::CallContext {
                caller: healthmd_operations::CallerIdentity::local(),
                cancellation,
                session_id: None,
                progress: None,
            },
            invocation,
        )
        .await
        .map_err(QueryError::Backend)
}

#[cfg(feature = "streamable-http")]
#[derive(Debug)]
pub enum DataHttpServeError {
    Store(DataStoreOpenError),
    Http(HttpServerError),
}

#[cfg(feature = "streamable-http")]
impl fmt::Display for DataHttpServeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Store(error) => error.fmt(formatter),
            Self::Http(error) => error.fmt(formatter),
        }
    }
}

#[cfg(feature = "streamable-http")]
impl std::error::Error for DataHttpServeError {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum StdioSurface {
    LocalDirect,
    ReadOnly,
    Data,
}

impl StdioSurface {
    const fn profile(self) -> healthmd_mcp::SurfaceProfile {
        match self {
            Self::LocalDirect => healthmd_mcp::SurfaceProfile::LocalDirect,
            Self::ReadOnly => healthmd_mcp::SurfaceProfile::LocalReadOnly,
            Self::Data => healthmd_mcp::SurfaceProfile::DataReadOnly,
        }
    }

    fn caller(self) -> healthmd_mcp::CallerIdentity {
        match self {
            Self::LocalDirect => healthmd_mcp::CallerIdentity::local(),
            Self::ReadOnly | Self::Data => healthmd_mcp::CallerIdentity::local_read_only(),
        }
    }
}

fn stdio_dispatcher(
    backend: Arc<dyn healthmd_operations::HealthDataBackend>,
    surface: StdioSurface,
) -> Arc<healthmd_mcp::JsonRpcSession> {
    let application = Arc::new(healthmd_mcp::HealthMdApplication::new(
        backend,
        surface.profile(),
    ));
    Arc::new(healthmd_mcp::JsonRpcSession::new(
        application.session(surface.caller()),
    ))
}

#[cfg(any(
    all(unix, feature = "private-mcp-encrypted-fixture"),
    all(windows, target_arch = "x86_64", feature = "private-direct-query-planner")
))]
fn stdio_query_fixture_dispatcher(
    backend: Arc<dyn healthmd_operations::HealthDataBackend>,
    surface: StdioSurface,
    planner: Option<FrozenQueryPlanner>,
) -> Arc<healthmd_mcp::JsonRpcSession> {
    let planner = planner.map(|planner| {
        Arc::new(planner) as Arc<dyn healthmd_mcp::application::DirectQueryPlanner>
    });
    let application = Arc::new(
        healthmd_mcp::HealthMdApplication::new(backend, surface.profile())
            .with_direct_query_planner(planner),
    );
    Arc::new(healthmd_mcp::JsonRpcSession::new(
        application.session(surface.caller()),
    ))
}

/// Serve the fixed Health.md MCP surface over newline-delimited JSON-RPC stdio.
///
/// The normal entry point is `healthmd mcp serve`, which deliberately uses the same installed,
/// signed executable identity that owns pairing trust. On Unix, `healthmd-mcp` replaces itself with
/// that sibling executable. On Windows, where there is no `exec(2)`, the compatibility binary runs
/// this same server in-process and supervises its own same-file credential helper.
///
/// # Errors
///
/// Returns [`ServeError`] when native direct-client state cannot be initialized.
pub async fn serve(options: ServeOptions) -> Result<(), ServeError> {
    serve_with_client_setup(options, false, std::convert::identity).await
}

/// Run the native LocalDirect server with an explicitly pinned, post-delivery comparison.
/// The comparison reports outcomes outside the MCP response stream and drops
/// observations or outcomes when their channels are full.
///
/// # Errors
///
/// Returns [`ServeError`] if the native Direct client cannot be initialized.
#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
#[doc(hidden)]
pub async fn serve_with_export_result_comparison(
    options: ServeOptions,
    installation: crate::mcp_export_shadow::ExportResultInstallation,
    report: mpsc::Sender<crate::mcp_export_shadow::ExportResultComparison>,
) -> Result<(), ServeError> {
    let backend = direct_backend::DirectIphoneBackend::open(&options)?;
    let dispatcher = stdio_dispatcher(Arc::new(backend), StdioSurface::LocalDirect);
    crate::mcp_export_shadow::observe_stdio(installation, StdioResultKind::Export, None, report, |observer| {
        serve_dispatcher(dispatcher, None, None, Some(observer), None)
    })
    .await;
    Ok(())
}

/// Compare typed query results after native LocalDirect stdio delivery through an installed presenter.
///
/// # Errors
///
/// Returns [`ServeError`] if the native Direct client cannot be initialized.
#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
#[doc(hidden)]
pub async fn serve_with_query_result_comparison(
    options: ServeOptions,
    installation: crate::mcp_export_shadow::ExportResultInstallation,
    report: mpsc::Sender<crate::mcp_export_shadow::ResultComparison>,
) -> Result<(), ServeError> {
    serve_stdio_with_query_result_comparison(
        options, StdioSurface::LocalDirect, installation, None, report, std::convert::identity,
    ).await
}

/// Serve the 13-tool read-only Health.md MCP surface over local newline-delimited JSON-RPC stdio.
///
/// Pairing and every generated-file export operation are absent and rejected even when called by
/// name. Pair the iPhone separately with `healthmd direct pair`. This profile starts no MCP HTTP
/// listener and requires no Health.md or third-party cloud service.
///
/// # Errors
///
/// Returns [`ServeError`] when native direct-client state cannot be initialized.
pub async fn serve_read_only(options: ServeOptions) -> Result<(), ServeError> {
    serve_with_client_setup(options, true, std::convert::identity).await
}

/// Compare typed query results after native LocalReadOnly stdio delivery through an installed presenter.
///
/// # Errors
///
/// Returns [`ServeError`] if the native Direct client cannot be initialized.
#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
#[doc(hidden)]
pub async fn serve_read_only_with_query_result_comparison(
    options: ServeOptions,
    installation: crate::mcp_export_shadow::ExportResultInstallation,
    report: mpsc::Sender<crate::mcp_export_shadow::ResultComparison>,
) -> Result<(), ServeError> {
    serve_stdio_with_query_result_comparison(
        options, StdioSurface::ReadOnly, installation, None, report, std::convert::identity,
    ).await
}

/// An exact synthetic request and native reply admitted to an installed comparison.
#[doc(hidden)]
pub struct FrozenQueryResult {
    pub apps: bool,
    pub request_sha256: &'static str,
    pub reply_sha256: &'static str,
}

/// Run native stdio with comparison limited to exact pinned synthetic exchanges.
#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
#[doc(hidden)]
pub async fn serve_with_frozen_query_result_comparisons(
    options: ServeOptions,
    read_only: bool,
    installation: crate::mcp_export_shadow::ExportResultInstallation,
    witnesses: &'static [FrozenQueryResult],
    report: mpsc::Sender<crate::mcp_export_shadow::ResultComparison>,
    configure: impl FnOnce(healthmd_client::direct::DirectClient) -> healthmd_client::direct::DirectClient,
) -> Result<(), ServeError> {
    let surface = if read_only { StdioSurface::ReadOnly } else { StdioSurface::LocalDirect };
    serve_stdio_with_query_result_comparison(
        options, surface, installation, Some(witnesses), report, configure,
    ).await
}

#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
async fn serve_stdio_with_query_result_comparison(
    options: ServeOptions,
    surface: StdioSurface,
    installation: crate::mcp_export_shadow::ExportResultInstallation,
    witnesses: Option<&'static [FrozenQueryResult]>,
    report: mpsc::Sender<crate::mcp_export_shadow::ResultComparison>,
    configure: impl FnOnce(healthmd_client::direct::DirectClient) -> healthmd_client::direct::DirectClient,
) -> Result<(), ServeError> {
    let backend = direct_backend::DirectIphoneBackend::open_with_client_setup(&options, configure)?;
    let dispatcher = stdio_dispatcher(Arc::new(backend), surface);
    serve_query_comparison(dispatcher, installation, witnesses, report).await;
    Ok(())
}

#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
async fn serve_query_comparison(
    dispatcher: Arc<healthmd_mcp::JsonRpcSession>,
    installation: crate::mcp_export_shadow::ExportResultInstallation,
    witnesses: Option<&'static [FrozenQueryResult]>,
    report: mpsc::Sender<crate::mcp_export_shadow::ResultComparison>,
) {
    crate::mcp_export_shadow::observe_stdio(installation, StdioResultKind::Query, witnesses, report, |observer| {
        serve_dispatcher(dispatcher, None, None, Some(observer), None)
    })
    .await;
}

/// Serve a build-only synthetic peer over the actual native encrypted query transport.
#[cfg(all(unix, feature = "private-mcp-encrypted-fixture"))]
#[doc(hidden)]
pub async fn serve_with_encrypted_query_fixture<C: healthmd_client::credentials::CredentialStore + 'static>(
    mut options: ServeOptions,
    read_only: bool,
    client: healthmd_client::direct::DirectClient<C>,
    installation: Option<healthmd_client::direct::PrivateAgentDataRunner>,
    planner: Option<FrozenQueryPlanner>,
    witnesses: &'static [FrozenQueryResult],
    report: mpsc::Sender<crate::mcp_export_shadow::ResultComparison>,
) -> Result<(), ServeError> {
    options.wake_timeout_seconds = Some(0);
    let backend = direct_backend::DirectIphoneBackend::with_synthetic_client(&options, client.with_loopback_reads())?;
    let surface = if read_only { StdioSurface::ReadOnly } else { StdioSurface::LocalDirect };
    let dispatcher = stdio_query_fixture_dispatcher(Arc::new(backend), surface, planner);
    if let Some(installation) = installation {
        serve_query_comparison(dispatcher, installation, Some(witnesses), report).await;
    } else {
        serve_dispatcher(dispatcher, None, None, None, None).await;
    }
    Ok(())
}

#[cfg(all(unix, feature = "private-mcp-encrypted-fixture"))]
mod transport_proof_stdio;
#[cfg(all(unix, feature = "private-mcp-encrypted-fixture"))]
#[doc(hidden)]
pub use transport_proof_stdio::{SourceRecordsPresentationPin, SourceRecordsProofs, SourceRecordsTranscript, serve_with_transport_presentation_fixture, serve_with_transport_proof_fixture, serve_with_transport_publication_fixture};

/// Run the Windows validation witness through the native dispatcher and an explicit
/// synthetic credential port. The input allowlist applies even when replay fails.
#[cfg(all(windows, target_arch = "x86_64", feature = "private-mcp-export-result-shadow"))]
#[doc(hidden)]
pub async fn serve_with_windows_query_fixture<C: healthmd_client::credentials::CredentialStore + 'static>(
    mut options: ServeOptions,
    read_only: bool,
    client: healthmd_client::direct::DirectClient<C>,
    installation: crate::mcp_export_shadow::ExportResultInstallation,
    #[cfg(feature = "private-direct-query-planner")] planner: Option<FrozenQueryPlanner>,
    witnesses: &'static [FrozenQueryResult],
    frames: &'static [&'static [u8]],
    report: mpsc::Sender<crate::mcp_export_shadow::ResultComparison>,
) -> Result<(), ServeError> {
    options.wake_timeout_seconds = Some(0);
    let backend = direct_backend::DirectIphoneBackend::with_synthetic_client(
        &options, client.with_loopback_reads(),
    )?;
    let surface = if read_only { StdioSurface::ReadOnly } else { StdioSurface::LocalDirect };
    #[cfg(feature = "private-direct-query-planner")]
    let dispatcher = stdio_query_fixture_dispatcher(Arc::new(backend), surface, planner);
    #[cfg(not(feature = "private-direct-query-planner"))]
    let dispatcher = stdio_dispatcher(Arc::new(backend), surface);
    crate::mcp_export_shadow::observe_stdio(
        installation, StdioResultKind::Query, Some(witnesses), report,
        |observer| serve_dispatcher(dispatcher, None, None, Some(observer), Some(frames)),
    ).await;
    Ok(())
}

/// Serve a data-only MCP surface over stdio from an explicitly configured export directory,
/// an imported Health.md-owned `SQLite` database, or a read-only S3-compatible object store
/// bucket prefix.
///
/// This server never opens mobile pairing state and never modifies stored artifacts. Its grant is
/// enforced inside the artifact-store backend before records are returned.
///
/// # Errors
///
/// Returns [`DataStoreOpenError`] when the backing store, grant, or index is invalid.
pub async fn serve_data(options: DataServeOptions) -> Result<(), DataStoreOpenError> {
    serve_data_stdio(options, None, None).await
}

/// Use the native stdio dispatcher with an already opened read-only store.
#[doc(hidden)]
pub async fn serve_configured_data_store(store: Arc<dyn healthmd_operations::ArtifactStore>) {
    let backend = healthmd_operations::ArtifactStoreBackend::new(store);
    let dispatcher = stdio_dispatcher(Arc::new(backend), StdioSurface::Data);
    serve_dispatcher(dispatcher, None, None, None, None).await;
}

type InitializeObserver = fn(frame: &[u8], native_reply: &str);

/// Internal executable composition for the isolated build-only initialize shadow.
///
/// # Errors
///
/// Returns the ordinary data-stdio open error when the backing store is invalid.
#[doc(hidden)]
pub async fn serve_data_with_initialize_observer(
    options: DataServeOptions,
    observer: fn(&[u8], &str),
) -> Result<(), DataStoreOpenError> {
    let observer = matches!(&options, DataServeOptions::Database { .. }).then_some(observer);
    serve_data_stdio(options, observer, None).await
}

type DataPageObserver = fn(frame: &[u8], authorized_page: &[u8], native_reply: &str);

/// Internal composition for the isolated build-only catalog rendering shadow.
///
/// # Errors
///
/// Returns the ordinary data-stdio open error when the backing store is invalid.
#[doc(hidden)]
pub async fn serve_data_with_catalog_observer(
    options: DataServeOptions,
    observer: fn(&[u8], &[u8], &str),
) -> Result<(), DataStoreOpenError> {
    serve_data_with_page_observer(options, &CATALOG_FRAME, observer).await
}

/// Internal composition for the isolated build-only terminal records rendering shadow.
/// # Errors
/// Returns the ordinary data-stdio open error when the backing store is invalid.
#[doc(hidden)]
pub async fn serve_data_with_records_observer(
    options: DataServeOptions,
    observer: fn(&[u8], &[u8], &str),
) -> Result<(), DataStoreOpenError> {
    serve_data_with_page_observer(options, &RECORDS_FRAME, observer).await
}

/// Internal composition for the isolated build-only terminal artifacts rendering shadow.
/// # Errors
/// Returns the ordinary data-stdio open error when the backing store is invalid.
#[doc(hidden)]
pub async fn serve_data_with_artifacts_observer(
    options: DataServeOptions,
    observer: fn(&[u8], &[u8], &str),
) -> Result<(), DataStoreOpenError> {
    serve_data_with_page_observer(options, &ARTIFACTS_FRAME, observer).await
}

/// Internal composition for the isolated build-only complete read-chunk shadow.
/// # Errors
/// Returns the ordinary data-stdio open error when the backing store is invalid.
#[doc(hidden)]
pub async fn serve_data_with_read_chunks_observer(
    options: DataServeOptions,
    observer: fn(&[u8], &[u8], &str),
) -> Result<(), DataStoreOpenError> {
    serve_data_with_page_observer(options, &RECORD_READ_FRAME, observer).await
}

async fn serve_data_with_page_observer(
    options: DataServeOptions,
    target: &'static FrozenPage,
    observer: DataPageObserver,
) -> Result<(), DataStoreOpenError> {
    let admission =
        matches!(&options, DataServeOptions::Database { .. }).then_some(DataPageAdmission {
            target,
            observer,
            next: 0,
        });
    serve_data_stdio(options, None, admission).await
}

async fn serve_data_stdio(
    options: DataServeOptions,
    initialize_observer: Option<InitializeObserver>,
    page_admission: Option<DataPageAdmission>,
) -> Result<(), DataStoreOpenError> {
    let backend = open_data_backend(options)?;
    let dispatcher = stdio_dispatcher(Arc::new(backend), StdioSurface::Data);
    serve_dispatcher(dispatcher, initialize_observer, page_admission, None, None).await;
    Ok(())
}

/// Serve the same data-only MCP surface over Streamable HTTP on loopback.
///
/// This reuses the transport the direct HTTP surface serves on: the frozen five-tool Agent Data
/// catalog, grant enforcement, response contracts, session handling, and loopback-only listener
/// policy are identical to [`serve_data`] over stdio and to the direct `serve-http` surface. The
/// unauthenticated listener policy is validated before the backing store is opened.
///
/// # Errors
///
/// Returns a [`DataHttpServeError`] when the listener policy is invalid, the backing store,
/// grant, or index is invalid, or the HTTP listener cannot start.
#[cfg(feature = "streamable-http")]
pub async fn serve_data_http(
    options: DataServeOptions,
    http_options: HttpServerOptions,
) -> Result<(), DataHttpServeError> {
    http_options
        .validate_unauthenticated()
        .map_err(DataHttpServeError::Http)?;
    let backend = open_data_backend(options).map_err(DataHttpServeError::Store)?;
    serve_data_http_backend(backend, http_options).await
}

/// Use the native HTTP dispatcher with an already opened read-only store.
#[cfg(feature = "streamable-http")]
#[doc(hidden)]
pub async fn serve_configured_data_http(
    store: Arc<dyn healthmd_operations::ArtifactStore>,
    http_options: HttpServerOptions,
) -> Result<(), DataHttpServeError> {
    let backend = healthmd_operations::ArtifactStoreBackend::new(store);
    serve_data_http_backend(backend, http_options).await
}

#[cfg(feature = "streamable-http")]
async fn serve_data_http_backend(
    backend: healthmd_operations::ArtifactStoreBackend,
    http_options: HttpServerOptions,
) -> Result<(), DataHttpServeError> {
    let application = Arc::new(healthmd_mcp::HealthMdApplication::new(
        Arc::new(backend),
        healthmd_mcp::SurfaceProfile::DataReadOnly,
    ));
    healthmd_mcp::transport::streamable_http::serve(
        application,
        healthmd_mcp::CallerIdentity::loopback(),
        http_options,
    )
    .await
    .map_err(DataHttpServeError::Http)
}

fn open_data_backend(
    options: DataServeOptions,
) -> Result<healthmd_operations::ArtifactStoreBackend, DataStoreOpenError> {
    match options {
        options @ DataServeOptions::Directory { .. } => {
            Ok(healthmd_operations::ArtifactStoreBackend::new(Arc::new(
                DirectoryArtifactStore::open(options)?,
            )))
        }
        options @ DataServeOptions::Database { .. } => {
            Ok(healthmd_operations::ArtifactStoreBackend::new(Arc::new(
                data_sqlite::SqliteArtifactStore::open(options)?,
            )))
        }
        options @ DataServeOptions::ObjectStore { .. } => {
            Ok(healthmd_operations::ArtifactStoreBackend::new(Arc::new(
                data_object::ObjectStoreArtifactStore::open(options)?,
            )))
        }
    }
}

/// Ingest recognized export artifacts from a directory into a Health.md-owned `SQLite` database.
///
/// The import is storage-side and non-destructive: identical bytes are never duplicated and no
/// stored payload is deleted. Grants apply only when the database is served.
///
/// # Errors
///
/// Returns a [`DataStoreOpenError`] with a health-free reason when the database or export
/// directory is invalid.
pub async fn import_data(
    database: std::path::PathBuf,
    directory: std::path::PathBuf,
) -> Result<Value, DataStoreOpenError> {
    tokio::task::spawn_blocking(move || data_sqlite::import_data(&database, &directory))
        .await
        .map_err(|_| DataStoreOpenError::new("the Agent Data import could not be completed"))?
}

/// Observe source indexing inside the ordinary import command.
#[doc(hidden)]
pub async fn import_data_observed(
    database: std::path::PathBuf,
    directory: std::path::PathBuf,
    observer: impl ImportIndexObserver + 'static,
) -> Result<Value, DataStoreOpenError> {
    tokio::task::spawn_blocking(move || {
        data_sqlite::import_data_observed(&database, &directory, Some(&observer))
    })
    .await
    .map_err(|_| DataStoreOpenError::new("the Agent Data import could not be completed"))?
}

/// Validate and store one manifest-described artifact upload (Agent Data ingestion protocol v1).
///
/// The local half performs strict manifest validation and integrity verification, promotes
/// accepted bytes atomically into the `SQLite` store, and returns the health-free receipt.
/// Rejected uploads (`truncated`, `transient`, `checksum_invalid`, `manifest_incomplete`) are
/// protocol outcomes returned as receipts; grants still apply only when the database is served.
///
/// # Errors
///
/// Returns a [`DataStoreOpenError`] with a health-free reason when the argument paths or the
/// database are unusable, so that no receipt could be produced.
pub async fn ingest_data(
    database: std::path::PathBuf,
    manifest: std::path::PathBuf,
    artifact: std::path::PathBuf,
) -> Result<Value, DataStoreOpenError> {
    ingest_data_inner(database, manifest, artifact, None, None).await
}

/// Observe the ordinary local ingest receipt with native file custody.
#[doc(hidden)]
pub async fn ingest_data_observed(
    database: std::path::PathBuf,
    manifest: std::path::PathBuf,
    artifact: std::path::PathBuf,
    observe: impl for<'a> Fn(IngestObservation<'a>) + Send + Sync + 'static,
) -> Result<Value, DataStoreOpenError> {
    ingest_data_inner(database, manifest, artifact, Some(Box::new(observe)), None).await
}

/// Observe committed local revisions from the promotion transaction snapshot.
#[doc(hidden)]
pub async fn ingest_data_with_promotion_observer(
    database: std::path::PathBuf,
    manifest: std::path::PathBuf,
    artifact: std::path::PathBuf,
    observe: impl for<'a> Fn(IngestObservation<'a>) + Send + Sync + 'static,
    promotion: std::sync::Arc<dyn IngestPromotionObserver>,
) -> Result<Value, DataStoreOpenError> {
    ingest_data_inner(database, manifest, artifact, Some(Box::new(observe)), Some(promotion)).await
}

async fn ingest_data_inner(
    database: std::path::PathBuf,
    manifest: std::path::PathBuf,
    artifact: std::path::PathBuf,
    observe: Option<Box<ingest::IngestObserver>>,
    promotion: Option<std::sync::Arc<dyn IngestPromotionObserver>>,
) -> Result<Value, DataStoreOpenError> {
    tokio::task::spawn_blocking(move || {
        ingest::ingest_upload_observed(&database, &manifest, &artifact, observe.as_deref(), promotion.as_deref())
    })
    .await
    .map_err(|_| DataStoreOpenError::new("the Agent Data ingest could not be completed"))?
}

/// Serve native Direct stdio with an explicitly configured client.
#[doc(hidden)]
pub async fn serve_with_client_setup(
    options: ServeOptions,
    read_only: bool,
    configure: impl FnOnce(healthmd_client::direct::DirectClient) -> healthmd_client::direct::DirectClient,
) -> Result<(), ServeError> {
    let surface = if read_only {
        StdioSurface::ReadOnly
    } else {
        StdioSurface::LocalDirect
    };
    let backend = direct_backend::DirectIphoneBackend::open_with_client_setup(&options, configure)?;
    let dispatcher = stdio_dispatcher(Arc::new(backend), surface);
    serve_dispatcher(dispatcher, None, None, None, None).await;
    Ok(())
}

// First request (before LF) of configured-stdio-five-tool-rust-v1.json.
const OBSERVED_INITIALIZE: &[u8; 106] = br#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{}}}"#;

struct StdioLine {
    bytes: Vec<u8>,
    complete: bool,
}

fn take_initialize_observer(
    observer: &mut Option<InitializeObserver>,
    line: &StdioLine,
) -> Option<InitializeObserver> {
    observer
        .take()
        .filter(|_| line.complete && line.bytes.as_slice() == OBSERVED_INITIALIZE)
}

// Exact first physical lines of the frozen synthetic SQLite session.
const FROZEN_STDIO_PREFIX: [&[u8]; 9] = [
    OBSERVED_INITIALIZE,
    br#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
    br#"{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}"#,
    br#"{"jsonrpc":"2.0","id":3,"method":"ping","params":{}}"#,
    br#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"healthmd_data_catalog","arguments":{}}}"#,
    br#"{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"healthmd_data_artifacts","arguments":{}}}"#,
    br#"{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"healthmd_data_records","arguments":{"metrics":{"type":"all_available"},"detail_level":"common"}}}"#,
    br#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"healthmd_data_record_read","arguments":{"record_id":"63d6b1d389f69b49af427ffe48b3a593419048dce08358706afd0a98505e5e6a","page":{"max_items":1,"max_bytes":262144,"cursor":null}}}}"#,
    br#"{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"healthmd_data_artifact_read","arguments":{"artifact_id":"308de84a61c3a13498ce16d03db7706bdf062215cc46701c2e94385c16c5bdc9","page":{"max_items":1,"max_bytes":262144,"cursor":null}}}}"#,
];

struct FrozenPage {
    prefix_lines: usize,
    wire_bytes: usize,
    wire_sha256: &'static str,
    page_bytes: usize,
    page_sha256: &'static str,
    followup: Option<&'static FrozenPage>,
}

static CATALOG_FRAME: FrozenPage = FrozenPage {
    prefix_lines: 5,
    wire_bytes: 2908,
    wire_sha256: "320329724dc5177251bc435b02b7ed2e59e8a56a12ca33096f982e51d4a687ec",
    page_bytes: 2523,
    page_sha256: "a8c7f29fcad22b6bba380a01bff06a65488a1d5cad1820946bab89ff97cd06c9",
    followup: None,
};

static RECORDS_FRAME: FrozenPage = FrozenPage {
    prefix_lines: 7,
    wire_bytes: 2208,
    wire_sha256: "c916e2f733fd5a3b5460975345f1a07db7e74d6652dab698a39e7edef2bb73c1",
    page_bytes: 1917,
    page_sha256: "882049e9a0e72bf5ccc226a977d5e1dbf68bac7280270fbda800ce1e59966aad",
    followup: None,
};

static ARTIFACTS_FRAME: FrozenPage = FrozenPage {
    prefix_lines: 6,
    wire_bytes: 2282,
    wire_sha256: "0e6ed58c2ff316db45a97ef56e634f2b11b916caa87d1805dfd5d4d6efaaf1b5",
    page_bytes: 1971,
    page_sha256: "07f5ea6222b86e8dd930368382a579d43cdc989974e0d907f5d91bbcb1fec97a",
    followup: None,
};

static ARTIFACT_READ_FRAME: FrozenPage = FrozenPage {
    prefix_lines: 9,
    wire_bytes: 960,
    wire_sha256: "434535a32c4b38b7b0c0815f4a93ec61397c19e5bc719db3240edce3523adc21",
    page_bytes: 811,
    page_sha256: "7c34cc85685188c23ac20379e12416a0a31168ac70400ebabb7e8219aa12090d",
    followup: None,
};

static RECORD_READ_FRAME: FrozenPage = FrozenPage {
    prefix_lines: 8,
    wire_bytes: 739,
    wire_sha256: "966c4125c8326913ada3f1374c8d5417506fd5dafc201f761cef03ed2b413095",
    page_bytes: 590,
    page_sha256: "968c6ec5526f70afbbb12934642393da0706f3b09eac76342022a2cc8eb4ecfa",
    followup: Some(&ARTIFACT_READ_FRAME),
};

struct DataPageAdmission {
    target: &'static FrozenPage,
    observer: DataPageObserver,
    next: usize,
}

fn advance_data_page(
    admission: &mut Option<DataPageAdmission>,
    line: &StdioLine,
) -> Option<(&'static FrozenPage, DataPageObserver)> {
    let mut state = admission.take()?;
    if !line.complete || line.bytes.as_slice() != FROZEN_STDIO_PREFIX[state.next] {
        return None;
    }
    state.next += 1;
    if state.next == state.target.prefix_lines {
        let selected = (state.target, state.observer);
        if let Some(followup) = state.target.followup {
            state.target = followup;
            *admission = Some(state);
        }
        return Some(selected);
    }
    *admission = Some(state);
    None
}

fn frozen_data_page(target: &FrozenPage, native_reply: &str) -> Option<String> {
    // Match the synthetic wire before extracting any result from the actual granted response.
    if native_reply.len() != target.wire_bytes
        || data_backend::sha256_hex(native_reply.as_bytes()) != target.wire_sha256
    {
        return None;
    }
    let message: Value = serde_json::from_str(native_reply).ok()?;
    let page = message.pointer("/result/content/0/text")?.as_str()?;
    if page.len() != target.page_bytes
        || data_backend::sha256_hex(page.as_bytes()) != target.page_sha256
    {
        return None;
    }
    Some(page.to_owned())
}

type PendingDataPage = (&'static FrozenPage, DataPageObserver, Vec<u8>);
#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
pub(crate) fn export_operation(name: &str) -> Option<&'static str> {
    const OPERATIONS: [&str; 5] = [
        "healthmd_export_files",
        "healthmd_export_raw",
        "healthmd_export_job_status",
        "healthmd_export_job_resume",
        "healthmd_export_job_cancel",
    ];
    OPERATIONS.into_iter().find(|operation| *operation == name)
}

#[derive(Clone, Copy)]
pub(crate) enum StdioResultKind {
    #[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
    Export,
    #[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
    Query,
}

impl StdioResultKind {
    fn operation(self, name: &str) -> Option<&'static str> {
        // No observer can be constructed in stock builds.
        let _ = name;
        match self {
            #[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
            Self::Export => export_operation(name),
            #[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
            Self::Query => healthmd_operations::definition(name)
                .filter(|operation| {
                    operation.kind == healthmd_operations::OperationKind::Query
                        && !operation.name.starts_with("healthmd_data_")
                })
                .map(|operation| operation.name),
        }
    }
}

pub(crate) struct StdioResultObserver {
    pub kind: StdioResultKind,
    pub sender: mpsc::Sender<StdioResultObservation>,
    pub witnesses: Option<&'static [FrozenQueryResult]>,
}

pub(crate) struct StdioResultObservation {
    pub operation: &'static str,
    pub apps: bool,
    pub response: String,
}

struct PendingResultComparison {
    operation: &'static str,
    epoch: u64,
    pinned_reply: Option<&'static str>,
}

type StdioCompletion = (
    Option<String>,
    Option<String>,
    Option<PendingDataPage>,
    Option<PendingResultComparison>,
);

async fn serve_dispatcher(
    dispatcher: Arc<healthmd_mcp::JsonRpcSession>,
    initialize_observer: Option<InitializeObserver>,
    page_admission: Option<DataPageAdmission>,
    result_observer: Option<StdioResultObserver>,
    input_allowlist: Option<&'static [&'static [u8]]>,
) {
    let (line_sender, line_receiver) = mpsc::channel::<StdioLine>(32);
    std::thread::spawn(move || {
        read_stdio(std::io::stdin().lock(), line_sender, input_allowlist);
    });

    dispatch_stdio(
        dispatcher,
        line_receiver,
        BufWriter::new(tokio::io::stdout()),
        initialize_observer,
        page_admission,
        result_observer,
    )
    .await;
}

fn read_stdio(
    mut reader: impl BufRead,
    line_sender: mpsc::Sender<StdioLine>,
    input_allowlist: Option<&'static [&'static [u8]]>,
) {
    let mut line = Vec::new();
    let mut overflow = false;
    loop {
        let Ok(available) = reader.fill_buf() else {
            break;
        };
        if available.is_empty() {
            if input_allowlist.is_none() && (!line.is_empty() || overflow) {
                let value = if overflow { b"{".to_vec() } else { line };
                let _ = line_sender.blocking_send(StdioLine {
                    bytes: value,
                    complete: false,
                });
            }
            break;
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let consumed = newline.map_or(available.len(), |index| index + 1);
        let content = &available[..newline.unwrap_or(available.len())];
        if !overflow {
            if line.len().saturating_add(content.len()) > MAXIMUM_INPUT_BYTES {
                overflow = true;
                line.clear();
            } else {
                line.extend_from_slice(content);
            }
        }
        reader.consume(consumed);
        if newline.is_some() {
            let value = if overflow {
                b"{".to_vec()
            } else {
                std::mem::take(&mut line)
            };
            let frame = StdioLine {
                bytes: value,
                complete: !overflow,
            };
            overflow = false;
            if input_allowlist.is_some_and(|allowed| !frame.complete || !allowed.contains(&frame.bytes.as_slice())) {
                continue;
            }
            if line_sender.blocking_send(frame).is_err() {
                break;
            }
        }
    }
}

#[cfg(test)]
#[test]
fn frozen_stdio_reads_only_exact_complete_frames() {
    const ALLOWED: &[&[u8]] = &[b"initialize", b"query"];
    let mut input = b"initialize\n query\nquery\r\nquery\n".to_vec();
    input.extend(std::iter::repeat_n(b'x', MAXIMUM_INPUT_BYTES + 1));
    input.extend(b"\nquery");
    let reader = std::io::BufReader::with_capacity(2, input.as_slice());
    let (sender, mut receiver) = mpsc::channel(4);
    read_stdio(reader, sender, Some(ALLOWED));
    let received: Vec<_> = std::iter::from_fn(|| receiver.try_recv().ok()).collect();
    assert_eq!(received.len(), 2);
    assert_eq!(received[0].bytes, b"initialize");
    assert_eq!(received[1].bytes, b"query");
    assert!(received.iter().all(|line| line.complete));

    let (sender, mut receiver) = mpsc::channel(4);
    read_stdio(&b" arbitrary \ntrailing"[..], sender, None);
    assert!(receiver.try_recv().unwrap().complete);
    let trailing = receiver.try_recv().unwrap();
    assert_eq!(trailing.bytes, b"trailing");
    assert!(!trailing.complete);
}

#[allow(clippy::too_many_lines)]
async fn dispatch_stdio(
    dispatcher: Arc<healthmd_mcp::JsonRpcSession>,
    mut line_receiver: mpsc::Receiver<StdioLine>,
    mut output: impl tokio::io::AsyncWrite + Unpin,
    mut initialize_observer: Option<InitializeObserver>,
    mut page_admission: Option<DataPageAdmission>,
    result_observer: Option<StdioResultObserver>,
) {
    let (notification_sender, mut notification_receiver) = mpsc::channel::<String>(64);
    let mut tasks = JoinSet::<StdioCompletion>::new();
    let mut in_flight: HashMap<String, CancellationToken> = HashMap::new();
    let mut input_open = true;
    let mut observations = Vec::new();
    let mut apps = false;
    let mut initialize_epoch = 0_u64;
    while input_open || !tasks.is_empty() {
        tokio::select! {
            line = line_receiver.recv(), if input_open => {
                let Some(line) = line else {
                    input_open = false;
                    for cancellation in in_flight.values() {
                        cancellation.cancel();
                    }
                    continue
                };
                let is_complete = line.complete;
                let observe = take_initialize_observer(&mut initialize_observer, &line);
                let observed_page = advance_data_page(&mut page_admission, &line);
                let raw_line = line.bytes;
                let line = String::from_utf8_lossy(&raw_line).trim().to_owned();
                if line.is_empty() { continue; }
                let parsed: Option<Value> = serde_json::from_str(&line).ok();
                if parsed.as_ref().and_then(|value| value.get("method")).and_then(Value::as_str)
                    == Some("notifications/cancelled")
                {
                    if let Some(key) = parsed.as_ref().and_then(|value| value.pointer("/params/requestId")).map(request_key) {
                        if let Some(cancellation) = in_flight.get(&key) {
                            cancellation.cancel();
                        }
                    }
                    continue;
                }
                if parsed.as_ref().and_then(|value| value.get("id")).is_none()
                    && parsed.as_ref().and_then(|value| value.get("method")).is_some()
                {
                    continue;
                }
                let id = parsed.as_ref().and_then(|value| value.get("id")).cloned();
                let key = id.as_ref().map(request_key);
                if key.is_none() {
                    if let Some(response) = dispatcher
                        .handle_with_notifications(
                            &line,
                            CancellationToken::new(),
                            notification_sender.clone(),
                        )
                        .await
                    {
                        write_line(&mut output, &response).await;
                    }
                    continue;
                }
                if key.as_ref().is_some_and(|key| in_flight.contains_key(key)) {
                    write_line(&mut output, &rpc_error_response(
                        id.as_ref(),
                        -32600,
                        "Duplicate request identifier",
                    )).await;
                    continue;
                }
                if at_capacity(in_flight.len()) {
                    write_line(&mut output, &rpc_error_response(
                        id.as_ref(),
                        -32001,
                        "Server overloaded",
                    )).await;
                    continue;
                }
                let is_initialize = parsed.as_ref().and_then(|value| value.get("method")).and_then(Value::as_str) == Some("initialize");
                let cancellation = CancellationToken::new();
                if let Some(key) = key.as_ref() {
                    in_flight.insert(key.clone(), cancellation.clone());
                }
                if is_initialize {
                    let response = dispatcher
                        .handle_with_notifications(
                            &line,
                            cancellation,
                            notification_sender.clone(),
                        )
                        .await;
                    if let Some(key) = key.as_ref() { in_flight.remove(key); }
                    if let Some(response) = response {
                        if result_observer.is_some()
                            && let Ok(reply) = serde_json::from_str::<Value>(&response)
                            && let Some(result) = reply.get("result")
                        {
                            // Do not compare calls that straddle renegotiation.
                            initialize_epoch += 1;
                            apps = result.pointer("/capabilities/extensions/io.modelcontextprotocol~1ui").is_some();
                        }
                        let flushed = write_line(&mut output, &response).await;
                        if let Some(observe) = observe.filter(|_| flushed) {
                            // The native reply is already flushed. The bounded provider is
                            // independent of the MCP dispatcher and cannot publish a wire reply.
                            observations.push(tokio::task::spawn_blocking(move || {
                                observe(&raw_line, &response);
                            }));
                        }
                    }
                } else {
                    let dispatcher = Arc::clone(&dispatcher);
                    let notifications = notification_sender.clone();
                    let pending_result = parsed.as_ref()
                        .filter(|request| is_complete && request["method"] == "tools/call")
                        .and_then(|request| request.pointer("/params/name"))
                        .and_then(Value::as_str)
                        .and_then(|name| {
                            let observer = result_observer.as_ref()?;
                            let operation = observer.kind.operation(name)?;
                            let pinned_reply = if let Some(witnesses) = observer.witnesses {
                                if initialize_epoch == 0 { return None; }
                                let request_digest = data_backend::sha256_hex(&raw_line);
                                Some(witnesses.iter().find(|witness| {
                                    witness.apps == apps && witness.request_sha256 == request_digest
                                })?.reply_sha256)
                            } else {
                                None
                            };
                            Some(PendingResultComparison { operation, epoch: initialize_epoch, pinned_reply })
                        });
                    let observed_page = observed_page.map(|(target, observer)| (target, observer, raw_line));
                    tasks.spawn(async move {
                        (
                            key,
                            dispatcher
                                .handle_with_notifications(&line, cancellation, notifications)
                                .await,
                            observed_page,
                            pending_result,
                        )
                    });
                }
            }
            notification = notification_receiver.recv() => {
                if let Some(notification) = notification {
                    write_line(&mut output, &notification).await;
                }
            }
            completion = tasks.join_next(), if !tasks.is_empty() => {
                if let Some(Ok((key, response, observed_page, pending_result))) = completion {
                    if let Some(key) = key { in_flight.remove(&key); }
                    while let Ok(notification) = notification_receiver.try_recv() {
                        write_line(&mut output, &notification).await;
                    }
                    if let Some(response) = response {
                        let flushed = write_line(&mut output, &response).await;
                        if let Some((target, observe, raw_line)) = observed_page.filter(|(target, _, _)| flushed && response.len() == target.wire_bytes) {
                            observations.push(tokio::task::spawn_blocking(move || {
                                if let Some(page) = frozen_data_page(target, &response) {
                                    observe(&raw_line, page.as_bytes(), &response);
                                }
                            }));
                        } else if let (Some(observer), Some(PendingResultComparison { operation, epoch, pinned_reply })) =
                            (&result_observer, pending_result)
                            && flushed && input_open && epoch == initialize_epoch
                            && response.len() <= MAXIMUM_INPUT_BYTES
                            && pinned_reply.is_none_or(|pin| data_backend::sha256_hex(response.as_bytes()) == pin)
                        {
                            // Queue only a completed native result. Saturation never delays delivery.
                            let _ = observer.sender.try_send(StdioResultObservation { operation, apps, response });
                        }
                    }
                }
            }
        }
    }
    // Let the bounded fixture observers finish cleanup at EOF. Live requests never wait.
    for observation in observations {
        let _ = observation.await;
    }
}

/// Serve the read-only vendor-neutral MCP surface over Streamable HTTP on loopback.
///
/// Both development and OAuth modes reject non-loopback binds. A remote deployment terminates TLS
/// in a co-resident reverse proxy that forwards only to this loopback listener; it never exposes
/// one installation's native pairing credentials over plaintext HTTP.
///
/// # Errors
///
/// Returns an error when direct-client state is unavailable or the HTTP listener cannot start.
#[cfg(feature = "oauth-resource-server")]
pub async fn serve_http(
    options: ServeOptions,
    http_options: HttpServerOptions,
    oauth_options: Option<HttpOAuthOptions>,
) -> Result<(), HttpServeError> {
    serve_http_inner(options, http_options, oauth_options, None).await
}

#[cfg(feature = "oauth-resource-server")]
type OAuthObserverFactory =
    fn(
        &healthmd_mcp::auth::OAuthResourceServerConfig,
    ) -> Option<Arc<healthmd_mcp::transport::oauth_http::OAuthDiscoveryObserver>>;

/// Use the normal OAuth server with an optional native-owned response observer.
#[doc(hidden)]
#[cfg(feature = "oauth-resource-server")]
pub async fn serve_http_with_discovery_observer(
    options: ServeOptions,
    http_options: HttpServerOptions,
    oauth_options: Option<HttpOAuthOptions>,
    observer: OAuthObserverFactory,
) -> Result<(), HttpServeError> {
    serve_http_inner(options, http_options, oauth_options, Some(observer)).await
}

#[cfg(feature = "oauth-resource-server")]
async fn serve_http_inner(
    options: ServeOptions,
    http_options: HttpServerOptions,
    oauth_options: Option<HttpOAuthOptions>,
    observer: Option<OAuthObserverFactory>,
) -> Result<(), HttpServeError> {
    if oauth_options.is_none() {
        http_options
            .validate_unauthenticated()
            .map_err(HttpServeError::Http)?;
    }
    let backend =
        direct_backend::DirectIphoneBackend::open(&options).map_err(HttpServeError::Direct)?;
    let application = Arc::new(healthmd_mcp::HealthMdApplication::new(
        Arc::new(backend),
        healthmd_mcp::SurfaceProfile::RemoteReadOnly,
    ));
    if let Some(oauth) = oauth_options {
        let resource_server = healthmd_mcp::auth::OAuthResourceServerConfig::new(
            oauth.resource.clone(),
            vec![oauth.issuer.clone()],
            ["healthmd:read"],
        )
        .map_err(HttpServeError::OAuthConfiguration)?
        .with_owner_subject(oauth.owner_subject);
        let verifier_configuration = healthmd_mcp::auth::JwtJwksVerifierConfig::new(
            oauth.issuer,
            oauth.resource,
            oauth.jwks_uri,
        )
        .map_err(HttpServeError::OAuthConfiguration)?;
        let verifier = healthmd_mcp::auth::JwtJwksVerifier::new(verifier_configuration)
            .map_err(HttpServeError::OAuthVerifier)?;
        if let Some(observe) = observer.and_then(|factory| factory(&resource_server)) {
            return healthmd_mcp::transport::oauth_http::serve_with_discovery_observer(
                application,
                http_options,
                resource_server,
                Arc::new(verifier),
                observe,
            )
            .await
            .map_err(HttpServeError::Http);
        }
        healthmd_mcp::transport::oauth_http::serve(
            application,
            http_options,
            resource_server,
            Arc::new(verifier),
        )
        .await
        .map_err(HttpServeError::Http)
    } else {
        healthmd_mcp::transport::streamable_http::serve(
            application,
            healthmd_mcp::CallerIdentity::loopback(),
            http_options,
        )
        .await
        .map_err(HttpServeError::Http)
    }
}

/// Serve unauthenticated read-only MCP over loopback HTTP when OAuth support is not compiled.
///
/// # Errors
///
/// Returns an error when direct-client state is unavailable or the HTTP listener cannot start.
#[cfg(all(feature = "streamable-http", not(feature = "oauth-resource-server")))]
pub async fn serve_http(
    options: ServeOptions,
    http_options: HttpServerOptions,
) -> Result<(), HttpServeError> {
    http_options
        .validate_unauthenticated()
        .map_err(HttpServeError::Http)?;
    let backend =
        direct_backend::DirectIphoneBackend::open(&options).map_err(HttpServeError::Direct)?;
    let application = Arc::new(healthmd_mcp::HealthMdApplication::new(
        Arc::new(backend),
        healthmd_mcp::SurfaceProfile::RemoteReadOnly,
    ));
    healthmd_mcp::transport::streamable_http::serve(
        application,
        healthmd_mcp::CallerIdentity::loopback(),
        http_options,
    )
    .await
    .map_err(HttpServeError::Http)
}

async fn write_line(output: &mut (impl tokio::io::AsyncWrite + Unpin), value: &str) -> bool {
    if output.write_all(value.as_bytes()).await.is_err() {
        return false;
    }
    if output.write_all(b"\n").await.is_err() {
        return false;
    }
    output.flush().await.is_ok()
}

fn request_key(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "null".to_owned())
}

fn rpc_error_response(id: Option<&Value>, code: i64, message: &str) -> String {
    serde_json::to_string(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {"code": code, "message": message}
    }))
    .unwrap_or_else(|_| {
        "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32603,\"message\":\"Internal error\"}}".to_owned()
    })
}

const fn at_capacity(in_flight: usize) -> bool {
    in_flight >= MAXIMUM_IN_FLIGHT_REQUESTS
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use async_trait::async_trait;
    use healthmd_operations::{
        BackendCapabilities, BackendError, CallContext, HealthDataBackend, QueryPageRequest,
    };

    use super::*;

    #[test]
    fn initialize_shadow_takes_only_the_first_exact_lf_completed_frame() {
        fn observer(_: &[u8], _: &str) {}

        let exact = StdioLine {
            bytes: OBSERVED_INITIALIZE.to_vec(),
            complete: true,
        };
        let mut observer_slot: Option<InitializeObserver> = Some(observer);
        assert!(take_initialize_observer(&mut observer_slot, &exact).is_some());
        assert!(take_initialize_observer(&mut observer_slot, &exact).is_none());

        let mut prefixed = vec![b' '];
        prefixed.extend_from_slice(OBSERVED_INITIALIZE);
        for (bytes, complete) in [
            (Vec::new(), true),
            (prefixed, true),
            (b"{".to_vec(), false),
            (OBSERVED_INITIALIZE.to_vec(), false),
        ] {
            let mut observer_slot: Option<InitializeObserver> = Some(observer);
            assert!(
                take_initialize_observer(&mut observer_slot, &StdioLine { bytes, complete })
                    .is_none()
            );
            assert!(take_initialize_observer(&mut observer_slot, &exact).is_none());
        }
    }

    fn data_page_observer(_: &[u8], _: &[u8], _: &str) {}

    #[test]
    fn data_page_shadows_admit_only_their_exact_prefixes() {
        let frame = |body: &[u8], complete| StdioLine {
            bytes: body.to_vec(),
            complete,
        };
        for target in [&CATALOG_FRAME, &ARTIFACTS_FRAME, &RECORDS_FRAME] {
            let start = || {
                Some(DataPageAdmission {
                    target,
                    observer: data_page_observer,
                    next: 0,
                })
            };
            let prefix = &FROZEN_STDIO_PREFIX[..target.prefix_lines];
            let selected = prefix[prefix.len() - 1];

            let mut admission = start();
            for (offset, body) in prefix.iter().enumerate() {
                let offered = advance_data_page(&mut admission, &frame(body, true));
                if let Some((offered_target, _)) = offered {
                    assert!(std::ptr::eq(offered_target, target));
                }
                assert_eq!(offered.is_some(), offset == prefix.len() - 1);
            }
            assert!(admission.is_none());
            assert!(advance_data_page(&mut admission, &frame(selected, true)).is_none());

            for at in 0..prefix.len() {
                let mut admission = start();
                for (offset, body) in prefix.iter().enumerate() {
                    assert!(
                        advance_data_page(&mut admission, &frame(body, offset != at)).is_none()
                    );
                }
                assert!(admission.is_none());
            }
            let mut admission = start();
            assert!(advance_data_page(&mut admission, &frame(selected, true)).is_none());
            assert!(admission.is_none());
        }
    }

    #[test]
    fn read_chunk_shadow_admits_two_exact_frames_and_stops_after_mismatch() {
        for complete_last_frame in [true, false] {
            let mut admission = Some(DataPageAdmission {
                target: &RECORD_READ_FRAME,
                observer: data_page_observer,
                next: 0,
            });
            let selected: Vec<_> = FROZEN_STDIO_PREFIX
                .iter()
                .enumerate()
                .filter_map(|(index, bytes)| {
                    advance_data_page(
                        &mut admission,
                        &StdioLine {
                            bytes: bytes.to_vec(),
                            complete: index != 8 || complete_last_frame,
                        },
                    )
                    .map(|(target, _)| target.prefix_lines)
                })
                .collect();
            let expected = if complete_last_frame { &[8, 9][..] } else { &[8][..] };
            assert_eq!(selected, expected);
            assert!(admission.is_none());
        }
    }

    #[test]
    fn data_page_shadows_reject_other_wires_before_extracting_the_page() {
        for target in [
            &CATALOG_FRAME,
            &ARTIFACTS_FRAME,
            &RECORDS_FRAME,
            &RECORD_READ_FRAME,
            &ARTIFACT_READ_FRAME,
        ] {
            assert!(frozen_data_page(target, &" ".repeat(target.wire_bytes)).is_none());
            assert!(frozen_data_page(target, "").is_none());
        }
    }

    #[derive(Default)]
    struct FixtureBackend {
        requests: Mutex<Vec<QueryPageRequest>>,
    }

    #[async_trait]
    impl HealthDataBackend for FixtureBackend {
        fn capabilities(&self) -> BackendCapabilities {
            BackendCapabilities {
                source_kind: "fixture".to_owned(),
                transport: "fixture".to_owned(),
                supports_queries: true,
                supports_local_file_exports: false,
                requires_foreground_source: false,
                instructions: "fixture".to_owned(),
            }
        }

        async fn readiness(&self, _context: &CallContext) -> Result<Value, BackendError> {
            Ok(json!({"ready": true}))
        }

        async fn doctor(&self, _context: &CallContext) -> Result<Value, BackendError> {
            Ok(json!({"ready": true}))
        }

        async fn query_page(
            &self,
            _context: &CallContext,
            request: QueryPageRequest,
        ) -> Result<Value, BackendError> {
            self.requests.lock().unwrap().push(request);
            Ok(json!({
                "schema": "healthmd.query_response",
                "schema_version": 1,
                "items": [],
                "next_cursor": null
            }))
        }
    }

    #[test]
    fn stdio_admission_is_bounded() {
        assert!(!at_capacity(MAXIMUM_IN_FLIGHT_REQUESTS - 1));
        assert!(at_capacity(MAXIMUM_IN_FLIGHT_REQUESTS));
        assert!(at_capacity(usize::MAX));
    }

    #[cfg(feature = "streamable-http")]
    #[tokio::test]
    async fn data_http_rejects_non_loopback_binds_before_opening_a_store() {
        let options = HttpServerOptions {
            bind: std::net::SocketAddr::from(([0, 0, 0, 0], 8_787)),
            ..HttpServerOptions::default()
        };
        let error = serve_data_http(
            DataServeOptions::Directory {
                directory: "/nonexistent/export-directory".into(),
                grant: "/nonexistent/grant.json".into(),
                index: None,
            },
            options,
        )
        .await
        .expect_err("non-loopback binds must be refused");
        assert!(matches!(
            error,
            DataHttpServeError::Http(HttpServerError::NonLoopbackBind)
        ));
    }

    #[tokio::test]
    async fn read_only_stdio_dispatcher_is_fail_closed_and_cloud_free() {
        let dispatcher =
            stdio_dispatcher(Arc::new(FixtureBackend::default()), StdioSurface::ReadOnly);
        let initialize = dispatcher
            .handle(
                r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{}}}"#,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let initialize: Value = serde_json::from_str(&initialize).unwrap();
        let instructions = initialize["result"]["instructions"].as_str().unwrap();
        assert!(instructions.contains("read-only"));
        assert!(instructions.contains("healthmd direct pair"));
        assert!(instructions.contains("no Health.md cloud"));
        assert!(!instructions.contains("healthmd_pairing_start"));

        let tools = dispatcher
            .handle(
                r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let tools: Value = serde_json::from_str(&tools).unwrap();
        let tools = tools["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 13);
        assert!(tools.iter().all(|tool| {
            tool.pointer("/annotations/readOnlyHint") == Some(&json!(true))
                && !tool["name"].as_str().is_some_and(|name| {
                    name.starts_with("healthmd_pairing_") || name.starts_with("healthmd_export_")
                })
        }));
        let doctor = tools
            .iter()
            .find(|tool| tool["name"] == "healthmd_doctor")
            .and_then(|tool| tool["description"].as_str())
            .unwrap();
        assert!(doctor.contains("healthmd direct pair"));
        assert!(!doctor.contains("healthmd_pairing_start"));
        assert!(!doctor.contains("export readiness"));

        let hidden = dispatcher
            .handle(
                r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"healthmd_export_files","arguments":{}}}"#,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let hidden: Value = serde_json::from_str(&hidden).unwrap();
        assert_eq!(hidden.pointer("/error/code"), Some(&json!(-32_602)));
        assert_eq!(
            hidden.pointer("/error/message"),
            Some(&json!("Unknown tool"))
        );
    }

    #[tokio::test]
    async fn data_stdio_dispatcher_exposes_only_the_data_contract() {
        let dispatcher = stdio_dispatcher(Arc::new(FixtureBackend::default()), StdioSurface::Data);
        let initialize = dispatcher
            .handle(
                r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{}}}"#,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let initialize: Value = serde_json::from_str(&initialize).unwrap();
        let instructions = initialize["result"]["instructions"].as_str().unwrap();
        assert!(instructions.contains("healthmd_data_catalog"));
        assert!(instructions.contains("does not interpret"));
        assert!(!instructions.contains("pair"));

        let tools = dispatcher
            .handle(
                r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let tools: Value = serde_json::from_str(&tools).unwrap();
        let tools = tools["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 5);
        assert!(tools.iter().all(|tool| {
            tool["name"]
                .as_str()
                .is_some_and(|name| name.starts_with("healthmd_data_"))
                && tool.pointer("/annotations/readOnlyHint") == Some(&json!(true))
        }));

        let hidden = dispatcher
            .handle(
                r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"healthmd_status","arguments":{}}}"#,
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let hidden: Value = serde_json::from_str(&hidden).unwrap();
        assert_eq!(hidden.pointer("/error/code"), Some(&json!(-32_602)));
    }

    #[tokio::test]
    async fn every_query_operation_has_cli_and_mcp_canonical_parity() {
        let backend = Arc::new(FixtureBackend::default());
        let dates = json!({"type": "all_available"});
        let metrics = json!({"type": "explicit", "metric_ids": ["sleep_total"]});
        let request = json!({
            "schema": "healthmd.query_request",
            "schema_version": 1,
            "metrics": metrics,
            "sources": {"type": "all_available"},
            "dates": dates,
            "operation": {"type": "metric_series"},
            "page": {"max_items": 250, "max_bytes": 262_144, "cursor": null}
        });
        let cases = vec![
            (
                "healthmd_metric_chart",
                json!({"dates": dates, "metrics": metrics}),
            ),
            ("healthmd_sleep_sessions", json!({"dates": dates})),
            ("healthmd_training_alignment", json!({"dates": dates})),
            ("healthmd_workouts", json!({"dates": dates})),
            (
                "healthmd_coverage",
                json!({"dates": dates, "metrics": metrics}),
            ),
            (
                "healthmd_compare_periods",
                json!({
                    "dates": dates,
                    "metrics": metrics,
                    "first": {"start_date": "2026-07-01", "end_date": "2026-07-07"},
                    "second": {"start_date": "2026-07-08", "end_date": "2026-07-14"},
                    "aggregations": [{"metric_id": "sleep_total", "kind": "average"}]
                }),
            ),
            ("healthmd_training_evidence", json!({"dates": dates})),
            ("healthmd_query", json!({"request": request})),
            ("healthmd_evidence_packet", json!({"request": request})),
        ];
        let application = Arc::new(healthmd_mcp::HealthMdApplication::new(
            backend.clone(),
            healthmd_operations::SurfaceProfile::LocalDirect,
        ));

        for (operation, arguments) in cases {
            let before = backend.requests.lock().unwrap().len();
            let cli_payload = execute_query_operation(
                backend.clone(),
                operation,
                &arguments,
                CancellationToken::new(),
            )
            .await
            .unwrap();
            let mcp_result = application
                .session(healthmd_operations::CallerIdentity::local())
                .call_tool(operation, arguments, CancellationToken::new(), None)
                .await
                .unwrap();
            let mcp_payload: Value = serde_json::from_str(
                mcp_result["content"][0]["text"]
                    .as_str()
                    .expect("MCP text payload"),
            )
            .unwrap();
            assert_eq!(cli_payload, mcp_payload, "payload parity for {operation}");
            let requests = backend.requests.lock().unwrap();
            assert_eq!(
                requests[before],
                requests[before + 1],
                "request parity for {operation}"
            );
        }
    }

    #[test]
    fn schema_catalog_is_local_exact_and_tool_scoped() {
        let sleep = tool_catalog(Some("healthmd_sleep_sessions")).expect("sleep schema");
        assert_eq!(sleep["schema"], "healthmd.mcp_tool_schema");
        assert_eq!(
            sleep.pointer("/tool/name"),
            Some(&json!("healthmd_sleep_sessions"))
        );
        assert_eq!(
            sleep
                .pointer("/tool/inputSchema/properties/dates/oneOf")
                .and_then(Value::as_array)
                .map(Vec::len),
            Some(2)
        );
        assert!(tool_catalog(Some("healthmd_not_a_tool")).is_err());

        let data = data_tool_catalog(None).expect("Agent Data schema");
        assert_eq!(data["tools"].as_array().map(Vec::len), Some(5));
        assert!(data_tool_catalog(Some("healthmd_status")).is_err());
    }
}

#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
mod export_stdio_tests;

#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
mod query_stdio_tests;

#[cfg(any(
    all(test, feature = "private-oauth-discovery-shadow", any(unix, all(windows, target_arch = "x86_64"))),
    all(test, unix, feature = "private-mcp-encrypted-fixture")
))]
mod synthetic_query_peer;

#[cfg(all(test, unix, feature = "private-mcp-encrypted-fixture"))]
mod installed_stdio_peer_tests;
