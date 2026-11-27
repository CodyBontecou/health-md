//! Build-only admission for pinned synthetic native stdio exchanges.

use std::path::Path;
#[cfg(unix)]
use std::{fs, os::unix::fs::MetadataExt as _};

use healthmd_cli::{
    mcp::{self, FrozenQueryResult, ServeError, ServeOptions},
    mcp_export_shadow::ResultComparison,
};
#[cfg(unix)]
use healthmd_client::direct::PrivateAgentDataRunner;
#[cfg(windows)]
use healthmd_client::direct::{
    PrivateExportResultRunner, WindowsSettledResultFixture, WindowsSettledResultRole,
};
use healthmd_client::storage::StorageLayout;
#[cfg(unix)]
use healthmd_protocol::transfer::sha256_hex;
use tokio::sync::mpsc;

include!(env!("HEALTHMD_INSTALLED_MCP_QUERY_RESULT_SHADOW_CONFIG"));

#[cfg(unix)]
pub(super) async fn serve(options: ServeOptions, read_only: bool) -> Result<(), ServeError> {
    let source = options.device_id;
    let configure = |client| super::configure_direct_query_client(client, source);
    if !admit(read_only) {
        #[cfg(feature = "private-mcp-encrypted-fixture")]
        return Err(ServeError);
        #[cfg(not(feature = "private-mcp-encrypted-fixture"))]
        return mcp::serve_with_client_setup(options, read_only, configure).await;
    }
    let installation = query_installation();
    #[cfg(not(feature = "private-mcp-encrypted-fixture"))]
    let Some(installation) = installation else {
        return mcp::serve_with_client_setup(options, read_only, configure).await;
    };
    #[cfg(feature = "private-mcp-encrypted-fixture")]
    let client = healthmd_client::direct::DirectClient::with_credentials(
        StorageLayout {
            root: Path::new(QUALIFICATION_STORE_ROOT).to_owned(),
        },
        SyntheticTrust::new()?,
    )
    .map_err(|_| ServeError)?;
    let (report, mut outcomes) = mpsc::channel(1);
    let logger = tokio::spawn(async move {
        while let Some(outcome) = outcomes.recv().await {
            if let Some(status) = comparison_status(outcome) {
                eprintln!("healthmd MCP query result shadow: {status}");
            }
        }
    });
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        feature = "private-mcp-encrypted-fixture",
        healthmd_installed_mcp_query_plan_fixture
    ))]
    let (planner, plan_log) = fixture_planner();
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        feature = "private-mcp-encrypted-fixture",
        not(healthmd_installed_mcp_query_plan_fixture)
    ))]
    let planner = None;
    #[cfg(not(feature = "private-mcp-encrypted-fixture"))]
    let result = mcp::serve_with_frozen_query_result_comparisons(
        options,
        read_only,
        installation,
        WITNESSES,
        report,
        configure,
    )
    .await;
    #[cfg(feature = "private-mcp-encrypted-fixture")]
    let result = mcp::serve_with_encrypted_query_fixture(
        options,
        read_only,
        configure(client),
        installation,
        planner,
        WITNESSES,
        report,
    )
    .await;
    let _ = logger.await;
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        feature = "private-mcp-encrypted-fixture",
        healthmd_installed_mcp_query_plan_fixture
    ))]
    if let Some(log) = plan_log {
        let _ = log.await;
    }
    result
}

#[cfg(unix)]
#[allow(unexpected_cfgs)]
fn query_installation() -> Option<PrivateAgentDataRunner> {
    #[cfg(healthmd_installed_direct_v3_query_preview_slot)]
    return PrivateAgentDataRunner::from_preview_slot(
        super::installed_direct_export_invocation_shadow::query_preview_slot()?,
    ).ok();
    #[cfg(not(healthmd_installed_direct_v3_query_preview_slot))]
    PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST).ok()
}

