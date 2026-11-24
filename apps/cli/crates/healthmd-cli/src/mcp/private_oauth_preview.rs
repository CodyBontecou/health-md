//! Explicit coexistence path. The public MCP selector continues to use native HTTP.

use std::{io, net::SocketAddr, path::Path, sync::Arc};

use healthmd_client::{credentials::CredentialStore, direct::PrivateOAuthPreviewRunner};
use healthmd_mcp::{
    HealthMdApplication, SurfaceProfile,
    transport::private_oauth_preview::supervise_private_oauth_preview,
};
use tokio::{sync::oneshot, time::Instant};
use tokio_util::sync::CancellationToken;

use super::{ServeOptions, direct_backend::DirectIphoneBackend};

pub use healthmd_mcp::transport::private_oauth_preview::PrivateOAuthPreviewConfig;

/// Explicit permission to run a particular installer-sealed private preview.
pub struct PrivateOAuthPreview(PrivateOAuthPreviewRunner);

impl PrivateOAuthPreview {
    /// Select the fixed preview from a bundle and an independently supplied manifest pin.
    pub fn from_installed_bundle(path: &Path, manifest_sha256: &str) -> io::Result<Self> {
        PrivateOAuthPreviewRunner::from_installed_bundle(path, manifest_sha256)
            .map(Self)
            .map_err(|_| unavailable())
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
        let child = self
            .0
            .start(startup_deadline, &shutdown)
            .await
            .map_err(|_| unavailable())?;
        supervise_private_oauth_preview(
            child,
            application,
            config,
            startup_deadline,
            shutdown,
            ready,
        )
        .await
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
