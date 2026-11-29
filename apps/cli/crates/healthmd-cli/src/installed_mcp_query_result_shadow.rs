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
#[allow(unexpected_cfgs)]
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
        healthmd_cli::synthetic_query_trust::SyntheticTrust::new(QUALIFICATION_TRUST)
            .map_err(|_| ServeError)?,
    )
    .map_err(|_| ServeError)?;
    #[cfg(all(
        feature = "private-mcp-encrypted-fixture",
        healthmd_installed_mcp_transport_proof_fixture
    ))]
    if read_only {
        #[cfg(healthmd_installed_mcp_transport_presentation_fixture)]
        let status = mcp::serve_with_transport_presentation_fixture(
            options,
            configure(client),
            installation,
            source_records_transcript(),
            source_records_presentation_pin(),
            cfg!(healthmd_installed_mcp_live_traversal_fixture),
        )
        .await?;
        #[cfg(all(
            not(healthmd_installed_mcp_transport_presentation_fixture),
            healthmd_installed_mcp_transport_publication_fixture
        ))]
        let serve = mcp::serve_with_transport_publication_fixture;
        #[cfg(not(any(
            healthmd_installed_mcp_transport_presentation_fixture,
            healthmd_installed_mcp_transport_publication_fixture
        )))]
        let serve = mcp::serve_with_transport_proof_fixture;
        #[cfg(not(healthmd_installed_mcp_transport_presentation_fixture))]
        let status = serve(options, configure(client), installation, source_records_transcript()).await?;
        let mode = if cfg!(all(
            healthmd_installed_mcp_transport_presentation_fixture,
            healthmd_installed_mcp_live_traversal_fixture,
        )) {
            "traversal"
        } else if cfg!(healthmd_installed_mcp_transport_presentation_fixture) {
            "presentation"
        } else if cfg!(healthmd_installed_mcp_transport_publication_fixture) {
            "publication"
        } else {
            "shadow"
        };
        eprintln!(
            "healthmd MCP transport proof {mode}: {}",
            comparison_status(status).unwrap_or("skipped")
        );
        return Ok(());
    }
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
#[allow(unexpected_cfgs)]
pub(super) async fn serve(options: ServeOptions, read_only: bool) -> Result<(), ServeError> {
    let (fixture, installation) = windows_fixture(read_only).ok_or(ServeError)?;
    let fixture = std::sync::Arc::new(std::sync::Mutex::new(fixture));
    let layout = StorageLayout {
        root: Path::new(QUALIFICATION_STORE_ROOT).to_owned(),
    };
    #[cfg(all(feature = "private-mcp-encrypted-fixture", healthmd_installed_mcp_query_encrypted_windows_fixture))]
    let client = {
        use healthmd_cli::synthetic_query_trust::SyntheticTrust;

        let expected = uuid::Uuid::parse_str(QUALIFICATION_QUERY_SOURCE).map_err(|_| ServeError)?;
        if options.device_id != Some(expected) || options.port != QUALIFICATION_QUERY_PORT {
            return Err(ServeError);
        }
        let trust = SyntheticTrust::new(QUALIFICATION_TRUST).map_err(|_| ServeError)?;
        if !trust.admits_only(expected) {
            return Err(ServeError);
        }
        healthmd_client::direct::DirectClient::with_credentials(layout, trust)
            .map_err(|_| ServeError)?
    };
    #[cfg(not(all(feature = "private-mcp-encrypted-fixture", healthmd_installed_mcp_query_encrypted_windows_fixture)))]
    let client = healthmd_client::direct::DirectClient::with_credentials(layout, NoCredentials)
        .map_err(|_| ServeError)?;
    #[cfg(all(
        feature = "private-mcp-encrypted-fixture",
        healthmd_installed_mcp_query_encrypted_windows_fixture,
        healthmd_installed_mcp_query_wire_fixture
    ))]
    let client = client.with_private_windows_v3_query(installation.clone(), fixture.clone());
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
            if let Some(status) = comparison_status(outcome)
                && let Ok(fixture) = fixture.lock()
            {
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
            if let Ok(fixture) = fixture.lock() {
                fixture.report(
                    WindowsSettledResultRole::McpQueryPlan,
                    if used { "match" } else { "unavailable" },
                );
            }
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

#[allow(unexpected_cfgs)]
#[cfg(all(
    windows,
    not(all(
        feature = "private-mcp-encrypted-fixture",
        healthmd_installed_mcp_query_encrypted_windows_fixture
    ))
))]
struct NoCredentials;

#[allow(unexpected_cfgs)]
#[cfg(all(
    windows,
    not(all(
        feature = "private-mcp-encrypted-fixture",
        healthmd_installed_mcp_query_encrypted_windows_fixture
    ))
))]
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

#[allow(unexpected_cfgs)]
#[cfg(all(
    windows,
    not(all(
        feature = "private-mcp-encrypted-fixture",
        healthmd_installed_mcp_query_encrypted_windows_fixture
    ))
))]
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