#[cfg(windows)]
pub(super) async fn serve(options: ServeOptions, read_only: bool) -> Result<(), ServeError> {
    let (fixture, installation) = windows_fixture(read_only).ok_or(ServeError)?;
    let client = healthmd_client::direct::DirectClient::with_credentials(
        StorageLayout {
            root: Path::new(QUALIFICATION_STORE_ROOT).to_owned(),
        },
        NoCredentials,
    )
    .map_err(|_| ServeError)?;
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        feature = "private-direct-query-planner",
        healthmd_installed_mcp_query_plan_fixture
    ))]
    let (planner, mut plan_outcomes) = {
        let (report, outcomes) = mpsc::channel(1);
        let planner = (!PLAN_WITNESSES.is_empty()).then(|| {
            mcp::FrozenQueryPlanner::new(installation.clone(), PLAN_WITNESSES, report)
        });
        (planner, outcomes)
    };
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        feature = "private-direct-query-planner",
        not(healthmd_installed_mcp_query_plan_fixture)
    ))]
    let planner = None;
    let (report, mut outcomes) = mpsc::channel(1);
    let log = async {
        while let Some(outcome) = outcomes.recv().await {
            if let Some(status) = comparison_status(outcome) {
                // The fixture reports one result per process outside the MCP streams.
                fixture.report(WindowsSettledResultRole::McpQuery, status);
            }
        }
    };
    let log_plan = async {
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            feature = "private-direct-query-planner",
            healthmd_installed_mcp_query_plan_fixture
        ))]
        while let Some(used) = plan_outcomes.recv().await {
            fixture.report(
                WindowsSettledResultRole::McpQueryPlan,
                if used { "match" } else { "unavailable" },
            );
        }
    };
    let (result, (), ()) = tokio::join!(
        mcp::serve_with_windows_query_fixture(
            options,
            read_only,
            client,
            installation,
            #[cfg(feature = "private-direct-query-planner")]
            planner,
            WITNESSES,
            ADMITTED_FRAMES,
            report,
        ),
        log,
        log_plan,
    );
    result
}

#[cfg(windows)]
pub(super) fn fixture_invocation_allowed() -> bool {
    windows_fixture(false).is_some() || windows_fixture(true).is_some()
}

#[cfg(windows)]
struct NoCredentials;

#[cfg(windows)]
#[async_trait::async_trait]
impl healthmd_client::credentials::CredentialStore for NoCredentials {
    async fn get(
        &self,
        _: &str,
    ) -> Result<Option<secrecy::SecretString>, healthmd_client::ClientError> {
        Err(no_credentials())
    }

    async fn set(
        &self,
        _: &str,
        _: secrecy::SecretString,
    ) -> Result<(), healthmd_client::ClientError> {
        Err(no_credentials())
    }

    async fn delete(&self, _: &str) -> Result<(), healthmd_client::ClientError> {
        Err(no_credentials())
    }
}

#[cfg(windows)]
fn no_credentials() -> healthmd_client::ClientError {
    healthmd_client::ClientError::CredentialStore(
        "Synthetic Windows MCP fixture denies credential access".into(),
    )
}

#[cfg(windows)]
fn windows_fixture(
    read_only: bool,
) -> Option<(WindowsSettledResultFixture, PrivateExportResultRunner)> {
    let root = Path::new(QUALIFICATION_STORE_ROOT);
    if WITNESSES.is_empty()
        || ADMITTED_FRAMES.is_empty()
        || !admit_invocation(read_only)
        || std::env::var_os("HEALTHMD_NO_WAKE").as_deref() != Some("1".as_ref())
        || StorageLayout::discover().ok()?.root != root
    {
        return None;
    }
    let fixture = WindowsSettledResultFixture::open(
        root,
        Path::new(RESULT_REPORT_ROOT),
        QUALIFICATION_IDENTITY_SHA256,
    )
    .ok()?;
    let installation = PrivateExportResultRunner::from_installed_slot(
        Path::new(BUNDLE_ROOT),
        ARCHIVE_DIGEST,
        MANIFEST_DIGEST,
    )
    .ok()?;
    Some((fixture, installation))
}

fn comparison_status(outcome: ResultComparison) -> Option<&'static str> {
    match outcome {
        ResultComparison::Match => Some("match"),
        ResultComparison::Mismatch => Some("mismatch"),
        ResultComparison::Unavailable => Some("unavailable"),
        ResultComparison::Skipped => None,
    }
}

