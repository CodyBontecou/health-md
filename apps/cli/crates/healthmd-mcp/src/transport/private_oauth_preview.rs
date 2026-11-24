//! Native process supervision for the independently attested OAuth preview.

use std::{io, net::SocketAddr, num::NonZeroU16, sync::Arc, time::Duration};

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader},
    process::{Child, ChildStdin, ChildStdout},
    sync::oneshot,
    time::{Instant, timeout, timeout_at},
};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::{HealthMdApplication, auth::JwtJwksVerifierConfig};

pub use super::private_remote_read::{
    ComparisonObserver, MetricChartComparison, MetricChartObserver, QueryResultComparison,
    QueryResultObserver,
};

use super::{private_remote_read::PrivateRemoteReadPort, streamable_http::HttpServerOptions};

const MAXIMUM_READY_FRAME: u64 = 256;
const SHUTDOWN_GRACE: Duration = Duration::from_secs(3);
const REAP_DEADLINE: Duration = Duration::from_secs(2);

/// Native-owned configuration for the private read-only listener.
pub struct PrivateOAuthPreviewConfig {
    pub http: HttpServerOptions,
    pub resource: Url,
    pub issuer: Url,
    pub jwks_uri: Url,
    pub owner_subject: String,
}

impl PrivateOAuthPreviewConfig {
    /// Validate native configuration before opening any direct-client state.
    pub fn validate(&self) -> io::Result<()> {
        if !self.http.bind.ip().is_loopback()
            || self.http.allowed_hosts.is_empty()
            || self.owner_subject.is_empty()
        {
            return Err(unavailable());
        }
        JwtJwksVerifierConfig::new(
            self.issuer.clone(),
            self.resource.clone(),
            self.jwks_uri.clone(),
        )
        .map_err(|_| unavailable())?;
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Ready {
    kind: String,
    port: NonZeroU16,
    #[serde(default)]
    query_result_comparison: bool,
}

/// Configure and supervise the already attested child from the pinned launcher.
///
/// The caller must use the same trusted launcher for all three process handles.
/// Only the listen address crosses the readiness channel. Shutdown ends the pipe,
/// cancels owned reads, and waits for the process or kills and reaps it.
pub async fn supervise_private_oauth_preview(
    attested: (Child, ChildStdin, BufReader<ChildStdout>),
    application: Arc<HealthMdApplication>,
    config: PrivateOAuthPreviewConfig,
    deadline: Instant,
    shutdown: CancellationToken,
    ready: oneshot::Sender<SocketAddr>,
) -> io::Result<()> {
    let (mut child, input, output) = attested;
    supervise_private_oauth_preview_with_child(
        (&mut child, input, output),
        application,
        config,
        deadline,
        shutdown,
        ready,
    )
    .await
}

/// Preserve the caller's child handle through bounded teardown so it can independently
/// confirm process exit before releasing installation custody.
#[doc(hidden)]
pub async fn supervise_private_oauth_preview_with_child(
    attested: (&mut Child, ChildStdin, BufReader<ChildStdout>),
    application: Arc<HealthMdApplication>,
    config: PrivateOAuthPreviewConfig,
    deadline: Instant,
    shutdown: CancellationToken,
    ready: oneshot::Sender<SocketAddr>,
) -> io::Result<()> {
    supervise_private_oauth_preview_observed(
        attested,
        application,
        config,
        deadline,
        shutdown,
        ready,
        None,
    )
    .await
}

/// Run the pinned private child with an optional health-free chart observer.
#[doc(hidden)]
pub async fn supervise_private_oauth_preview_observed(
    attested: (&mut Child, ChildStdin, BufReader<ChildStdout>),
    application: Arc<HealthMdApplication>,
    config: PrivateOAuthPreviewConfig,
    deadline: Instant,
    shutdown: CancellationToken,
    ready: oneshot::Sender<SocketAddr>,
    chart_observer: Option<MetricChartObserver>,
) -> io::Result<()> {
    supervise_private_oauth_preview_with_observer(
        attested,
        application,
        config,
        deadline,
        shutdown,
        ready,
        chart_observer.map(ComparisonObserver::MetricChart),
    )
    .await
}

/// Run the pinned private child with the selected presentation comparison.
#[doc(hidden)]
pub async fn supervise_private_oauth_preview_with_observer(
    attested: (&mut Child, ChildStdin, BufReader<ChildStdout>),
    application: Arc<HealthMdApplication>,
    config: PrivateOAuthPreviewConfig,
    deadline: Instant,
    shutdown: CancellationToken,
    ready: oneshot::Sender<SocketAddr>,
    observer: Option<ComparisonObserver>,
) -> io::Result<()> {
    let (child, input, output) = attested;
    let outcome = run_preview(
        input,
        output,
        application,
        config,
        deadline,
        &shutdown,
        ready,
        observer,
    )
    .await;
    if outcome.is_ok() {
        match timeout(SHUTDOWN_GRACE, child.wait()).await {
            Ok(Ok(status)) if status.success() => return Ok(()),
            Ok(Ok(_)) => return Err(unavailable()),
            Ok(Err(_)) | Err(_) => {}
        }
    }
    timeout(REAP_DEADLINE, child.kill())
        .await
        .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?
        .map_err(|_| unavailable())?;
    outcome.and(Err(unavailable()))
}

async fn run_preview(
    mut input: ChildStdin,
    mut output: BufReader<ChildStdout>,
    application: Arc<HealthMdApplication>,
    config: PrivateOAuthPreviewConfig,
    deadline: Instant,
    shutdown: &CancellationToken,
    ready: oneshot::Sender<SocketAddr>,
    observer: Option<ComparisonObserver>,
) -> io::Result<()> {
    config.validate()?;
    let compare_queries = matches!(observer, Some(ComparisonObserver::QueryResult(_)));
    let port = Arc::new(
        PrivateRemoteReadPort::new(
            application,
            config.owner_subject.clone(),
            config.issuer.to_string(),
            config.resource.to_string(),
        )
        .ok_or_else(unavailable)?
        .with_comparison_observer(observer),
    );
    let startup = configure(&mut input, &mut output, config, compare_queries);
    let address = tokio::select! {
        biased;
        () = shutdown.cancelled() => return Err(io::Error::from(io::ErrorKind::Interrupted)),
        result = timeout_at(deadline, startup) => result.map_err(|_| io::Error::from(io::ErrorKind::TimedOut))??,
    };
    ready.send(address).map_err(|_| unavailable())?;
    let work = port.serve_until(output, input, shutdown);
    tokio::pin!(work);
    tokio::select! {
        result = &mut work => result,
        () = shutdown.cancelled() => timeout(SHUTDOWN_GRACE, &mut work)
            .await.map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?,
    }
}

async fn configure(
    input: &mut ChildStdin,
    output: &mut BufReader<ChildStdout>,
    config: PrivateOAuthPreviewConfig,
    compare_queries: bool,
) -> io::Result<SocketAddr> {
    let bind = config.http.bind;
    let mut frame: Value = json!({
        "kind":"configure", "bind":bind.to_string(),
        "allowedHosts":config.http.allowed_hosts, "allowedOrigins":config.http.allowed_origins,
        "ownerSubject":config.owner_subject, "issuer":config.issuer.as_str(),
        "resource":config.resource.as_str(), "jwksUri":config.jwks_uri.as_str(),
    });
    if compare_queries {
        frame["queryResultComparison"] = Value::Bool(true);
    }
    let mut bytes = serde_json::to_vec(&frame).map_err(|_| unavailable())?;
    bytes.push(b'\n');
    input.write_all(&bytes).await.map_err(|_| unavailable())?;
    input.flush().await.map_err(|_| unavailable())?;
    let mut reply = Vec::new();
    output
        .take(MAXIMUM_READY_FRAME)
        .read_until(b'\n', &mut reply)
        .await
        .map_err(|_| unavailable())?;
    if reply.pop() != Some(b'\n') {
        return Err(unavailable());
    }
    let ready: Ready = serde_json::from_slice(&reply).map_err(|_| unavailable())?;
    if ready.kind != "ready"
        || ready.query_result_comparison != compare_queries
        || (bind.port() != 0 && bind.port() != ready.port.get())
    {
        return Err(unavailable());
    }
    Ok(SocketAddr::new(bind.ip(), ready.port.get()))
}

fn unavailable() -> io::Error {
    io::Error::other("private OAuth preview unavailable")
}
