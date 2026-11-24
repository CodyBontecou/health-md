//! Explicit coexistence path. The public MCP selector continues to use native HTTP.

use std::{io, net::SocketAddr, path::Path, sync::Arc};

use healthmd_client::{credentials::CredentialStore, direct::PrivateOAuthPreviewRunner};
use healthmd_mcp::transport::private_oauth_preview::{
    ComparisonObserver, MetricChartObserver, QueryResultObserver,
    supervise_private_oauth_preview_with_observer,
};
use healthmd_mcp::{HealthMdApplication, SurfaceProfile};
use tokio::{sync::oneshot, time::Instant};
use tokio_util::sync::CancellationToken;

use super::{ServeOptions, direct_backend::DirectIphoneBackend};

pub use healthmd_mcp::transport::private_oauth_preview::PrivateOAuthPreviewConfig;

/// Explicit permission to run a particular installer-sealed private preview.
pub struct PrivateOAuthPreview {
    runner: PrivateOAuthPreviewRunner,
    observer: Option<ComparisonObserver>,
}

impl PrivateOAuthPreview {
    #[cfg(unix)]
    /// Select the fixed preview from a bundle and an independently supplied manifest pin.
    pub fn from_installed_bundle(path: &Path, manifest_sha256: &str) -> io::Result<Self> {
        PrivateOAuthPreviewRunner::from_installed_bundle(path, manifest_sha256)
            .map(|runner| Self {
                runner,
                observer: None,
            })
            .map_err(|_| unavailable())
    }

    /// Select a retained Windows slot using its independently supplied archive and manifest pins.
    #[cfg(windows)]
    pub fn from_installed_slot(path: &Path, archive: &str, manifest: &str) -> io::Result<Self> {
        PrivateOAuthPreviewRunner::from_installed_slot(path, archive, manifest)
            .map(|runner| Self {
                runner,
                observer: None,
            })
            .map_err(|_| unavailable())
    }

    /// Report the private installed chart comparison as a status only.
    #[must_use]
    pub fn with_metric_chart_comparison(mut self, observer: MetricChartObserver) -> Self {
        self.observer = Some(ComparisonObserver::MetricChart(observer));
        self
    }

    /// Report private typed query presentation comparisons as health-free outcomes.
    #[must_use]
    pub fn with_query_result_comparison(mut self, observer: QueryResultObserver) -> Self {
        self.observer = Some(ComparisonObserver::QueryResult(observer));
        self
    }

    /// Run the private preview with the product's native direct iPhone backend.
    /// The caller owns cancellation and receives the configured listener via `ready`.
    pub async fn serve(
        self,
        options: ServeOptions,
        config: PrivateOAuthPreviewConfig,
        startup_deadline: Instant,
        shutdown: CancellationToken,
        ready: oneshot::Sender<SocketAddr>,
    ) -> io::Result<()> {
        config.validate()?;
        ensure_start_allowed(startup_deadline, &shutdown)?;
        let backend = DirectIphoneBackend::open(&options).map_err(|_| unavailable())?;
        self.serve_with_backend(backend, config, startup_deadline, shutdown, ready)
            .await
    }

    async fn serve_with_backend<C: CredentialStore + 'static>(
        self,
        backend: DirectIphoneBackend<C>,
        config: PrivateOAuthPreviewConfig,
        startup_deadline: Instant,
        shutdown: CancellationToken,
        ready: oneshot::Sender<SocketAddr>,
    ) -> io::Result<()> {
        let application = Arc::new(HealthMdApplication::new(
            Arc::new(backend),
            SurfaceProfile::RemoteReadOnly,
        ));
        self.supervise(application, config, startup_deadline, shutdown, ready)
            .await
    }

    #[cfg(unix)]
    async fn supervise(
        self,
        application: Arc<HealthMdApplication>,
        config: PrivateOAuthPreviewConfig,
        deadline: Instant,
        shutdown: CancellationToken,
        ready: oneshot::Sender<SocketAddr>,
    ) -> io::Result<()> {
        let (mut child, input, output) = self
            .runner
            .start(deadline, &shutdown)
            .await
            .map_err(|_| unavailable())?;
        supervise_private_oauth_preview_with_observer(
            (&mut child, input, output),
            application,
            config,
            deadline,
            shutdown,
            ready,
            self.observer,
        )
        .await
    }

    #[cfg(windows)]
    async fn supervise(
        self,
        application: Arc<HealthMdApplication>,
        config: PrivateOAuthPreviewConfig,
        deadline: Instant,
        shutdown: CancellationToken,
        ready: oneshot::Sender<SocketAddr>,
    ) -> io::Result<()> {
        // The task owns the helper and verified file handles even if its caller
        // drops the serve future. Dropping that future signals normal shutdown.
        let shutdown = shutdown.child_token();
        let _cancel_on_drop = shutdown.clone().drop_guard();
        tokio::spawn(async move {
            let ((mut child, input, output), slot) = self
                .runner
                .start(deadline, &shutdown)
                .await
                .map_err(|_| unavailable())?;
            let outcome = supervise_private_oauth_preview_with_observer(
                (&mut child, input, output),
                application,
                config,
                deadline,
                shutdown,
                ready,
                self.observer,
            )
            .await;
            child.wait().await.map_err(|_| unavailable())?;
            drop(slot);
            outcome
        })
        .await
        .map_err(|_| unavailable())?
    }
}

fn ensure_start_allowed(deadline: Instant, shutdown: &CancellationToken) -> io::Result<()> {
    if shutdown.is_cancelled() {
        return Err(io::ErrorKind::Interrupted.into());
    }
    if Instant::now() >= deadline {
        return Err(io::ErrorKind::TimedOut.into());
    }
    Ok(())
}

fn unavailable() -> io::Error {
    io::Error::other("private OAuth preview unavailable")
}

#[cfg(test)]
mod tests;