#[allow(unexpected_cfgs)]
#[cfg(all(
    unix,
    feature = "private-mcp-encrypted-fixture",
    healthmd_installed_mcp_query_plan_fixture
))]
fn fixture_planner() -> (
    Option<mcp::FrozenQueryPlanner>,
    Option<tokio::task::JoinHandle<()>>,
) {
    if PLAN_WITNESSES.is_empty() {
        return (None, None);
    }
    let Some(installation) = query_installation() else {
        return (None, None);
    };
    let (report, mut outcomes) = mpsc::channel(4);
    let logger = tokio::spawn(async move {
        while let Some(used) = outcomes.recv().await {
            eprintln!(
                "healthmd MCP query plan: {}",
                if used { "used" } else { "native fallback" }
            );
        }
    });
    (
        Some(mcp::FrozenQueryPlanner::new(
            installation,
            PLAN_WITNESSES,
            report,
        )),
        Some(logger),
    )
}

fn admit_invocation(read_only: bool) -> bool {
    let expected = if read_only {
        READ_ONLY_ARGV
    } else {
        DIRECT_ARGV
    };
    std::env::args_os().skip(1).eq(expected.iter().copied())
        && std::env::var_os("HEALTHMD_WAKE_TIMEOUT").as_deref() == Some("0".as_ref())
}

#[cfg(unix)]
fn admit(read_only: bool) -> bool {
    admit_invocation(read_only) && qualification_store()
}

#[cfg(all(unix, feature = "private-mcp-encrypted-fixture"))]
pub(super) fn fixture_invocation_allowed() -> bool {
    admit(false) || admit(true)
}

#[cfg(all(unix, feature = "private-mcp-encrypted-fixture"))]
struct SyntheticTrust {
    pinned: healthmd_client::trust::TrustState,
    current: std::sync::Mutex<secrecy::SecretString>,
}

#[cfg(all(unix, feature = "private-mcp-encrypted-fixture"))]
impl SyntheticTrust {
    fn new() -> Result<Self, ServeError> {
        let pinned = serde_json::from_str(QUALIFICATION_TRUST).map_err(|_| ServeError)?;
        Ok(Self {
            pinned,
            current: std::sync::Mutex::new(secrecy::SecretString::from(
                QUALIFICATION_TRUST.to_owned(),
            )),
        })
    }
}

#[cfg(all(unix, feature = "private-mcp-encrypted-fixture"))]
fn synthetic_trust_error() -> healthmd_client::ClientError {
    healthmd_client::ClientError::CredentialStore(
        "Synthetic trust changed outside the pinned peer".into(),
    )
}

#[cfg(all(unix, feature = "private-mcp-encrypted-fixture"))]
#[async_trait::async_trait]
impl healthmd_client::credentials::CredentialStore for SyntheticTrust {
    async fn get(
        &self,
        account: &str,
    ) -> Result<Option<secrecy::SecretString>, healthmd_client::ClientError> {
        if account != "trust-state-v1" {
            return Ok(None);
        }
        Ok(Some(
            self.current
                .lock()
                .map_err(|_| synthetic_trust_error())?
                .clone(),
        ))
    }

    async fn set(
        &self,
        account: &str,
        value: secrecy::SecretString,
    ) -> Result<(), healthmd_client::ClientError> {
        use secrecy::ExposeSecret as _;

        let mut candidate: healthmd_client::trust::TrustState =
            serde_json::from_str(value.expose_secret()).map_err(|_| synthetic_trust_error())?;
        // Native reconnect persists its observation time before acknowledging the peer.
        for peer in &mut candidate.trusted_clients {
            if let Some(pinned) = self.pinned.client(peer.installation_id.0) {
                peer.last_connected_at = pinned.last_connected_at;
            }
        }
        if account != "trust-state-v1" || candidate != self.pinned {
            return Err(synthetic_trust_error());
        }
        *self.current.lock().map_err(|_| synthetic_trust_error())? = value;
        Ok(())
    }

    async fn delete(&self, _: &str) -> Result<(), healthmd_client::ClientError> {
        Err(synthetic_trust_error())
    }
}

#[cfg(unix)]
fn qualification_store() -> bool {
    let root = Path::new(QUALIFICATION_STORE_ROOT);
    if !StorageLayout::discover().is_ok_and(|layout| layout.root == root)
        || !root.canonicalize().is_ok_and(|path| path == root)
        || !root
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_dir() && metadata.mode() & 0o077 == 0)
    {
        return false;
    }
    let identity = root.join("identity.json");
    identity
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.nlink() == 1 && metadata.len() <= 4096)
        && fs::read(identity).is_ok_and(|bytes| sha256_hex(&bytes) == QUALIFICATION_IDENTITY_SHA256)
}
