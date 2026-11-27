#![forbid(unsafe_code)]

#[cfg(test)]
mod direct_denial_test_support;
mod guidance;
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    any(
        target_arch = "aarch64",
        all(
            target_arch = "x86_64",
            healthmd_installed_codex_setup_macos_x64_fixture
        )
    ),
    feature = "private-codex-setup-shadow",
    any(
        healthmd_installed_codex_setup_shadow,
        healthmd_installed_codex_paired_receipt_shadow
    )
))]
mod installed_codex_setup_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    any(
        target_arch = "aarch64",
        all(
            target_arch = "x86_64",
            healthmd_installed_codex_source_selection_macos_x64_fixture
        )
    ),
    feature = "private-codex-source-selection-shadow",
    healthmd_installed_codex_source_selection_shadow
))]
mod installed_codex_source_selection_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    any(
        target_arch = "aarch64",
        all(
            target_arch = "x86_64",
            healthmd_installed_oauth_discovery_macos_x64_fixture
        )
    ),
    feature = "private-oauth-discovery-shadow",
    healthmd_installed_oauth_discovery_shadow
))]
mod installed_oauth_discovery_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_os = "macos",
            target_arch = "x86_64",
            healthmd_installed_mcp_query_result_macos_x64_fixture,
            feature = "private-mcp-encrypted-fixture",
            healthmd_installed_mcp_query_plan_fixture
        ),
        all(
            target_os = "linux",
            target_env = "gnu",
            any(target_arch = "aarch64", target_arch = "x86_64"),
            feature = "private-mcp-encrypted-fixture",
            healthmd_installed_mcp_query_plan_fixture
        ),
        all(
            windows,
            target_arch = "x86_64",
            healthmd_installed_mcp_query_result_windows_fixture
        )
    ),
    feature = "private-mcp-export-result-shadow",
    healthmd_installed_mcp_query_result_shadow
))]
mod installed_mcp_query_result_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_os = "macos",
            target_arch = "x86_64",
            healthmd_installed_direct_export_invocation_macos_x64_fixture
        ),
        all(
            target_os = "linux",
            target_env = "gnu",
            any(target_arch = "aarch64", target_arch = "x86_64"),
            healthmd_installed_direct_export_invocation_linux_fixture
        ),
        all(
            windows,
            target_arch = "x86_64",
            healthmd_installed_direct_export_invocation_windows_fixture
        )
    ),
    feature = "private-direct-export-invocation-shadow",
    healthmd_installed_direct_export_invocation_shadow
))]
mod installed_direct_export_invocation_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    any(
        target_arch = "aarch64",
        all(
            target_arch = "x86_64",
            healthmd_installed_direct_resume_planner_macos_x64_fixture
        )
    ),
    feature = "private-direct-resume-planner",
    healthmd_installed_direct_resume_planner
))]
mod installed_direct_resume_planner;

#[allow(unexpected_cfgs)]
#[cfg(all(
    unix,
    any(
        all(
            feature = "private-direct-export-invocation-shadow",
            healthmd_installed_direct_export_invocation_shadow
        ),
        all(
            feature = "private-direct-resume-planner",
            healthmd_installed_direct_resume_planner
        )
    )
))]
fn report_scoped_note_comparison(matched: bool) {
    let outcome = if matched {
        "match"
    } else {
        "unavailable or mismatch"
    };
    eprintln!("healthmd Direct scoped-note stage shadow: {outcome}");
}

#[allow(unexpected_cfgs)]
#[cfg(all(
    unix,
    any(
        all(
            feature = "private-direct-export-invocation-shadow",
            healthmd_installed_direct_export_invocation_shadow
        ),
        all(
            feature = "private-direct-resume-planner",
            healthmd_installed_direct_resume_planner
        )
    )
))]
fn report_raw_prepublication(comparison: healthmd_client::direct::SyntheticRawSnapshotComparison) {
    use healthmd_client::direct::SyntheticRawSnapshotComparison;
    let outcome = match comparison {
        SyntheticRawSnapshotComparison::Matched => "match",
        SyntheticRawSnapshotComparison::Unavailable => "unavailable or mismatch",
    };
    let _ = writeln!(
        io::stderr().lock(),
        "healthmd Direct Android raw prepublication shadow: {outcome}"
    );
}
#[allow(unexpected_cfgs)]
#[cfg(all(
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_os = "macos",
            target_arch = "x86_64",
            healthmd_installed_direct_resume_result_macos_x64_fixture
        ),
        all(
            target_os = "linux",
            target_env = "gnu",
            any(target_arch = "aarch64", target_arch = "x86_64"),
            healthmd_installed_direct_resume_result_fixture
        ),
        all(
            windows,
            target_arch = "x86_64",
            healthmd_installed_direct_resume_result_fixture
        )
    ),
    feature = "private-direct-resume-planner",
    healthmd_installed_direct_resume_result_shadow
))]
mod installed_direct_resume_result_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_os = "macos",
            target_arch = "x86_64",
            healthmd_installed_direct_resume_result_macos_x64_fixture
        ),
        all(
            target_os = "linux",
            target_env = "gnu",
            any(target_arch = "aarch64", target_arch = "x86_64"),
            healthmd_installed_direct_resume_result_fixture
        ),
        all(
            windows,
            target_arch = "x86_64",
            healthmd_installed_direct_resume_result_fixture
        )
    ),
    feature = "private-direct-resume-planner",
    healthmd_installed_direct_resume_result_shadow
))]
type ResumeResultObservation = Option<installed_direct_resume_result_shadow::Observation>;
#[allow(unexpected_cfgs)]
#[cfg(not(all(
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_os = "macos",
            target_arch = "x86_64",
            healthmd_installed_direct_resume_result_macos_x64_fixture
        ),
        all(
            target_os = "linux",
            target_env = "gnu",
            any(target_arch = "aarch64", target_arch = "x86_64"),
            healthmd_installed_direct_resume_result_fixture
        ),
        all(
            windows,
            target_arch = "x86_64",
            healthmd_installed_direct_resume_result_fixture
        )
    ),
    feature = "private-direct-resume-planner",
    healthmd_installed_direct_resume_result_shadow
)))]
type ResumeResultObservation = ();
#[allow(unexpected_cfgs)]
#[cfg(all(
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_os = "macos",
            target_arch = "x86_64",
            healthmd_installed_direct_cancellation_macos_x64_fixture
        ),
        all(windows, target_arch = "x86_64", healthmd_installed_direct_cancellation_fixture)
    ),
    feature = "private-direct-cancellation-shadow",
    healthmd_installed_direct_cancellation_shadow
))]
mod installed_direct_cancellation_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    windows,
    target_arch = "x86_64",
    feature = "private-direct-cancellation-shadow",
    healthmd_installed_direct_cancellation_shadow,
    healthmd_installed_direct_cancellation_fixture
))]
type CancellationResultObservation = Option<installed_direct_cancellation_shadow::Comparison>;
#[allow(unexpected_cfgs)]
#[cfg(not(all(
    windows,
    target_arch = "x86_64",
    feature = "private-direct-cancellation-shadow",
    healthmd_installed_direct_cancellation_shadow,
    healthmd_installed_direct_cancellation_fixture
)))]
type CancellationResultObservation = ();
#[allow(unexpected_cfgs)]
#[cfg(all(
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_os = "macos",
            target_arch = "x86_64",
            healthmd_installed_direct_job_status_macos_x64_fixture
        ),
        all(
            target_os = "linux",
            target_env = "gnu",
            any(target_arch = "aarch64", target_arch = "x86_64"),
            healthmd_installed_direct_job_status_linux_fixture
        ),
        all(windows, target_arch = "x86_64", healthmd_installed_direct_job_status_windows_fixture)
    ),
    any(
        all(feature = "private-direct-v1-status-shadow", healthmd_installed_direct_v1_status_shadow),
        all(feature = "private-direct-v2-status-shadow", healthmd_installed_direct_v2_status_shadow)
    )
))]
mod installed_direct_job_status_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_os = "macos",
            target_arch = "x86_64",
            healthmd_installed_direct_source_status_fixture
        ),
        all(
            target_os = "linux",
            target_env = "gnu",
            any(target_arch = "aarch64", target_arch = "x86_64"),
            healthmd_installed_direct_source_status_fixture
        ),
        all(
            windows,
            target_arch = "x86_64",
            healthmd_installed_direct_source_status_fixture
        )
    ),
    feature = "private-direct-source-status-shadow",
    healthmd_installed_direct_source_status_shadow
))]
mod installed_direct_source_status_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(
            target_os = "macos",
            target_arch = "x86_64",
            healthmd_installed_direct_trust_result_macos_x64_fixture
        ),
        all(
            target_os = "linux",
            target_env = "gnu",
            any(target_arch = "aarch64", target_arch = "x86_64"),
            healthmd_installed_direct_trust_result_fixture
        ),
        all(
            windows,
            target_arch = "x86_64",
            healthmd_installed_direct_trust_result_fixture
        ),
    ),
    feature = "private-direct-trust-result-shadow",
    healthmd_installed_direct_trust_result_shadow
))]
mod installed_direct_trust_result_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    windows,
    target_arch = "x86_64",
    any(
        all(
            feature = "private-direct-trust-result-shadow",
            healthmd_installed_direct_trust_result_shadow,
            healthmd_installed_direct_trust_result_fixture
        ),
        all(
            feature = "private-direct-resume-planner",
            healthmd_installed_direct_resume_result_shadow,
            healthmd_installed_direct_resume_result_fixture
        ),
        all(
            feature = "private-direct-cancellation-shadow",
            healthmd_installed_direct_cancellation_shadow,
            healthmd_installed_direct_cancellation_fixture
        ),
        all(
            feature = "private-direct-source-status-shadow",
            healthmd_installed_direct_source_status_shadow,
            healthmd_installed_direct_source_status_fixture
        ),
        all(
            healthmd_installed_direct_job_status_windows_fixture,
            any(
                all(feature = "private-direct-v1-status-shadow", healthmd_installed_direct_v1_status_shadow),
                all(feature = "private-direct-v2-status-shadow", healthmd_installed_direct_v2_status_shadow)
            )
        )
    )
))]
mod installed_windows_result_comparison;
#[allow(unexpected_cfgs)]
#[cfg(any(
    all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_trust_result_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_trust_result_fixture
            ),
        ),
        feature = "private-direct-trust-result-shadow",
        healthmd_installed_direct_trust_result_shadow
    ),
    all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_resume_result_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_resume_result_fixture
            )
        ),
        feature = "private-direct-resume-planner",
        healthmd_installed_direct_resume_result_shadow
    ),
    all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_source_status_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_source_status_fixture
            )
        ),
        feature = "private-direct-source-status-shadow",
        healthmd_installed_direct_source_status_shadow
    ),
    all(
        any(
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_job_status_linux_fixture
            ),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_job_status_macos_x64_fixture
            )
        ),
        any(
            all(feature = "private-direct-v1-status-shadow", healthmd_installed_direct_v1_status_shadow),
            all(feature = "private-direct-v2-status-shadow", healthmd_installed_direct_v2_status_shadow)
        )
    )
))]
mod installed_result_comparison;
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    any(
        target_arch = "aarch64",
        all(
            target_arch = "x86_64",
            healthmd_installed_agent_data_macos_x64_fixture
        )
    ),
    healthmd_installed_agent_data_shadow
))]
mod installed_agent_data_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    any(
        target_arch = "aarch64",
        all(
            target_arch = "x86_64",
            healthmd_installed_agent_ingest_macos_x64_fixture
        )
    ),
    healthmd_installed_agent_ingest_shadow
))]
mod installed_agent_ingest_shadow;

#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    target_arch = "aarch64",
    any(
        healthmd_installed_schema_shadow,
        healthmd_installed_query_catalog_shadow,
        healthmd_installed_mcp_initialize_shadow,
        healthmd_installed_mcp_catalog_shadow,
        healthmd_installed_mcp_records_shadow,
        healthmd_installed_mcp_artifacts_shadow,
        healthmd_installed_mcp_read_chunks_shadow
    )
))]
mod installed_offline_schema_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    any(
        target_arch = "aarch64",
        all(
            target_arch = "x86_64",
            healthmd_installed_agent_data_macos_x64_fixture
        )
    ),
    healthmd_installed_agent_data_shadow,
    any(
        healthmd_installed_mcp_initialize_shadow,
        healthmd_installed_mcp_catalog_shadow,
        healthmd_installed_mcp_records_shadow,
        healthmd_installed_mcp_artifacts_shadow,
        healthmd_installed_mcp_read_chunks_shadow
    )
))]
compile_error!("Choose a separate private Agent Data shadow build.");
#[allow(unexpected_cfgs)]
#[cfg(all(target_os = "macos", healthmd_dev_schema_shadow))]
mod offline_schema_shadow;
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    healthmd_dev_schema_shadow,
    healthmd_installed_schema_shadow
))]
compile_error!("Choose one private offline schema shadow provider.");
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    healthmd_installed_query_catalog_shadow,
    any(healthmd_dev_schema_shadow, healthmd_installed_schema_shadow)
))]
compile_error!("Choose a separate private query catalog shadow build.");
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    target_arch = "aarch64",
    healthmd_installed_mcp_initialize_shadow,
    any(
        healthmd_dev_schema_shadow,
        healthmd_installed_schema_shadow,
        healthmd_installed_query_catalog_shadow
    )
))]
compile_error!("Choose a separate private MCP initialize shadow build.");
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    target_arch = "aarch64",
    healthmd_installed_mcp_catalog_shadow,
    any(
        healthmd_dev_schema_shadow,
        healthmd_installed_schema_shadow,
        healthmd_installed_query_catalog_shadow,
        healthmd_installed_mcp_initialize_shadow
    )
))]
compile_error!("Choose a separate private MCP catalog shadow build.");
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    target_arch = "aarch64",
    healthmd_installed_mcp_records_shadow,
    any(
        healthmd_dev_schema_shadow,
        healthmd_installed_schema_shadow,
        healthmd_installed_query_catalog_shadow,
        healthmd_installed_mcp_initialize_shadow,
        healthmd_installed_mcp_catalog_shadow
    )
))]
compile_error!("Choose a separate private MCP records shadow build.");
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    target_arch = "aarch64",
    healthmd_installed_mcp_artifacts_shadow,
    any(
        healthmd_dev_schema_shadow,
        healthmd_installed_schema_shadow,
        healthmd_installed_query_catalog_shadow,
        healthmd_installed_mcp_initialize_shadow,
        healthmd_installed_mcp_catalog_shadow,
        healthmd_installed_mcp_records_shadow
    )
))]
compile_error!("Choose a separate private MCP artifacts shadow build.");
#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    target_arch = "aarch64",
    healthmd_installed_mcp_read_chunks_shadow,
    any(
        healthmd_dev_schema_shadow,
        healthmd_installed_schema_shadow,
        healthmd_installed_query_catalog_shadow,
        healthmd_installed_mcp_initialize_shadow,
        healthmd_installed_mcp_catalog_shadow,
        healthmd_installed_mcp_records_shadow,
        healthmd_installed_mcp_artifacts_shadow
    )
))]
compile_error!("Choose a separate private MCP read-chunks shadow build.");
mod output;

use std::{
    fs,
    io::{self, IsTerminal as _, Write as _},
    path::{Path, PathBuf},
    process::ExitCode,
    time::Duration,
};

use chrono::{Duration as ChronoDuration, Local, SecondsFormat, Timelike as _, Utc};
use clap::{ArgGroup, Args, Parser, Subcommand, ValueEnum, error::ErrorKind};
use healthmd_cli::{
    mcp, onboarding,
    pairing::{LocalAddress, local_ipv4_addresses, pairing_link, preferred_pairing_address},
};
use healthmd_client::{
    ClientError,
    direct::{
        DEFAULT_WAKE_TIMEOUT_SECONDS, DirectClient, MAXIMUM_WAKE_TIMEOUT_SECONDS, SourceStatus,
        WakeWindow,
    },
    file_receiver::GeneratedDestination,
    job::{JobRecord, JobState},
};
use healthmd_operations::{
    DateOptions as OperationDateOptions, GeneratedFileExportInput, OperationInputError,
    SelectionDetail, SelectionOptions,
};
use healthmd_protocol::{
    encoding::SwiftUuid,
    models::{
        CanonicalSelection, DateSelection, DetailLevel, ExportRequest, ProfileReference,
        ResponseMode, SettingsPolicy,
    },
    v2,
    wire::RawProfile,
};
use qrcode::{QrCode, render::unicode};
use serde_json::{Value, json};
use std::net::SocketAddr;
#[cfg(feature = "oauth-resource-server")]
use url::Url;
use uuid::Uuid;

const WELCOME_TEXT: &str = concat!(
    "Health.md CLI ",
    env!("CARGO_PKG_VERSION"),
    "\n\n",
    "Secure, direct access to Health.md on your iPhone or Android device.\n\n",
    "Get started:\n",
    "  healthmd direct pair    Pair a mobile device\n",
    "  healthmd setup codex    Set up Codex and pair an iPhone\n",
    "  healthmd status         Check connection readiness\n\n",
    "Run `healthmd --help` to see all commands.\n",
);

#[derive(Debug, Parser)]
#[command(
    name = "healthmd",
    version,
    about = "Portable command-line access to Health.md",
    long_about = "Request health exports from an open, paired iOS or Android device running Health.md, or expose an explicitly configured local export store through a data-only MCP surface.",
    after_help = "TYPED HEALTH QUERIES:\n  CLI and MCP use the same fixed operation registry and canonical query service.\n  Inspect sleep arguments locally with `healthmd query healthmd_sleep_sessions`, then\n  rerun it with `--arguments <JSON>`. `healthmd extract` remains a different canonical\n  projection and is not the sleep-session query API.\n  Example dates shape:\n    {\"dates\":{\"type\":\"exact\",\"range\":{\"start_date\":\"2026-07-22\",\"end_date\":\"2026-07-28\"}}}\n\n  Inspect arguments and examples without contacting iPhone; add --json for full schemas:\n    healthmd query healthmd_sleep_sessions\n    healthmd query healthmd_metric_chart\n    healthmd mcp schema                # direct-operation catalog\n    healthmd mcp schema --data         # data-only artifact-store catalog"
)]
struct Cli {
    /// Direct transport. Use `manual-ip` for LAN or Tailscale; Nearby is legacy-only.
    #[arg(long, global = true, default_value = "manual-ip")]
    transport: Transport,

    /// Trusted mobile installation UUID from `healthmd direct devices`.
    /// Required only when more than one source is paired.
    #[arg(long, global = true)]
    device: Option<Uuid>,

    /// TCP listener port saved in the mobile app's Direct CLI settings.
    #[arg(long, global = true, default_value_t = healthmd_protocol::DEFAULT_MANUAL_IP_PORT)]
    port: u16,

    /// Always emit stable machine-readable JSON for structured command output.
    #[arg(long, global = true, conflicts_with = "human")]
    json: bool,

    /// Always emit readable terminal text, including when output is piped.
    #[arg(long, global = true, conflicts_with = "json")]
    human: bool,

    #[command(subcommand)]
    command: Command,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, ValueEnum)]
enum Transport {
    #[default]
    #[value(name = "manual-ip")]
    ManualIp,
    Nearby,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Inspect direct mobile readiness or a durable direct job.
    Status(StatusArgs),
    /// Request platform-native raw data or generated files from the mobile source.
    Export(ExportArgs),
    /// Request a scoped canonical health-data projection (currently iOS only).
    Extract(ExtractArgs),
    /// Run the same canonical typed operation exposed by local MCP.
    Query(QueryArgs),
    /// Resume an interrupted durable direct job.
    Resume(ResumeArgs),
    /// Request cancellation of a durable direct job.
    Cancel(JobArgs),
    /// Pair and manage direct mobile trust.
    Direct(DirectArgs),
    /// Import recognized export artifacts into a Health.md-owned local store.
    Data(DataArgs),
    /// Serve Health.md's fixed Model Context Protocol surface.
    Mcp(McpArgs),
    /// Configure a supported local AI host and pair the iPhone when needed.
    Setup(SetupArgs),
}

#[derive(Debug, Args)]
#[command(
    after_help = "DISCOVERY:\n  Run `healthmd data` without a subcommand to list local Agent Data store commands.\n  No file is read or written in discovery mode."
)]
struct DataArgs {
    #[command(subcommand)]
    command: Option<DataCommand>,
}

#[derive(Debug, Subcommand)]
enum DataCommand {
    /// Ingest recognized export artifacts into a Health.md-owned `SQLite` Agent Data database.
    Import(DataImportArgs),
    /// Validate and store one manifest-described artifact upload (ingestion protocol v1).
    Ingest(DataIngestArgs),
    /// Serve the self-hosted ingestion gateway for protocol v1 uploads on loopback.
    IngestServe(DataIngestServeArgs),
}

#[derive(Debug, Args)]
#[command(
    after_help = "EXAMPLES:\n  healthmd data import --database /absolute/private/agent-data.sqlite --directory /absolute/path/to/healthmd-exports\n\nThe import is idempotent and non-destructive: identical artifact bytes are never duplicated\nand no stored payload is deleted. Superseded artifacts stay recorded for user-controlled\nretention. Serve the database afterwards with `healthmd mcp serve-data --database ...`."
)]
struct DataImportArgs {
    /// Absolute path of the `SQLite` Agent Data database to create or extend. Must live outside
    /// the import directory.
    #[arg(long)]
    database: PathBuf,

    /// Absolute directory of immutable Health.md JSON or NDJSON exports to ingest.
    #[arg(long)]
    directory: PathBuf,
}

#[derive(Debug, Args)]
#[command(
    after_help = "EXAMPLES:\n  healthmd data ingest --database /absolute/private/agent-data.sqlite --manifest /absolute/upload/manifest.json --artifact /absolute/upload/day.json\n\nOne upload is one artifact described by one agent-data-ingest v1 manifest. The command prints\nthe health-free agent_ingest_response v1 receipt and exits 0 whenever the protocol completed,\neven for the four stable rejection codes (truncated, transient, checksum_invalid,\nmanifest_incomplete); inspect the outcome field. Promotion is atomic, idempotent by SHA-256,\nand never deletes stored revisions. A partial revision never displaces a complete one."
)]
struct DataIngestArgs {
    /// Absolute path of the `SQLite` Agent Data database to create or extend.
    #[arg(long)]
    database: PathBuf,

    /// Absolute path of an `agent-data-ingest` v1 manifest JSON file describing the upload.
    #[arg(long)]
    manifest: PathBuf,

    /// Absolute path of the exact artifact bytes referenced by the manifest.
    #[arg(long)]
    artifact: PathBuf,
}

#[derive(Debug, Args)]
#[command(
    after_help = "EXAMPLES:\n  healthmd data ingest-serve --database /absolute/private/agent-data.sqlite\n\nServe the self-hosted reference ingestion gateway on loopback. One POST /v1/ingest request\ncarries one newline-terminated agent-data-ingest v1 manifest line followed immediately by the\nexact artifact bytes (Content-Type: application/x-healthmd-agent-data-ingest, exact\nContent-Length, Connection: close). Every validated outcome answers HTTP 200 with the same\nhealth-free agent_ingest_response v1 receipt `data ingest` prints; an unfinalized partial\nupload is the retryable transient class for the gateway. The listener policy matches the data\nHTTP surface: loopback-only bind, loopback Host by default, Origin rejected until allowlisted,\nall validated before the database opens."
)]
struct DataIngestServeArgs {
    /// Absolute path of the `SQLite` Agent Data database to create or extend.
    #[arg(long)]
    database: PathBuf,

    /// Loopback address for the ingestion gateway listener.
    #[arg(long, default_value = "127.0.0.1:8791")]
    bind: SocketAddr,

    /// Accepted Host header. Repeat for a reverse-proxy hostname during local development.
    #[arg(long = "allowed-host")]
    allowed_hosts: Vec<String>,

    /// Accepted browser Origin. Repeat for each trusted browser-based client.
    #[arg(long = "allowed-origin")]
    allowed_origins: Vec<String>,
}

#[derive(Debug, Args)]
#[command(
    after_help = "DISCOVERY:\n  Run `healthmd mcp` without a subcommand to list available MCP commands. Add --json\n  for the machine contract. No listener is started in discovery mode."
)]
struct McpArgs {
    #[command(subcommand)]
    command: Option<McpCommand>,
}

#[derive(Debug, Subcommand)]
enum McpCommand {
    /// Serve the complete local JSON-RPC surface over stdio.
    Serve(McpServeArgs),
    /// Serve only readiness and typed-query tools over local stdio, without pairing or exports.
    ServeReadOnly(McpServeArgs),
    /// Serve authorized records from a read-only local Agent Data store backing.
    ServeData(Box<McpServeDataArgs>),
    /// Serve the read-only MCP surface over standard Streamable HTTP on loopback.
    #[cfg(feature = "streamable-http")]
    ServeHttp(Box<McpServeHttpArgs>),
    /// Inspect supported MCP tool inputs and examples without contacting iPhone.
    Schema(McpSchemaArgs),
}

#[derive(Debug, Args)]
#[command(
    after_help = "EXAMPLES:\n  healthmd mcp schema healthmd_sleep_sessions\n  healthmd mcp schema healthmd_metric_chart\n  healthmd mcp schema --data healthmd_data_catalog\n  healthmd mcp schema    # complete direct tool catalog\n  healthmd mcp schema --data    # complete Agent Data catalog"
)]
struct McpSchemaArgs {
    /// Fixed MCP tool name. Omit to print the complete catalog.
    tool: Option<String>,

    /// Inspect the separate data-only artifact-store surface.
    #[arg(long)]
    data: bool,
}

#[derive(Debug, Args)]
struct McpServeArgs {
    /// Default timeout for readiness and query operations.
    #[arg(long, default_value_t = 1_200)]
    timeout_seconds: u64,
}

/// Transport selection for the Agent Data MCP server. `stdio` is the default everywhere; the
/// Streamable HTTP value exists only in builds that compile the shared HTTP transport.
#[derive(Clone, Copy, Debug, Eq, PartialEq, ValueEnum)]
enum DataServeTransport {
    /// Newline-delimited JSON-RPC over standard input/output.
    Stdio,
    /// Streamable HTTP on a loopback listener (requires the `streamable-http` feature).
    #[cfg(feature = "streamable-http")]
    StreamableHttp,
}

#[derive(Debug, Args)]
#[command(group(
    ArgGroup::new("data_backing")
        .required(true)
        .multiple(false)
        .args(&["directory", "database", "object_store_url"]),
))]
struct McpServeDataArgs {
    /// Existing absolute directory containing immutable Health.md JSON or NDJSON exports.
    #[arg(long)]
    directory: Option<PathBuf>,

    /// Existing absolute `SQLite` Agent Data database created with `healthmd data import`.
    #[arg(long)]
    database: Option<PathBuf>,

    /// Bare endpoint URL of a read-only S3-compatible (Cloudflare R2) object store, e.g.
    /// `https://accountid.r2.cloudflarestorage.com`. `https://` is required for non-loopback
    /// hosts; `http://` is accepted only for loopback hosts (local testing). Credentials are
    /// read from `HEALTHMD_OBJECT_STORE_ACCESS_KEY_ID` and
    /// `HEALTHMD_OBJECT_STORE_SECRET_ACCESS_KEY` and never accepted as flags.
    #[arg(long = "object-store-url", id = "object_store_url")]
    object_store_url: Option<String>,

    /// Bucket name under the object store endpoint (path-style addressing).
    #[arg(long, requires = "object_store_url")]
    bucket: Option<String>,

    /// Optional key prefix inside the bucket whose layout mirrors an export directory.
    #[arg(long, requires = "object_store_url")]
    prefix: Option<String>,

    /// Absolute path to a version-1 Agent Data grant JSON file outside the backing store.
    #[arg(long)]
    grant: PathBuf,

    /// Optional absolute path for the rebuildable private index, outside the export directory.
    /// Applies to `--directory` and `--object-store-url` backing; enforced with `--database`
    /// in the dispatcher.
    #[arg(long)]
    index: Option<PathBuf>,

    /// MCP serving transport for the Agent Data server. `stdio` is the default and stays
    /// byte-identical; `streamable-http` serves the identical five-tool surface on a loopback
    /// listener. Named `--serve-transport` because the root global `--transport` selects the
    /// direct mobile connection (manual-ip/nearby) and clap requires unique long names.
    #[arg(
        long = "serve-transport",
        id = "serve_data_transport",
        value_enum,
        default_value_t = DataServeTransport::Stdio
    )]
    transport: DataServeTransport,

    /// Loopback address for the Streamable HTTP listener.
    #[cfg(feature = "streamable-http")]
    #[arg(long, default_value = "127.0.0.1:8787")]
    bind: SocketAddr,

    /// Accepted Host header. Repeat for a reverse-proxy hostname during local development.
    #[cfg(feature = "streamable-http")]
    #[arg(long = "allowed-host")]
    allowed_hosts: Vec<String>,

    /// Accepted browser Origin. Repeat for each trusted browser-based MCP client.
    #[cfg(feature = "streamable-http")]
    #[arg(long = "allowed-origin")]
    allowed_origins: Vec<String>,
}

#[cfg(feature = "streamable-http")]
#[derive(Debug, Args)]
struct McpServeHttpArgs {
    /// Loopback address for the Streamable HTTP listener.
    #[arg(long, default_value = "127.0.0.1:8787")]
    bind: SocketAddr,

    /// Accepted Host header. Repeat for a reverse-proxy hostname during local development.
    #[arg(long = "allowed-host")]
    allowed_hosts: Vec<String>,

    /// Accepted browser Origin. Repeat for each trusted browser-based MCP client.
    #[arg(long = "allowed-origin")]
    allowed_origins: Vec<String>,

    /// Canonical public MCP resource URL, including `/mcp`, for OAuth token audience binding.
    #[cfg(feature = "oauth-resource-server")]
    #[arg(long)]
    oauth_resource: Option<Url>,

    /// Exact OAuth authorization-server issuer URL.
    #[cfg(feature = "oauth-resource-server")]
    #[arg(long)]
    oauth_issuer: Option<Url>,

    /// HTTPS JSON Web Key Set endpoint for access-token verification.
    #[cfg(feature = "oauth-resource-server")]
    #[arg(long)]
    oauth_jwks_uri: Option<Url>,

    /// Default timeout for readiness and query operations.
    #[arg(long, default_value_t = 1_200)]
    timeout_seconds: u64,
}

#[derive(Debug, Args)]
#[command(
    after_help = "DISCOVERY:\n  Run `healthmd setup` without a subcommand to list supported host integrations\n  without changing any configuration."
)]
struct SetupArgs {
    #[command(subcommand)]
    command: Option<SetupCommand>,
}

#[derive(Debug, Subcommand)]
enum SetupCommand {
    /// Configure Codex to use this executable, then pair an iPhone if none is trusted.
    Codex(SetupCodexArgs),
}

#[derive(Debug, Args)]
#[command(
    after_help = "EXAMPLES:\n  healthmd setup codex\n  healthmd setup codex --skip-pairing\n\nThe generated MCP entry launches this same `healthmd mcp serve` executable identity so\nnative pairing credentials are not split across binaries. Existing unrelated Codex settings\nare preserved."
)]
struct SetupCodexArgs {
    /// Configure Codex without opening a pairing listener.
    #[arg(long)]
    skip_pairing: bool,

    /// Maximum seconds to wait for iPhone pairing (30 through 600).
    #[arg(long, default_value_t = 180)]
    pairing_timeout: u64,
}

#[derive(Debug, Args)]
#[command(
    after_help = "EXAMPLES:\n  healthmd status\n  healthmd status --job <JOB_UUID>\n\nWithout --job, Health.md checks the paired foreground mobile source. With --job, it\nreads durable local state and does not contact the device."
)]
struct StatusArgs {
    /// Read one durable local job by UUID instead of contacting the mobile source.
    #[arg(long)]
    job: Option<Uuid>,
}

#[derive(Debug, Args)]
#[command(
    long_about = "Export either a validated platform-native raw artifact or production-generated Health.md files. Every execution requires exactly one date selection. Raw mode requires --raw; generated-file mode requires an existing absolute --destination directory. Running `healthmd export` with an incomplete request returns local guidance and never contacts a device.",
    after_help = "MODES:\n  Raw artifact:\n    healthmd export --last 7 --raw --output week.json\n    healthmd export --all --raw --full-corpus --output corpus.json\n    Omit --output to stream validated JSON/NDJSON to stdout. --full-corpus requests\n    every public type supported by the source and authorized by the user; it cannot read\n    a platform-private database.\n\n  Generated files:\n    healthmd export --yesterday --destination <EXISTING_ABSOLUTE_DIRECTORY>\n    The mobile app's production exporters create files; the host validates and binds\n    the destination before transfer.\n\nDATE SELECTION (choose exactly one):\n  --yesterday | --last DAYS | --from YYYY-MM-DD --to YYYY-MM-DD | --all\n\nDISCOVERY:\n  Run `healthmd export` without a complete mode/date selection to receive structured\n  requirements, platform constraints, and argv examples without contacting a device."
)]
// These are independent Clap switches; validated operation state is normalized separately.
#[allow(clippy::struct_excessive_bools)]
struct ExportArgs {
    #[command(flatten)]
    dates: DateArgs,

    #[command(flatten)]
    raw_mode: RawExportModeArgs,

    /// Atomic output path for raw JSON/NDJSON. Omit to stream the validated artifact to stdout.
    #[arg(long)]
    output: Option<PathBuf>,

    /// Existing absolute destination directory for generated files.
    #[arg(long)]
    destination: Option<PathBuf>,

    /// Use the paired mobile source's saved export settings.
    #[arg(long, visible_alias = "use-iphone-settings")]
    use_device_settings: bool,

    /// Export profile UUID to resolve on the iPhone for this request.
    /// Cannot combine with --use-iphone-settings or selectors.
    #[arg(long = "profile", value_name = "PROFILE_ID")]
    profile_id: Option<String>,

    /// Provider-native Android raw source. Defaults to Health Connect.
    #[arg(long, default_value = "health_connect")]
    provider: String,

    /// Physical format for Android raw snapshots.
    #[arg(long, value_enum, default_value = "ndjson")]
    raw_format: RawArtifactFormat,

    /// Accept a validated partial result without a failure exit status.
    #[arg(long)]
    allow_partial: bool,

    /// Maximum seconds to wait for export preparation and transfer (5 through 900).
    #[arg(long, default_value_t = 300)]
    timeout: u64,

    #[command(flatten)]
    wake: WakeArgs,

    #[command(flatten)]
    selection: SelectionArgs,
}

/// The raw-output scope is independent of saved settings and partial-result acceptance.
#[derive(Debug, Args)]
#[group(multiple = true)]
struct RawExportModeArgs {
    /// Return the source platform's native validated raw artifact instead of generated files.
    #[arg(long)]
    raw: bool,

    /// Capture every public record type supported by the selected source and authorized by the
    /// user. This is lossless Apple Health JSON on iOS and all-authorized provider-native data on
    /// Android; it never means access to a platform-private database.
    #[arg(long, requires = "raw")]
    full_corpus: bool,
}

#[derive(Debug, Args)]
#[command(
    long_about = "Request a scoped canonical healthmd.health_data projection from a paired iOS source. Every execution requires exactly one date selection and at least one primary selector. This is distinct from typed sleep, workout, chart, and evidence queries.",
    after_help = "REQUIRED:\n  Date: --yesterday | --last DAYS | --from DATE --to DATE | --all\n  Scope: --metric ID | --category NAME | --object ALIAS | --all-metrics\n\nEXAMPLES:\n  healthmd extract --category Sleep --last 7 --output sleep.json\n  healthmd extract --metric workouts --last 14 --object workouts --detail lossless\n  healthmd extract --category Sleep --last 7 --format jsonl --output sleep.jsonl\n\nFor typed sleep questions, run `healthmd query healthmd_sleep_sessions` first to\ninspect its argument synopsis; add --json for the exact schema."
)]
struct ExtractArgs {
    #[command(flatten)]
    dates: DateArgs,

    #[command(flatten)]
    selection: SelectionArgs,

    /// Atomic output path. Omit to stream validated JSON to stdout.
    #[arg(long)]
    output: Option<PathBuf>,

    /// Accept a validated partial result without a failure exit status.
    #[arg(long)]
    allow_partial: bool,

    /// Maximum seconds to wait for export preparation and transfer (5 through 900).
    #[arg(long, default_value_t = 300)]
    timeout: u64,

    #[command(flatten)]
    wake: WakeArgs,

    /// Canonical output encoding. JSONL also emits a health-free receipt.
    #[arg(long, value_enum, default_value = "json")]
    format: ExtractionFormat,
}

#[derive(Debug, Args)]
#[command(
    long_about = "Run one fixed typed operation through the same registry and canonical evaluator used by MCP. Omit OPERATION to list all query operations. Supply OPERATION without --arguments to inspect its inputs and executable argv examples; add --json for the complete schema. Discovery never opens credentials or contacts iPhone.",
    after_help = "DISCOVERY:\n  healthmd query\n  healthmd query healthmd_sleep_sessions\n  healthmd mcp schema healthmd_sleep_sessions\n\nEXECUTION EXAMPLES:\n  healthmd query healthmd_sleep_sessions --arguments '{\"dates\":{\"type\":\"all_available\"},\"all_pages\":true}'\n  healthmd query healthmd_metric_chart --arguments '{\"dates\":{\"type\":\"exact\",\"range\":{\"start_date\":\"2026-07-01\",\"end_date\":\"2026-07-07\"}},\"metrics\":{\"type\":\"explicit\",\"metric_ids\":[\"sleep_total\"]}}'\n\nThe JSON examples above are illustrative. Resolve the user's actual dates before execution."
)]
struct QueryArgs {
    /// Fixed operation name. Omit it to list all typed query operations.
    operation: Option<String>,

    /// Exact JSON object accepted by the operation. Omit it to inspect that operation's schema.
    #[arg(long, value_name = "JSON")]
    arguments: Option<String>,

    /// Maximum seconds to wait for the foreground iPhone query (1 through 3600).
    #[arg(long, default_value_t = 1_200)]
    timeout: u64,

    #[command(flatten)]
    wake: WakeArgs,
}

#[derive(Clone, Copy, Debug, Args)]
struct WakeArgs {
    /// Seconds to wait for an unavailable paired phone to become active; 0 disables waiting.
    #[arg(long, default_value_t = DEFAULT_WAKE_TIMEOUT_SECONDS)]
    wake_timeout: u64,

    /// Skip the best-effort push-notification nudge for this command (RFC-0005 P2).
    #[arg(long)]
    no_wake: bool,
}

#[derive(Debug, Args)]
struct DateArgs {
    /// Select yesterday in this computer's local calendar.
    #[arg(long, conflicts_with_all = ["last", "from", "to", "all"])]
    yesterday: bool,

    /// Select the previous DAYS complete local-calendar days, ending yesterday.
    #[arg(long, value_name = "DAYS", conflicts_with_all = ["yesterday", "from", "to", "all"])]
    last: Option<u32>,

    /// Inclusive range start. Must be supplied with --to.
    #[arg(long, value_name = "YYYY-MM-DD", requires = "to", conflicts_with_all = ["yesterday", "last", "all"])]
    from: Option<String>,

    /// Inclusive range end. Must be supplied with --from and must not precede it.
    #[arg(long, value_name = "YYYY-MM-DD", requires = "from", conflicts_with_all = ["yesterday", "last", "all"])]
    to: Option<String>,

    /// Select the source's complete available date scope. This may produce a large job.
    #[arg(long, conflicts_with_all = ["yesterday", "last", "from", "to"])]
    all: bool,
}

#[derive(Debug, Args)]
struct SelectionArgs {
    /// Canonical metric ID. Repeat to select multiple metrics.
    #[arg(long = "metric", value_name = "METRIC_ID")]
    metrics: Vec<String>,

    /// Canonical category name. Repeat to select multiple categories.
    #[arg(long = "category", value_name = "CATEGORY")]
    categories: Vec<String>,

    /// Select all supported metrics; cannot combine with --metric or --category.
    #[arg(long, conflicts_with_all = ["metrics", "categories"])]
    all_metrics: bool,

    /// Summary values or lossless source-record detail.
    #[arg(long, value_enum, default_value = "summary")]
    detail: Detail,

    /// Canonical object alias or absolute JSON Pointer for extract (for example sleep or archive).
    #[arg(long = "object", value_name = "ALIAS")]
    objects: Vec<String>,

    /// RFC 6901 JSON Pointer to retain during extract. Repeat for multiple fields.
    #[arg(long = "field", value_name = "JSON_POINTER")]
    fields: Vec<String>,

    /// Canonical source ID. Repeat to select multiple sources.
    #[arg(long = "source", value_name = "SOURCE_ID")]
    sources: Vec<String>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, ValueEnum)]
enum Detail {
    #[default]
    Summary,
    Lossless,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, ValueEnum)]
enum ExtractionFormat {
    #[default]
    Json,
    Jsonl,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, ValueEnum)]
enum RawArtifactFormat {
    Json,
    #[default]
    Ndjson,
}

#[derive(Debug, Args)]
#[command(
    long_about = "Resume the exact immutable request and destination bound to an interrupted durable direct job. Omit JOB_ID to receive identifier and option guidance without contacting a device.",
    after_help = "EXAMPLES:\n  healthmd resume <JOB_UUID>\n  healthmd resume <JOB_UUID> --output resumed.json\n  healthmd status --job <JOB_UUID>\n\nResume never changes the saved peer, dates, selection, destination, or artifact format."
)]
struct ResumeArgs {
    /// Durable job UUID from an export receipt or `healthmd status --job`.
    job_id: Option<Uuid>,

    /// Atomic output path for a resumed raw/extract artifact.
    #[arg(long)]
    output: Option<PathBuf>,

    /// Output encoding when the immutable job type permits it.
    #[arg(long, value_enum)]
    format: Option<ExtractionFormat>,

    /// Accept a validated partial result without a failure exit status.
    #[arg(long)]
    allow_partial: bool,

    /// Maximum seconds to wait for resumed work (5 through 900).
    #[arg(long, default_value_t = 300)]
    timeout: u64,

    #[command(flatten)]
    wake: WakeArgs,
}

#[derive(Debug, Args)]
#[command(
    long_about = "Request explicit cancellation of one durable direct job. Omit JOB_ID to inspect the required identifier. Timeouts, disconnections, Ctrl-C, and process exit do not imply cancellation.",
    after_help = "EXAMPLE:\n  healthmd cancel <JOB_UUID>\n\nCancellation becomes terminal only after acknowledgement from the authenticated mobile source.\nUse `healthmd status --job <JOB_UUID>` to inspect pending acknowledgement."
)]
struct JobArgs {
    /// Durable job UUID from an export receipt or status response.
    job_id: Option<Uuid>,

    #[command(flatten)]
    wake: WakeArgs,
}

#[derive(Debug, Args)]
#[command(
    after_help = "DISCOVERY:\n  Run `healthmd direct` without a subcommand to list pairing and trust-management\n  commands. Add --json for the machine contract. No listener or mutation is started."
)]
struct DirectArgs {
    #[command(subcommand)]
    command: Option<DirectCommand>,
}

#[derive(Debug, Subcommand)]
enum DirectCommand {
    /// Pair this CLI installation with an open iOS or Android app.
    Pair(PairArgs),
    /// List this installation and locally trusted devices without network access.
    Devices,
    /// Remove local trust for one mobile source. Omit `DEVICE_ID` to inspect requirements.
    Unpair {
        /// Trusted installation UUID from `healthmd direct devices`.
        device_id: Option<Uuid>,
    },
    /// Explicitly discard all local direct trust after confirmation.
    ResetTrust {
        #[arg(long)]
        confirm: bool,
    },
}

#[derive(Debug, Args)]
#[command(
    long_about = "Open a bounded Manual IP listener and pair this CLI installation with one foreground Health.md mobile app. Current iOS and Android releases share one high-entropy 20-digit QR/code; a six-digit Apple-v1 code remains only for legacy compatibility. Generated codes and health-free progress are printed to stderr; the final structured result follows the global human/JSON output selection.",
    after_help = "EXAMPLE:\n  healthmd direct pair\n\nKeep the command running. In Health.md on iOS or Android, open Direct CLI Access and\nscan the universal QR (or enter its 20-digit code manually). A six-digit legacy Apple\ncode remains available for older iOS releases. Pairing trust is stored only in the\nplatform-native credential service."
)]
struct PairArgs {
    /// Override the generated six-digit legacy Apple-v1 pairing code.
    #[arg(long)]
    pairing_code: Option<String>,

    /// Deprecated compatibility override for the shared twenty-digit pairing code.
    #[arg(long, conflicts_with = "shared_pairing_code")]
    android_pairing_code: Option<String>,

    /// Override the shared twenty-digit iOS/Android pairing code encoded in the QR.
    #[arg(long, conflicts_with = "android_pairing_code")]
    shared_pairing_code: Option<String>,

    /// Seconds to keep the pairing listener open (10 through 600).
    #[arg(long, default_value_t = 120)]
    timeout: u64,
}

#[derive(Debug)]
struct CommandError {
    code: &'static str,
    message: String,
}

enum CommandOutput {
    Json(Value),
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(target_arch = "x86_64", healthmd_installed_agent_ingest_macos_x64_fixture)
        ),
        healthmd_installed_agent_ingest_shadow
    ))]
    ComparedAgentData(Value, installed_agent_ingest_shadow::PendingComparison),
    #[allow(unexpected_cfgs)]
    #[cfg(all(
    any(unix, all(windows, target_arch = "x86_64", feature = "private-mcp-encrypted-fixture")),
    feature = "private-direct-query-shadow",
    healthmd_installed_direct_v3_query_output
))]
    ComparedQuery(Value, Box<QueryOutputObservation>),
    Artifact {
        source: PathBuf,
        output: Option<PathBuf>,
    },
    JsonlArtifact {
        source: PathBuf,
        receipt: PathBuf,
        output: Option<PathBuf>,
    },
}

#[allow(unexpected_cfgs)]
#[cfg(all(
    any(unix, all(windows, target_arch = "x86_64", feature = "private-mcp-encrypted-fixture")),
    feature = "private-direct-query-shadow",
    healthmd_installed_direct_v3_query_output
))]
struct QueryOutputObservation {
    runner: healthmd_cli::mcp_export_shadow::ExportResultInstallation,
    #[cfg(windows)]
    store: std::sync::Arc<std::sync::Mutex<healthmd_client::direct::WindowsSettledResultFixture>>,
    argv: Vec<String>,
    capture: healthmd_cli::query_shadow::CapturedQuery,
}

struct CommandSuccess {
    output: CommandOutput,
    exit_code: u8,
}

impl CommandSuccess {
    const fn json(value: Value) -> Self {
        Self {
            output: CommandOutput::Json(value),
            exit_code: 0,
        }
    }

    #[allow(unexpected_cfgs)]
    #[cfg(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(target_arch = "x86_64", healthmd_installed_agent_ingest_macos_x64_fixture)
        ),
        healthmd_installed_agent_ingest_shadow
    ))]
    fn agent_data(
        (value, pending): (Value, Option<installed_agent_ingest_shadow::PendingComparison>),
    ) -> Self {
        match pending {
            Some(pending) => Self {
                output: CommandOutput::ComparedAgentData(value, pending),
                exit_code: 0,
            },
            None => Self::json(value),
        }
    }
}

#[allow(unexpected_cfgs)]
#[cfg(all(
    target_os = "macos",
    any(
        healthmd_dev_schema_shadow,
        all(target_arch = "aarch64", healthmd_installed_schema_shadow)
    )
))]
fn offline_schema_shadow_eligible(
    argv: &[std::ffi::OsString],
    options: &McpSchemaArgs,
    mode: output::OutputMode,
    terminal: bool,
) -> bool {
    const SELECTOR: [&str; 5] = ["--json", "mcp", "schema", "--data", "healthmd_data_catalog"];
    !terminal
        && mode == output::OutputMode::Json
        && options.data
        && options.tool.as_deref() == Some(SELECTOR[4])
        && argv.len() == SELECTOR.len()
        && argv
            .iter()
            .zip(SELECTOR)
            .all(|(word, expected)| word.as_os_str() == std::ffi::OsStr::new(expected))
}

#[allow(unexpected_cfgs)]
#[cfg(any(
    test,
    all(
        target_os = "macos",
        target_arch = "aarch64",
        healthmd_installed_query_catalog_shadow
    )
))]
fn offline_query_catalog_shadow_eligible(
    argv: &[std::ffi::OsString],
    cli: &Cli,
    mode: output::OutputMode,
    terminal: bool,
) -> bool {
    const SELECTOR: [&str; 2] = ["--json", "query"];
    !terminal
        && mode == output::OutputMode::Json
        && matches!(&cli.command, Command::Query(options) if options.operation.is_none() && options.arguments.is_none())
        && argv.len() == SELECTOR.len()
        && argv
            .iter()
            .zip(SELECTOR)
            .all(|(word, expected)| word.as_os_str() == std::ffi::OsStr::new(expected))
}

fn main() -> ExitCode {
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        windows, target_arch = "x86_64",
        feature = "private-direct-export-invocation-shadow",
        feature = "private-direct-query-shadow",
        feature = "private-mcp-encrypted-fixture",
        healthmd_installed_direct_export_invocation_shadow,
        healthmd_installed_direct_export_invocation_windows_fixture,
        healthmd_installed_direct_v3_query_output
    ))]
    if !installed_direct_export_invocation_shadow::windows_query_output_allowed() {
        eprintln!("healthmd: synthetic Windows Direct query fixture refused");
        return ExitCode::from(1);
    }
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        windows,
        target_arch = "x86_64",
        feature = "private-mcp-export-result-shadow",
        healthmd_installed_mcp_query_result_shadow,
        healthmd_installed_mcp_query_result_windows_fixture
    ))]
    if !installed_mcp_query_result_shadow::fixture_invocation_allowed() {
        eprintln!("healthmd: synthetic Windows MCP stdio fixture refused");
        return ExitCode::from(1);
    }
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", any(target_arch = "aarch64", target_arch = "x86_64")),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64")
            ),
            all(windows, target_arch = "x86_64")
        ),
        feature = "private-direct-source-status-shadow",
        healthmd_installed_direct_source_status_shadow,
        healthmd_installed_direct_source_status_fixture
    ))]
    if !installed_direct_source_status_shadow::fixture_invocation_allowed() {
        eprintln!("healthmd: synthetic status fixture configuration refused");
        return ExitCode::from(1);
    }
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_mcp_query_result_macos_x64_fixture,
                feature = "private-mcp-encrypted-fixture",
                healthmd_installed_mcp_query_plan_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_mcp_query_plan_fixture
            )
        ),
        feature = "private-mcp-encrypted-fixture",
        healthmd_installed_mcp_query_result_shadow
    ))]
    if !installed_mcp_query_result_shadow::fixture_invocation_allowed() {
        eprintln!("healthmd: synthetic MCP fixture configuration refused");
        return ExitCode::from(1);
    }
    std::panic::set_hook(Box::new(|_| {
        eprintln!(
            "healthmd: internal error; no reliable result was produced. Preserve any durable job ID, run `healthmd status --job <JOB_UUID>` when applicable, and retry with the same installed version."
        );
    }));
    if let Some(exit_code) = healthmd_client::credentials::run_credential_helper_if_requested() {
        return ExitCode::from(exit_code);
    }
    let raw_arguments = std::env::args_os().collect::<Vec<_>>();
    if raw_arguments.len() == 1 {
        return if write_text_stdout(WELCOME_TEXT).is_ok() {
            ExitCode::SUCCESS
        } else {
            ExitCode::from(1)
        };
    }
    #[cfg(debug_assertions)]
    if raw_arguments.len() == 2
        && raw_arguments[1].as_os_str() == "__credential-supervision-probe-v1"
    {
        let Ok(runtime) = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
        else {
            return ExitCode::from(1);
        };
        let exit_code = if runtime
            .block_on(healthmd_client::credentials::OsCredentialStore::supervision_probe())
            .is_ok()
        {
            ExitCode::SUCCESS
        } else {
            ExitCode::from(1)
        };
        runtime.shutdown_timeout(Duration::from_secs(2));
        return exit_code;
    }
    let output_mode = requested_output_mode(&raw_arguments);
    let cli = match Cli::try_parse_from(raw_arguments.clone()) {
        Ok(cli) => cli,
        Err(error)
            if matches!(
                error.kind(),
                ErrorKind::DisplayHelp
                    | ErrorKind::DisplayHelpOnMissingArgumentOrSubcommand
                    | ErrorKind::DisplayVersion
            ) =>
        {
            return if write_text_stdout(&error.to_string()).is_ok() {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(1)
            };
        }
        Err(error) => {
            let value = guidance::parser_error(&error, &raw_arguments[1..]);
            let _ = write_value_stdout(&value, output_mode);
            return ExitCode::from(2);
        }
    };
    let output_mode = output::OutputMode::resolve(cli.json, cli.human, io::stdout().is_terminal());
    let error_context = guidance::ErrorContext::from_cli(&cli);
    if let Some(value) = incomplete_command_guidance(&cli) {
        if write_value_stdout(&value, output_mode).is_err() {
            return ExitCode::from(1);
        }
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            target_os = "macos",
            target_arch = "aarch64",
            healthmd_installed_query_catalog_shadow
        ))]
        if offline_query_catalog_shadow_eligible(
            &raw_arguments[1..],
            &cli,
            output_mode,
            io::stdout().is_terminal(),
        ) {
            installed_offline_schema_shadow::observe(&value);
        }
        return ExitCode::SUCCESS;
    }
    if let Command::Mcp(McpArgs {
        command: Some(McpCommand::Schema(options)),
    }) = &cli.command
    {
        return match mcp_schema(options) {
            Ok(value) if write_value_stdout(&value, output_mode).is_ok() => {
                #[allow(unexpected_cfgs)]
                #[cfg(all(
                    target_os = "macos",
                    any(
                        healthmd_dev_schema_shadow,
                        all(target_arch = "aarch64", healthmd_installed_schema_shadow)
                    )
                ))]
                if offline_schema_shadow_eligible(
                    &raw_arguments[1..],
                    options,
                    output_mode,
                    io::stdout().is_terminal(),
                ) {
                    #[allow(unexpected_cfgs)]
                    #[cfg(all(target_os = "macos", healthmd_dev_schema_shadow))]
                    offline_schema_shadow::observe(&value);
                    #[allow(unexpected_cfgs)]
                    #[cfg(all(
                        target_os = "macos",
                        target_arch = "aarch64",
                        healthmd_installed_schema_shadow
                    ))]
                    installed_offline_schema_shadow::observe(&value);
                }
                ExitCode::SUCCESS
            }
            Ok(_) => ExitCode::from(1),
            Err(error) => {
                let value = guidance::command_error(&error, &error_context);
                let _ = write_value_stdout(&value, output_mode);
                ExitCode::from(1)
            }
        };
    }
    let Ok(runtime) = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    else {
        let error = CommandError {
            code: "runtime_unavailable",
            message: "The local asynchronous runtime could not start; no command was executed."
                .into(),
        };
        let value = guidance::command_error(&error, &error_context);
        let _ = write_value_stdout(&value, output_mode);
        return ExitCode::from(1);
    };
    let exit_code = runtime.block_on(async_main(cli, output_mode));
    runtime.shutdown_timeout(Duration::from_secs(2));
    exit_code
}

fn requested_output_mode(arguments: &[std::ffi::OsString]) -> output::OutputMode {
    output::OutputMode::resolve(
        arguments.iter().any(|argument| argument == "--json"),
        arguments.iter().any(|argument| argument == "--human"),
        io::stdout().is_terminal(),
    )
}

#[allow(clippy::too_many_lines)]
async fn async_main(cli: Cli, output_mode: output::OutputMode) -> ExitCode {
    if let Command::Mcp(McpArgs {
        command: Some(McpCommand::ServeData(options)),
    }) = &cli.command
    {
        if options.object_store_url.is_none()
            && (options.bucket.is_some() || options.prefix.is_some())
        {
            eprintln!("healthmd: --bucket and --prefix apply only to --object-store-url backing");
            return ExitCode::from(2);
        }
        let backing = match (
            options.directory.clone(),
            options.database.clone(),
            options.object_store_url.clone(),
        ) {
            (Some(directory), None, None) => mcp::DataServeOptions::Directory {
                directory,
                grant: options.grant.clone(),
                index: options.index.clone(),
            },
            (None, Some(database), None) if options.index.is_none() => {
                mcp::DataServeOptions::Database {
                    database,
                    grant: options.grant.clone(),
                }
            }
            (None, Some(_), None) => {
                eprintln!(
                    "healthmd: --index applies only to --directory and --object-store-url backing; the database store owns its index internally"
                );
                return ExitCode::from(2);
            }
            (None, None, Some(url)) => {
                let Some(bucket) = options.bucket.clone() else {
                    eprintln!("healthmd: --object-store-url requires --bucket");
                    return ExitCode::from(2);
                };
                mcp::DataServeOptions::ObjectStore {
                    url,
                    bucket,
                    prefix: options.prefix.clone(),
                    grant: options.grant.clone(),
                    index: options.index.clone(),
                }
            }
            _ => {
                eprintln!(
                    "healthmd: mcp serve-data requires exactly one of --directory, --database, or --object-store-url"
                );
                return ExitCode::from(2);
            }
        };
        #[cfg(feature = "streamable-http")]
        if options.transport == DataServeTransport::StreamableHttp {
            let http_options = mcp::HttpServerOptions {
                bind: options.bind,
                allowed_hosts: options.allowed_hosts.clone(),
                allowed_origins: options.allowed_origins.clone(),
            };
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                target_os = "macos",
                any(
                    target_arch = "aarch64",
                    all(
                        target_arch = "x86_64",
                        healthmd_installed_agent_data_macos_x64_fixture
                    )
                ),
                healthmd_installed_agent_data_shadow
            ))]
            let result = installed_agent_data_shadow::serve_http(backing, http_options).await;
            #[allow(unexpected_cfgs)]
            #[cfg(not(all(
                target_os = "macos",
                any(
                    target_arch = "aarch64",
                    all(
                        target_arch = "x86_64",
                        healthmd_installed_agent_data_macos_x64_fixture
                    )
                ),
                healthmd_installed_agent_data_shadow
            )))]
            let result = mcp::serve_data_http(backing, http_options).await;
            if let Err(error) = result {
                eprintln!("healthmd: {error}");
                return ExitCode::from(1);
            }
            return ExitCode::SUCCESS;
        }
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            target_os = "macos",
            target_arch = "aarch64",
            healthmd_installed_mcp_initialize_shadow
        ))]
        let result = if options.transport == DataServeTransport::Stdio
            && matches!(&backing, mcp::DataServeOptions::Database { .. })
        {
            mcp::serve_data_with_initialize_observer(
                backing,
                installed_offline_schema_shadow::observe_initialize,
            )
            .await
        } else {
            mcp::serve_data(backing).await
        };
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            target_os = "macos",
            target_arch = "aarch64",
            healthmd_installed_mcp_catalog_shadow
        ))]
        let result = if options.transport == DataServeTransport::Stdio
            && matches!(&backing, mcp::DataServeOptions::Database { .. })
        {
            mcp::serve_data_with_catalog_observer(
                backing,
                installed_offline_schema_shadow::observe_catalog,
            )
            .await
        } else {
            mcp::serve_data(backing).await
        };
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            target_os = "macos",
            target_arch = "aarch64",
            healthmd_installed_mcp_records_shadow
        ))]
        let result = if options.transport == DataServeTransport::Stdio
            && matches!(&backing, mcp::DataServeOptions::Database { .. })
        {
            mcp::serve_data_with_records_observer(
                backing,
                installed_offline_schema_shadow::observe_records,
            )
            .await
        } else {
            mcp::serve_data(backing).await
        };
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            target_os = "macos",
            target_arch = "aarch64",
            healthmd_installed_mcp_artifacts_shadow
        ))]
        let result = if options.transport == DataServeTransport::Stdio
            && matches!(&backing, mcp::DataServeOptions::Database { .. })
        {
            mcp::serve_data_with_artifacts_observer(
                backing,
                installed_offline_schema_shadow::observe_artifacts,
            )
            .await
        } else {
            mcp::serve_data(backing).await
        };
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            target_os = "macos",
            target_arch = "aarch64",
            healthmd_installed_mcp_read_chunks_shadow
        ))]
        let result = if options.transport == DataServeTransport::Stdio
            && matches!(&backing, mcp::DataServeOptions::Database { .. })
        {
            mcp::serve_data_with_read_chunks_observer(
                backing,
                installed_offline_schema_shadow::observe_read_chunks,
            )
            .await
        } else {
            mcp::serve_data(backing).await
        };
        #[allow(unexpected_cfgs)]
        #[cfg(not(all(
            target_os = "macos",
            any(
                all(
                    target_arch = "aarch64",
                    any(
                        healthmd_installed_mcp_initialize_shadow,
                        healthmd_installed_mcp_catalog_shadow,
                        healthmd_installed_mcp_records_shadow,
                        healthmd_installed_mcp_artifacts_shadow,
                        healthmd_installed_mcp_read_chunks_shadow,
                        healthmd_installed_agent_data_shadow
                    )
                ),
                all(
                    target_arch = "x86_64",
                    healthmd_installed_agent_data_macos_x64_fixture,
                    healthmd_installed_agent_data_shadow
                )
            )
        )))]
        let result = mcp::serve_data(backing).await;
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            target_os = "macos",
            any(
                target_arch = "aarch64",
                all(
                    target_arch = "x86_64",
                    healthmd_installed_agent_data_macos_x64_fixture
                )
            ),
            healthmd_installed_agent_data_shadow
        ))]
        let result = installed_agent_data_shadow::serve(backing).await;
        if let Err(error) = result {
            eprintln!("healthmd: {error}");
            return ExitCode::from(1);
        }
        return ExitCode::SUCCESS;
    }
    if let Command::Data(DataArgs {
        command: Some(DataCommand::IngestServe(options)),
    }) = &cli.command
    {
        let options = mcp::IngestServeOptions {
            database: options.database.clone(),
            bind: options.bind,
            allowed_hosts: options.allowed_hosts.clone(),
            allowed_origins: options.allowed_origins.clone(),
        };
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            target_os = "macos",
            any(
                target_arch = "aarch64",
                all(
                    target_arch = "x86_64",
                    healthmd_installed_agent_ingest_macos_x64_fixture
                )
            ),
            healthmd_installed_agent_ingest_shadow
        ))]
        let result = installed_agent_ingest_shadow::serve(options).await;
        #[allow(unexpected_cfgs)]
        #[cfg(not(all(
            target_os = "macos",
            any(
                target_arch = "aarch64",
                all(
                    target_arch = "x86_64",
                    healthmd_installed_agent_ingest_macos_x64_fixture
                )
            ),
            healthmd_installed_agent_ingest_shadow
        )))]
        let result = mcp::serve_ingest_gateway(options).await;
        if let Err(error) = result {
            eprintln!("healthmd: {error}");
            return ExitCode::from(1);
        }
        return ExitCode::SUCCESS;
    }
    let stdio_mcp = match &cli.command {
        Command::Mcp(McpArgs {
            command: Some(McpCommand::Serve(options)),
        }) => Some((options, false)),
        Command::Mcp(McpArgs {
            command: Some(McpCommand::ServeReadOnly(options)),
        }) => Some((options, true)),
        _ => None,
    };
    if let Some((options, read_only)) = stdio_mcp {
        if cli.transport != Transport::ManualIp {
            eprintln!("healthmd: MCP requires the direct Manual IP transport");
            return ExitCode::from(1);
        }
        let options = mcp::ServeOptions {
            device_id: cli.device,
            port: cli.port,
            timeout_seconds: options.timeout_seconds,
            wake_timeout_seconds: None,
        };
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(
                    target_os = "macos",
                    target_arch = "x86_64",
                    healthmd_installed_mcp_query_result_macos_x64_fixture,
                    feature = "private-mcp-encrypted-fixture",
                    healthmd_installed_mcp_query_plan_fixture
                ),
                all(
                    target_os = "linux",
                    target_env = "gnu",
                    any(target_arch = "aarch64", target_arch = "x86_64"),
                    feature = "private-mcp-encrypted-fixture",
                    healthmd_installed_mcp_query_plan_fixture
                ),
                all(
                    windows,
                    target_arch = "x86_64",
                    healthmd_installed_mcp_query_result_windows_fixture
                )
            ),
            feature = "private-mcp-export-result-shadow",
            healthmd_installed_mcp_query_result_shadow
        ))]
        let result = installed_mcp_query_result_shadow::serve(options, read_only).await;
        #[allow(unexpected_cfgs)]
        #[cfg(not(all(
            any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(
                    target_os = "macos",
                    target_arch = "x86_64",
                    healthmd_installed_mcp_query_result_macos_x64_fixture,
                    feature = "private-mcp-encrypted-fixture",
                    healthmd_installed_mcp_query_plan_fixture
                ),
                all(
                    target_os = "linux",
                    target_env = "gnu",
                    any(target_arch = "aarch64", target_arch = "x86_64"),
                    feature = "private-mcp-encrypted-fixture",
                    healthmd_installed_mcp_query_plan_fixture
                ),
                all(
                    windows,
                    target_arch = "x86_64",
                    healthmd_installed_mcp_query_result_windows_fixture
                )
            ),
            feature = "private-mcp-export-result-shadow",
            healthmd_installed_mcp_query_result_shadow
        )))]
        let result = mcp::serve_with_client_setup(options, read_only, |client| {
            configure_direct_query_client(client, cli.device)
        })
        .await;
        if let Err(error) = result {
            eprintln!("healthmd: {error}");
            return ExitCode::from(1);
        }
        return ExitCode::SUCCESS;
    }
    #[cfg(feature = "streamable-http")]
    if let Command::Mcp(McpArgs {
        command: Some(McpCommand::ServeHttp(options)),
    }) = &cli.command
    {
        if cli.transport != Transport::ManualIp {
            eprintln!("healthmd: direct-backed MCP HTTP requires the Manual IP transport");
            return ExitCode::from(1);
        }
        let serve_options = mcp::ServeOptions {
            device_id: cli.device,
            port: cli.port,
            timeout_seconds: options.timeout_seconds,
            wake_timeout_seconds: None,
        };
        let http_options = mcp::HttpServerOptions {
            bind: options.bind,
            allowed_hosts: options.allowed_hosts.clone(),
            allowed_origins: options.allowed_origins.clone(),
        };
        #[cfg(feature = "oauth-resource-server")]
        let result = {
            let owner_subject = std::env::var("HEALTHMD_MCP_OAUTH_OWNER_SUBJECT")
                .ok()
                .filter(|subject| !subject.is_empty());
            let oauth = match (
                &options.oauth_resource,
                &options.oauth_issuer,
                &options.oauth_jwks_uri,
                owner_subject,
            ) {
                (None, None, None, None) => None,
                (Some(resource), Some(issuer), Some(jwks_uri), Some(owner_subject)) => {
                    Some(mcp::HttpOAuthOptions {
                        resource: resource.clone(),
                        issuer: issuer.clone(),
                        jwks_uri: jwks_uri.clone(),
                        owner_subject,
                    })
                }
                _ => {
                    eprintln!(
                        "healthmd: --oauth-resource, --oauth-issuer, --oauth-jwks-uri, and HEALTHMD_MCP_OAUTH_OWNER_SUBJECT must be provided together"
                    );
                    return ExitCode::from(2);
                }
            };
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                target_os = "macos",
                any(
                    target_arch = "aarch64",
                    all(
                        target_arch = "x86_64",
                        healthmd_installed_oauth_discovery_macos_x64_fixture
                    )
                ),
                feature = "private-oauth-discovery-shadow",
                healthmd_installed_oauth_discovery_shadow
            ))]
            let result = mcp::serve_http_with_discovery_observer(
                serve_options,
                http_options,
                oauth,
                installed_oauth_discovery_shadow::observer,
            )
            .await;
            #[allow(unexpected_cfgs)]
            #[cfg(not(all(
                target_os = "macos",
                any(
                    target_arch = "aarch64",
                    all(
                        target_arch = "x86_64",
                        healthmd_installed_oauth_discovery_macos_x64_fixture
                    )
                ),
                feature = "private-oauth-discovery-shadow",
                healthmd_installed_oauth_discovery_shadow
            )))]
            let result = mcp::serve_http(serve_options, http_options, oauth).await;
            result
        };
        #[cfg(not(feature = "oauth-resource-server"))]
        let result = mcp::serve_http(serve_options, http_options).await;
        if let Err(error) = result {
            eprintln!("healthmd: {error}");
            return ExitCode::from(1);
        }
        return ExitCode::SUCCESS;
    }
    let error_context = guidance::ErrorContext::from_cli(&cli);
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_trust_result_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_trust_result_fixture
            ),
            all(
                windows,
                target_arch = "x86_64",
                healthmd_installed_direct_trust_result_fixture
            ),
        ),
        feature = "private-direct-trust-result-shadow",
        healthmd_installed_direct_trust_result_shadow
    ))]
    let trust_result = installed_direct_trust_result_shadow::Observation::admit(&cli);
    let mut resume_result = ResumeResultObservation::default();
    let mut cancellation_result = CancellationResultObservation::default();
    match run(cli, &error_context, &mut resume_result, &mut cancellation_result, output_mode).await {
        Ok(success) => {
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                any(
                    all(target_os = "macos", target_arch = "aarch64"),
                    all(
                        target_os = "macos",
                        target_arch = "x86_64",
                        healthmd_installed_direct_trust_result_macos_x64_fixture
                    ),
                    all(
                        target_os = "linux",
                        target_env = "gnu",
                        any(target_arch = "aarch64", target_arch = "x86_64"),
                        healthmd_installed_direct_trust_result_fixture
                    ),
                    all(
                        windows,
                        target_arch = "x86_64",
                        healthmd_installed_direct_trust_result_fixture
                    ),
                ),
                feature = "private-direct-trust-result-shadow",
                healthmd_installed_direct_trust_result_shadow
            ))]
            let trust_document = match (&trust_result, &success.output) {
                (Some(observation), CommandOutput::Json(value)) => Some((observation, value.clone())),
                _ => None,
            };
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                any(
                    all(target_os = "macos", target_arch = "aarch64"),
                    all(
                        target_os = "macos",
                        target_arch = "x86_64",
                        healthmd_installed_direct_resume_result_macos_x64_fixture
                    ),
                    all(
                        target_os = "linux",
                        target_env = "gnu",
                        any(target_arch = "aarch64", target_arch = "x86_64"),
                        healthmd_installed_direct_resume_result_fixture
                    ),
                    all(
                        windows,
                        target_arch = "x86_64",
                        healthmd_installed_direct_resume_result_fixture
                    )
                ),
                feature = "private-direct-resume-planner",
                healthmd_installed_direct_resume_result_shadow
            ))]
            let delivery = resume_result.as_ref().and_then(|observation| observation.delivery(&success.output));
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                windows,
                target_arch = "x86_64",
                feature = "private-direct-cancellation-shadow",
                healthmd_installed_direct_cancellation_shadow,
                healthmd_installed_direct_cancellation_fixture
            ))]
            let cancellation_document = match (&cancellation_result, &success.output) {
                (Some(_), CommandOutput::Json(value)) => Some(value.clone()),
                _ => None,
            };
            if emit_output(success.output, output_mode, success.exit_code).await.is_err() {
                let error = CommandError {
                    code: "output_write_failed",
                    message: "The command result could not be written to stdout or the requested output destination."
                        .into(),
                };
                let value = guidance::command_error(&error, &error_context);
                emit_command_failure(&value, &error, output_mode, &resume_result).await;
                return ExitCode::from(1);
            }
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                any(
                    all(target_os = "macos", target_arch = "aarch64"),
                    all(
                        target_os = "macos",
                        target_arch = "x86_64",
                        healthmd_installed_direct_resume_result_macos_x64_fixture
                    ),
                    all(
                        target_os = "linux",
                        target_env = "gnu",
                        any(target_arch = "aarch64", target_arch = "x86_64"),
                        healthmd_installed_direct_resume_result_fixture
                    ),
                    all(
                        windows,
                        target_arch = "x86_64",
                        healthmd_installed_direct_resume_result_fixture
                    )
                ),
                feature = "private-direct-resume-planner",
                healthmd_installed_direct_resume_result_shadow
            ))]
            if let (Some(observation), Some(delivery)) = (&resume_result, delivery) {
                observation.observe_delivery(delivery, success.exit_code).await;
            }
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                any(
                    all(target_os = "macos", target_arch = "aarch64"),
                    all(
                        target_os = "macos",
                        target_arch = "x86_64",
                        healthmd_installed_direct_trust_result_macos_x64_fixture
                    ),
                    all(
                        target_os = "linux",
                        target_env = "gnu",
                        any(target_arch = "aarch64", target_arch = "x86_64"),
                        healthmd_installed_direct_trust_result_fixture
                    ),
                    all(
                        windows,
                        target_arch = "x86_64",
                        healthmd_installed_direct_trust_result_fixture
                    ),
                ),
                feature = "private-direct-trust-result-shadow",
                healthmd_installed_direct_trust_result_shadow
            ))]
            if let Some((observation, document)) = trust_document {
                observation.observe(&document, output_mode, success.exit_code, "success").await;
            }
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                windows,
                target_arch = "x86_64",
                feature = "private-direct-cancellation-shadow",
                healthmd_installed_direct_cancellation_shadow,
                healthmd_installed_direct_cancellation_fixture
            ))]
            if let (Some(observer), Some(document)) = (&cancellation_result, &cancellation_document) {
                observer.observe(Ok(document), &error_context).await;
            }
            ExitCode::from(success.exit_code)
        }
        Err(error) => {
            let value = guidance::command_error(&error, &error_context);
            #[allow(unused_variables)]
            let emitted = emit_command_failure(&value, &error, output_mode, &resume_result).await;
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                any(
                    all(target_os = "macos", target_arch = "aarch64"),
                    all(
                        target_os = "macos",
                        target_arch = "x86_64",
                        healthmd_installed_direct_trust_result_macos_x64_fixture
                    ),
                    all(
                        target_os = "linux",
                        target_env = "gnu",
                        any(target_arch = "aarch64", target_arch = "x86_64"),
                        healthmd_installed_direct_trust_result_fixture
                    ),
                    all(
                        windows,
                        target_arch = "x86_64",
                        healthmd_installed_direct_trust_result_fixture
                    ),
                ),
                feature = "private-direct-trust-result-shadow",
                healthmd_installed_direct_trust_result_shadow
            ))]
            if emitted && let Some(observation) = trust_result {
                observation.observe(&value, output_mode, 1, error.code).await;
            }
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                windows,
                target_arch = "x86_64",
                feature = "private-direct-cancellation-shadow",
                healthmd_installed_direct_cancellation_shadow,
                healthmd_installed_direct_cancellation_fixture
            ))]
            if emitted && let Some(observer) = cancellation_result {
                observer.observe(Err(&error), &error_context).await;
            }
            ExitCode::from(1)
        }
    }
}

async fn emit_command_failure(
    value: &Value,
    #[allow(unused_variables)] error: &CommandError,
    mode: output::OutputMode,
    #[allow(unused_variables)] resume_result: &ResumeResultObservation,
) -> bool {
    if write_value_stdout(value, mode).is_err() {
        return false;
    }
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_resume_result_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_resume_result_fixture
            ),
            all(
                windows,
                target_arch = "x86_64",
                healthmd_installed_direct_resume_result_fixture
            )
        ),
        feature = "private-direct-resume-planner",
        healthmd_installed_direct_resume_result_shadow
    ))]
    if let Some(observation) = resume_result {
        observation.observe_failure(error, value, mode).await;
    }
    true
}

async fn run(
    cli: Cli,
    error_context: &guidance::ErrorContext,
    resume_result: &mut ResumeResultObservation,
    cancellation_result: &mut CancellationResultObservation,
    output_mode: output::OutputMode,
) -> Result<CommandSuccess, CommandError> {
    if let Some(value) = incomplete_command_guidance(&cli) {
        return Ok(CommandSuccess::json(value));
    }
    if let Command::Mcp(McpArgs {
        command: Some(McpCommand::Schema(options)),
    }) = &cli.command
    {
        return mcp_schema(options).map(CommandSuccess::json);
    }
    validate_platform_options(&cli)?;
    let device = cli.device;
    let port = cli.port;

    match cli.command {
        Command::Direct(DirectArgs {
            command: Some(DirectCommand::Devices),
        }) => direct_devices().await.map(CommandSuccess::json),
        Command::Direct(DirectArgs {
            command: Some(DirectCommand::Pair(options)),
        }) => direct_pair(options, port).await.map(CommandSuccess::json),
        Command::Direct(DirectArgs {
            command:
                Some(DirectCommand::Unpair {
                    device_id: Some(device_id),
                }),
        }) => direct_unpair(device_id).await.map(CommandSuccess::json),
        Command::Direct(DirectArgs {
            command: Some(DirectCommand::ResetTrust { confirm }),
        }) => direct_reset_trust(confirm).await.map(CommandSuccess::json),
        Command::Data(DataArgs {
            command: Some(DataCommand::Import(options)),
        }) => data_import(options).await,
        Command::Data(DataArgs {
            command: Some(DataCommand::Ingest(options)),
        }) => data_ingest(options).await,
        Command::Setup(SetupArgs {
            command: Some(SetupCommand::Codex(options)),
        }) => setup_codex(options, device, port)
            .await
            .map(CommandSuccess::json),
        Command::Status(options) => direct_status(options, device, port)
            .await
            .map(CommandSuccess::json),
        Command::Export(options) => direct_export(options, device, port).await,
        Command::Extract(options) => direct_extract(options, device, port).await,
        Command::Query(options) => direct_query(options, device, port, output_mode, error_context).await,
        Command::Resume(options) => direct_resume(options, device, port, resume_result).await,
        Command::Cancel(options) => direct_cancel(options, device, port, error_context, cancellation_result)
            .await
            .map(CommandSuccess::json),
        command => Err(CommandError {
            code: "invalid_request",
            message: format!(
                "{} needs a complete request; run `healthmd {}` for local discovery guidance",
                command_name(&command),
                command_name(&command)
            ),
        }),
    }
}

fn incomplete_command_guidance(cli: &Cli) -> Option<Value> {
    match &cli.command {
        Command::Export(options) => {
            let missing_dates = !date_selection_is_present(&options.dates);
            let missing_mode = !options.raw_mode.raw && options.destination.is_none();
            (missing_dates || missing_mode).then(|| guidance::export(missing_dates, missing_mode))
        }
        Command::Extract(options) => {
            let missing_dates = !date_selection_is_present(&options.dates);
            let missing_scope = !extract_scope_is_present(&options.selection);
            (missing_dates || missing_scope)
                .then(|| guidance::extract(missing_dates, missing_scope))
        }
        Command::Query(options) if options.operation.is_none() => Some(guidance::query(None)),
        Command::Query(options) if options.arguments.is_none() => {
            Some(guidance::query(options.operation.as_deref()))
        }
        Command::Resume(options) if options.job_id.is_none() => Some(guidance::resume()),
        Command::Cancel(options) if options.job_id.is_none() => Some(guidance::cancel()),
        Command::Direct(DirectArgs { command: None }) => Some(guidance::group("direct")),
        Command::Data(DataArgs { command: None }) => Some(guidance::group("data")),
        Command::Direct(DirectArgs {
            command: Some(DirectCommand::Unpair { device_id: None }),
        }) => Some(guidance::unpair()),
        Command::Direct(DirectArgs {
            command: Some(DirectCommand::ResetTrust { confirm: false }),
        }) => Some(guidance::reset_trust()),
        Command::Mcp(McpArgs { command: None }) => Some(guidance::group("mcp")),
        Command::Setup(SetupArgs { command: None }) => Some(guidance::group("setup")),
        _ => None,
    }
}

const fn date_selection_is_present(options: &DateArgs) -> bool {
    options.yesterday
        || options.last.is_some()
        || options.from.is_some()
        || options.to.is_some()
        || options.all
}

fn extract_scope_is_present(options: &SelectionArgs) -> bool {
    options.all_metrics
        || !options.metrics.is_empty()
        || !options.categories.is_empty()
        || !options.objects.is_empty()
}

fn mcp_schema(options: &McpSchemaArgs) -> Result<Value, CommandError> {
    let catalog = if options.data {
        mcp::data_tool_catalog(options.tool.as_deref())
    } else {
        mcp::tool_catalog(options.tool.as_deref())
    };
    catalog.map_err(|_| CommandError {
        code: "invalid_request",
        message: "The requested fixed MCP tool is unavailable. Run `healthmd mcp schema` (or `healthmd mcp schema --data`) to list the supported tools."
            .into(),
    })
}

async fn data_import(options: DataImportArgs) -> Result<CommandSuccess, CommandError> {
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(
                target_arch = "x86_64",
                healthmd_installed_agent_ingest_macos_x64_fixture
            )
        ),
        healthmd_installed_agent_ingest_shadow
    ))]
    let result = installed_agent_ingest_shadow::import(options.database, options.directory)
        .await
        .map(CommandSuccess::agent_data);
    #[allow(unexpected_cfgs)]
    #[cfg(not(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(
                target_arch = "x86_64",
                healthmd_installed_agent_ingest_macos_x64_fixture
            )
        ),
        healthmd_installed_agent_ingest_shadow
    )))]
    let result = mcp::import_data(options.database, options.directory).await.map(CommandSuccess::json);
    result.map_err(|error| CommandError {
        code: "data_import_failed",
        message: error.to_string(),
    })
}

async fn data_ingest(options: DataIngestArgs) -> Result<CommandSuccess, CommandError> {
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(
                target_arch = "x86_64",
                healthmd_installed_agent_ingest_macos_x64_fixture
            )
        ),
        healthmd_installed_agent_ingest_shadow
    ))]
    let result =
        installed_agent_ingest_shadow::ingest(options.database, options.manifest, options.artifact)
            .await
            .map(CommandSuccess::agent_data);
    #[allow(unexpected_cfgs)]
    #[cfg(not(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(
                target_arch = "x86_64",
                healthmd_installed_agent_ingest_macos_x64_fixture
            )
        ),
        healthmd_installed_agent_ingest_shadow
    )))]
    let result = mcp::ingest_data(options.database, options.manifest, options.artifact)
        .await
        .map(CommandSuccess::json);
    result.map_err(|error| CommandError {
        code: "data_ingest_failed",
        message: error.to_string(),
    })
}

fn validate_platform_options(cli: &Cli) -> Result<(), CommandError> {
    if cli.transport == Transport::Nearby {
        return Err(CommandError {
            code: "transport_unsupported",
            message: "Nearby uses Apple MultipeerConnectivity; use --transport manual-ip on the portable CLI"
                .into(),
        });
    }
    Ok(())
}

async fn direct_query(
    options: QueryArgs,
    device: Option<Uuid>,
    port: u16,
    _output_mode: output::OutputMode,
    _error_context: &guidance::ErrorContext,
) -> Result<CommandSuccess, CommandError> {
    if options.timeout == 0 || options.timeout > 3_600 {
        return Err(usage_error(
            "query timeout must be between 1 and 3600 seconds",
        ));
    }
    validate_wake_timeout(options.wake)?;
    let Some(operation) = options.operation else {
        return Ok(CommandSuccess::json(guidance::query(None)));
    };
    let Some(argument_text) = options.arguments else {
        return Ok(CommandSuccess::json(guidance::query(Some(&operation))));
    };
    let arguments: Value = serde_json::from_str(&argument_text)
        .map_err(|_| usage_error("--arguments must be one valid JSON object"))?;
    if !arguments.is_object() {
        return Err(usage_error("--arguments must be one valid JSON object"));
    }
    let invocation = healthmd_operations::query_invocation(&operation, &arguments)
        .map_err(usage_error)?;
    let cancellation = tokio_util::sync::CancellationToken::new();
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "macos", target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_macos_x64_fixture),
            all(target_os = "linux", target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_export_invocation_linux_fixture),
        ),
        feature = "private-direct-export-invocation-shadow",
        feature = "private-direct-query-planner",
        healthmd_installed_direct_export_invocation_shadow,
        healthmd_installed_direct_v3_query_plan
    ))]
    let invocation = if options.wake.no_wake && options.wake.wake_timeout == 0 {
        installed_direct_export_invocation_shadow::select_v3_query_plan(
            invocation, device, &operation, &arguments, &cancellation,
        )
        .await
    } else {
        invocation
    };
    let options_for_direct = mcp::ServeOptions {
        device_id: device,
        port,
        timeout_seconds: options.timeout,
        wake_timeout_seconds: Some(options.wake.wake_timeout),
    };
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        windows, target_arch = "x86_64",
        feature = "private-direct-export-invocation-shadow",
        feature = "private-direct-query-shadow",
        feature = "private-mcp-encrypted-fixture",
        healthmd_installed_direct_export_invocation_shadow,
        healthmd_installed_direct_export_invocation_windows_fixture,
        healthmd_installed_direct_v3_query_output
    ))]
    if cfg!(windows) {
        if !options.wake.no_wake || options.wake.wake_timeout != 0 {
            return Err(usage_error("synthetic Windows Direct query requires wake disabled"));
        }
        let fixture = installed_direct_export_invocation_shadow::prepare_windows_query_output(device)
            .ok_or_else(|| usage_error("synthetic Windows Direct query fixture refused"))?;
        #[allow(unexpected_cfgs)]
        #[cfg(all(feature = "private-direct-query-planner", healthmd_installed_direct_v3_query_plan))]
        let invocation = fixture.select_query_plan(invocation, &operation, &arguments, &cancellation)
            .await;
        let (result, capture) = healthmd_cli::query_shadow::capture_synthetic_direct_query(
            &options_for_direct, invocation, cancellation, _output_mode == output::OutputMode::Human,
            fixture.client,
        ).await;
        let capture = capture.filter(installed_direct_export_invocation_shadow::admit_v3_query_capture);
        return finish_query_capture(result, capture, _error_context, |capture| QueryOutputObservation {
            runner: fixture.installation, argv: fixture.argv, store: fixture.store, capture,
        });
    }
    let configure = |client| configure_direct_query_client(client, device);
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "macos", target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_macos_x64_fixture),
            all(target_os = "linux", target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_export_invocation_linux_fixture),
        ),
        feature = "private-direct-export-invocation-shadow",
        feature = "private-direct-query-shadow",
        healthmd_installed_direct_export_invocation_shadow,
        healthmd_installed_direct_v3_query_output
    ))]
    if options.wake.no_wake && options.wake.wake_timeout == 0
        && let Some((runner, argv)) = installed_direct_export_invocation_shadow::prepare_v3_query_output(device)
    {
        let (result, capture) = healthmd_cli::query_shadow::capture_direct_query(
            &options_for_direct, invocation, cancellation,
            _output_mode == output::OutputMode::Human, configure,
        ).await;
        let capture = capture.filter(installed_direct_export_invocation_shadow::admit_v3_query_capture);
        return finish_query_capture(result, capture, _error_context, |capture| QueryOutputObservation {
            runner, argv, capture,
        });
    }
    mcp::query_invocation_with_client_setup(options_for_direct, invocation, cancellation, configure)
        .await
        .map(CommandSuccess::json)
        .map_err(direct_query_error)
}

#[allow(unexpected_cfgs)]
#[cfg(all(
    any(unix, all(windows, target_arch = "x86_64", feature = "private-mcp-encrypted-fixture")),
    feature = "private-direct-query-shadow",
    healthmd_installed_direct_v3_query_output
))]
fn finish_query_capture(
    result: Result<Value, mcp::QueryError>,
    capture: Option<healthmd_cli::query_shadow::CapturedQuery>,
    context: &guidance::ErrorContext,
    observe: impl FnOnce(healthmd_cli::query_shadow::CapturedQuery) -> QueryOutputObservation,
) -> Result<CommandSuccess, CommandError> {
    let Some(capture) = capture else {
        return result.map(CommandSuccess::json).map_err(direct_query_error);
    };
    let (value, exit_code) = match result {
        Ok(value) => (value, 0),
        Err(error) => (guidance::command_error(&direct_query_error(error), context), 1),
    };
    Ok(CommandSuccess {
        output: CommandOutput::ComparedQuery(value, Box::new(observe(capture))),
        exit_code,
    })
}

fn direct_query_error(error: mcp::QueryError) -> CommandError {
    match error {
        mcp::QueryError::InvalidArguments => usage_error("invalid typed query arguments"),
        mcp::QueryError::DirectInitialization => CommandError {
            code: "direct_initialization_failed",
            message: "The direct client could not initialize native trust state.".to_owned(),
        },
        mcp::QueryError::Backend(error) if error.code == "direct_source_unavailable" => {
            direct_error("direct_wake_window_expired", error.message)
        }
        mcp::QueryError::Backend(error) if error.code == "healthmd_request_cancelled" => {
            direct_error("direct_wait_cancelled", error.message)
        }
        mcp::QueryError::Backend(error) => CommandError {
            code: "healthmd_query_failed",
            message: error.message,
        },
    }
}

fn configure_direct_query_client<C: healthmd_client::credentials::CredentialStore>(
    client: DirectClient<C>,
    _device: Option<Uuid>,
) -> DirectClient<C> {
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "macos", target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_macos_x64_fixture),
            all(target_os = "linux", target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_export_invocation_linux_fixture),
        ),
        feature = "private-direct-export-invocation-shadow",
        healthmd_installed_direct_export_invocation_shadow
    ))]
    let client = installed_direct_export_invocation_shadow::prepare_v3_query(client, _device);
    client
}

async fn direct_devices() -> Result<Value, CommandError> {
    let client = DirectClient::open().map_err(client_error)?;
    let devices = client.paired_devices().await.map_err(client_error)?;
    Ok(json!({
        "schema": "healthmd.direct_devices",
        "schema_version": 1,
        "installation_id": client.identity.installation_id.0.to_string().to_lowercase(),
        "devices": devices.into_iter().map(|device| json!({
            "installation_id": device.installation_id.0.to_string().to_lowercase(),
            "name": device.display_name,
            "paired_at": device.paired_at.to_rfc3339_opts(SecondsFormat::Secs, true),
            "last_connected_at": device.last_connected_at.to_rfc3339_opts(SecondsFormat::Secs, true),
            "platform": device.platform.map(|platform| match platform {
                healthmd_protocol::wire::PeerPlatform::Ios => "ios",
                healthmd_protocol::wire::PeerPlatform::Android => "android",
                healthmd_protocol::wire::PeerPlatform::Cli => "cli"
            })
        })).collect::<Vec<_>>()
    }))
}

async fn direct_unpair(device_id: Uuid) -> Result<Value, CommandError> {
    let client = DirectClient::open().map_err(client_error)?;
    if !client.unpair(device_id).await.map_err(client_error)? {
        return Err(CommandError {
            code: "direct_device_not_found",
            message: format!("No paired direct source has installation ID {device_id}"),
        });
    }
    Ok(json!({
        "status": "success",
        "device_id": device_id.to_string().to_lowercase(),
        "message": "Direct CLI source trust was removed from this computer. Forget it in the mobile app before pairing again."
    }))
}

async fn direct_reset_trust(confirm: bool) -> Result<Value, CommandError> {
    if !confirm {
        return Err(usage_error(
            "direct reset-trust requires --confirm because every local mobile pairing will be removed",
        ));
    }
    let client = DirectClient::open().map_err(client_error)?;
    client.reset_trust().await.map_err(client_error)?;
    Ok(json!({
        "status": "success",
        "message": "All local Direct CLI trust was removed. Forget the paired CLI in each mobile app before pairing again."
    }))
}

async fn direct_pair(options: PairArgs, port: u16) -> Result<Value, CommandError> {
    if !(10..=600).contains(&options.timeout) {
        return Err(usage_error(
            "pair timeout must be between 10 and 600 seconds",
        ));
    }
    let legacy_apple_code = match options.pairing_code {
        Some(code) => code,
        None => generate_pairing_code(6)?,
    };
    let shared_code = match options.shared_pairing_code.or(options.android_pairing_code) {
        Some(code) => code,
        None => generate_pairing_code(20)?,
    };
    let legacy_apple_code = healthmd_client::handshake::normalize_pairing_code(&legacy_apple_code);
    let shared_code = healthmd_client::handshake::normalize_pairing_code(&shared_code);
    if legacy_apple_code.len() != 6 || shared_code.len() != 20 {
        return Err(usage_error(
            "shared pairing requires 20 ASCII digits; legacy Apple v1 requires 6 ASCII digits",
        ));
    }
    let addresses = local_ipv4_addresses();
    let address_text = if addresses.is_empty() {
        "<this computer's IP>".into()
    } else {
        addresses
            .iter()
            .map(|address| address.address.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    };
    let client = DirectClient::open().map_err(client_error)?;
    let result = client
        .pair(
            &legacy_apple_code,
            &shared_code,
            port,
            Duration::from_secs(options.timeout),
            |bound_port| {
                eprintln!(
                    "Open Health.md → Direct CLI Access and scan the universal QR, or enter computer address {address_text}, port {bound_port}, and shared 20-digit code {shared_code}. Legacy iOS code: {legacy_apple_code}."
                );
                print_pairing_qr(&addresses, bound_port, &shared_code);
            },
        )
        .await
        .map_err(map_direct_pair_error)?;
    Ok(direct_pairing_result(
        result.device.installation_id.0,
        &result.device.display_name,
        result.source.wire_name(),
        result.port,
        &addresses,
    ))
}

fn direct_pairing_result(
    device_id: Uuid,
    device_name: &str,
    platform: &str,
    port: u16,
    addresses: &[LocalAddress],
) -> Value {
    json!({
        "schema": "healthmd.direct_pairing_result",
        "schema_version": 1,
        "status": "success",
        "device": {
            "installation_id": device_id.to_string(),
            "name": device_name,
            "platform": platform
        },
        "listener": {
            "transport": "manual-ip",
            "port": port,
            "service_type": Value::Null,
            "addresses": addresses.iter().map(|address| json!({
                "address": address.address,
                "interface": address.interface,
                "tailscale": address.tailscale
            })).collect::<Vec<_>>()
        }
    })
}

struct SetupPairing {
    device_id: Option<Uuid>,
    status: &'static str,
    receipt: Value,
}

fn select_codex_iphone(
    sources: impl IntoIterator<Item = (Uuid, Option<healthmd_protocol::wire::PeerPlatform>)>,
    requested: Option<Uuid>,
) -> Result<Option<Uuid>, CommandError> {
    use healthmd_protocol::wire::PeerPlatform;

    let mut iphones = sources.into_iter().filter_map(|(id, platform)| {
        matches!(platform, None | Some(PeerPlatform::Ios)).then_some(id)
    });
    if let Some(requested) = requested {
        return if iphones.any(|id| id == requested) {
            Ok(Some(requested))
        } else {
            Err(CommandError {
                code: "direct_device_not_found",
                message: format!("No paired iPhone has installation ID {requested}"),
            })
        };
    }
    let first = iphones.next();
    if iphones.next().is_some() {
        return Err(CommandError {
            code: "direct_device_selection_required",
            message: "More than one iPhone is paired; rerun setup with --device UUID".into(),
        });
    }
    Ok(first)
}

#[allow(unexpected_cfgs)]
async fn setup_codex_pairing(
    skip_pairing: bool,
    pairing_timeout: u64,
    requested_device: Option<Uuid>,
    port: u16,
) -> Result<SetupPairing, CommandError> {
    if skip_pairing {
        return Ok(SetupPairing {
            device_id: requested_device,
            status: "skipped",
            receipt: Value::Null,
        });
    }
    let client = DirectClient::open().map_err(client_error)?;
    let paired_devices = client.paired_devices().await.map_err(client_error)?;
    let sources = || {
        paired_devices
            .iter()
            .map(|device| (device.installation_id.0, device.platform))
    };
    let selection = select_codex_iphone(sources(), requested_device);
    #[cfg(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(
                target_arch = "x86_64",
                healthmd_installed_codex_source_selection_macos_x64_fixture
            )
        ),
        feature = "private-codex-source-selection-shadow",
        healthmd_installed_codex_source_selection_shadow
    ))]
    installed_codex_source_selection_shadow::observe(sources(), requested_device, &selection).await;
    if let Some(device_id) = selection? {
        return Ok(SetupPairing {
            device_id: Some(device_id),
            status: "already_paired",
            receipt: Value::Null,
        });
    }
    drop(client);
    let result = direct_pair(
        PairArgs {
            pairing_code: None,
            android_pairing_code: None,
            shared_pairing_code: None,
            timeout: pairing_timeout,
        },
        port,
    )
    .await?;
    if result.pointer("/device/platform").and_then(Value::as_str) != Some("ios") {
        return Err(CommandError {
            code: "direct_source_unsupported",
            message: "Codex health analysis requires a paired iPhone".into(),
        });
    }
    let device_id = result
        .pointer("/device/installation_id")
        .and_then(Value::as_str)
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or_else(|| CommandError {
            code: "invalid_direct_response",
            message: "The pairing receipt did not identify the paired iPhone".into(),
        })?;
    Ok(SetupPairing {
        device_id: Some(device_id),
        status: "paired",
        receipt: result,
    })
}

fn codex_setup_result(
    receipt: &onboarding::CodexSetupReceipt,
    pairing: &SetupPairing,
    skip_pairing: bool,
) -> Value {
    json!({
        "schema": "healthmd.codex_setup",
        "schema_version": 1,
        "status": "success",
        "configuration": {
            "host": "codex",
            "path": receipt.config_path,
            "changed": receipt.changed,
            "command": receipt.command,
            "args": receipt.args,
            "same_executable_identity": true,
            "export_approval_mode": "prompt"
        },
        "pairing": {
            "status": pairing.status,
            "device_id": pairing.device_id.map(|value| value.to_string().to_lowercase()),
            "receipt": pairing.receipt
        },
        "restart_codex": receipt.changed,
        "message": if skip_pairing {
            "Codex is configured. Run `healthmd setup codex` with Health.md open on iPhone to pair."
        } else {
            "Codex is configured for the paired iPhone. Restart Codex, keep Health.md foreground, and call healthmd_doctor."
        }
    })
}

#[allow(unexpected_cfgs)]
async fn setup_codex(
    options: SetupCodexArgs,
    requested_device: Option<Uuid>,
    port: u16,
) -> Result<Value, CommandError> {
    if !(10..=600).contains(&options.pairing_timeout) {
        return Err(usage_error(
            "setup pairing timeout must be between 10 and 600 seconds",
        ));
    }
    let pairing = setup_codex_pairing(
        options.skip_pairing,
        options.pairing_timeout,
        requested_device,
        port,
    )
    .await?;

    let executable = onboarding::current_invocation_executable().map_err(|_| CommandError {
        code: "codex_configuration_failed",
        message: "The installed healthmd executable path could not be resolved".into(),
    })?;
    let receipt =
        onboarding::configure_codex(&executable, pairing.device_id, port).map_err(|error| {
            CommandError {
                code: "codex_configuration_failed",
                message: error.to_string(),
            }
        })?;

    let result = codex_setup_result(&receipt, &pairing, options.skip_pairing);
    #[cfg(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(
                target_arch = "x86_64",
                healthmd_installed_codex_setup_macos_x64_fixture
            )
        ),
        feature = "private-codex-setup-shadow",
        healthmd_installed_codex_setup_shadow
    ))]
    if options.skip_pairing {
        installed_codex_setup_shadow::observe(&receipt, pairing.device_id, port, &result, None)
            .await;
    }
    #[cfg(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(
                target_arch = "x86_64",
                healthmd_installed_codex_setup_macos_x64_fixture
            )
        ),
        feature = "private-codex-setup-shadow",
        healthmd_installed_codex_paired_receipt_shadow
    ))]
    if !options.skip_pairing {
        installed_codex_setup_shadow::observe_paired(&receipt, &pairing, port, &result).await;
    }
    Ok(result)
}

fn validate_wake_timeout(options: WakeArgs) -> Result<(), CommandError> {
    if options.wake_timeout > MAXIMUM_WAKE_TIMEOUT_SECONDS {
        return Err(usage_error(
            "wake timeout must be between 0 and 3600 seconds",
        ));
    }
    Ok(())
}

async fn wait_for_wake_window(
    client: &DirectClient,
    device: Option<Uuid>,
    port: u16,
    options: WakeArgs,
) -> Result<(), CommandError> {
    validate_wake_timeout(options)?;
    client
        .wait_for_active_source(
            device,
            port,
            WakeWindow::from_seconds(options.wake_timeout),
            !options.no_wake,
            &tokio_util::sync::CancellationToken::new(),
            |progress: healthmd_client::direct::WakeProgress| eprintln!("{}", progress.message),
        )
        .await
        .map_err(|error| match error {
            ClientError::TimedOut => direct_error("direct_wake_window_expired", error),
            ClientError::WaitCancelled => direct_error("direct_wait_cancelled", error),
            other => map_direct_client_error(other),
        })
}

fn pinned_wake_device(requested: Option<Uuid>, pinned: Uuid) -> Result<Uuid, CommandError> {
    if let Some(requested) = requested {
        if requested != pinned {
            return Err(map_direct_client_error(ClientError::DeviceNotPaired(
                requested,
            )));
        }
    }
    Ok(pinned)
}

async fn direct_status(
    options: StatusArgs,
    device: Option<Uuid>,
    port: u16,
) -> Result<Value, CommandError> {
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", any(target_arch = "aarch64", target_arch = "x86_64")),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64")
            ),
            all(windows, target_arch = "x86_64")
        ),
        feature = "private-direct-source-status-shadow",
        healthmd_installed_direct_source_status_shadow,
        healthmd_installed_direct_source_status_fixture
    ))]
    let client =
        installed_direct_source_status_shadow::fixture_client(device, port).map_err(client_error)?;
    #[allow(unexpected_cfgs)]
    #[cfg(not(all(
        any(
            all(target_os = "macos", any(target_arch = "aarch64", target_arch = "x86_64")),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64")
            ),
            all(windows, target_arch = "x86_64")
        ),
        feature = "private-direct-source-status-shadow",
        healthmd_installed_direct_source_status_shadow,
        healthmd_installed_direct_source_status_fixture
    )))]
    let client = DirectClient::open().map_err(client_error)?;
    if let Some(job_id) = options.job {
        return match client.job_record(job_id) {
            Ok(record) => {
                let payload = direct_job_payload(&record);
                #[allow(unexpected_cfgs)]
                #[cfg(all(
                    any(
                        all(target_os = "macos", target_arch = "aarch64"),
                        all(
                            target_os = "macos",
                            target_arch = "x86_64",
                            healthmd_installed_direct_job_status_macos_x64_fixture
                        ),
                        all(
                            target_os = "linux",
                            target_env = "gnu",
                            any(target_arch = "aarch64", target_arch = "x86_64"),
                            healthmd_installed_direct_job_status_linux_fixture
                        ),
                        all(windows, target_arch = "x86_64", healthmd_installed_direct_job_status_windows_fixture)
                    ),
                    feature = "private-direct-v1-status-shadow",
                    healthmd_installed_direct_v1_status_shadow
                ))]
                installed_direct_job_status_shadow::observe_v1(&record, &payload).await;
                Ok(payload)
            }
            Err(ClientError::JobNotFound) => {
                let record = client.v2_job_record(job_id).map_err(map_direct_client_error)?;
                let payload = direct_v2_job_payload(&record);
                #[allow(unexpected_cfgs)]
                #[cfg(all(
                    any(
                        all(target_os = "macos", target_arch = "aarch64"),
                        all(
                            target_os = "macos",
                            target_arch = "x86_64",
                            healthmd_installed_direct_job_status_macos_x64_fixture
                        ),
                        all(
                            target_os = "linux",
                            target_env = "gnu",
                            any(target_arch = "aarch64", target_arch = "x86_64"),
                            healthmd_installed_direct_job_status_linux_fixture
                        ),
                        all(windows, target_arch = "x86_64", healthmd_installed_direct_job_status_windows_fixture)
                    ),
                    feature = "private-direct-v2-status-shadow",
                    healthmd_installed_direct_v2_status_shadow
                ))]
                installed_direct_job_status_shadow::observe_v2(&record, &payload).await;
                Ok(payload)
            }
            Err(error) => Err(map_direct_client_error(error)),
        };
    }
    if client
        .paired_devices()
        .await
        .map_err(client_error)?
        .is_empty()
    {
        return Err(CommandError {
            code: "direct_not_paired",
            message: "Run `healthmd direct pair`, then scan its QR from Sync > Direct CLI Access > Scan Pairing QR in the open iPhone app."
                .into(),
        });
    }
    let result = client
        .status(device, port, Duration::from_secs(20))
        .await
        .map_err(map_direct_client_error)?;
    let (source, legacy_iphone) = match &result.status {
        SourceStatus::Ios(iphone) => {
            let source = json!({
                "connected": true,
                "platform": "ios",
                "name": iphone.name,
                "app_active": iphone.app_active,
                "protected_data_available": iphone.protected_data_available,
                "can_trigger_exports": iphone.can_trigger_file_exports,
                "can_trigger_raw_exports": iphone.can_trigger_raw_exports,
                "active_job_id": iphone.active_job_id.as_ref().map(|id| id.0.to_string().to_lowercase()),
                "message": iphone.message
            });
            (source.clone(), source)
        }
        SourceStatus::Android(android) => {
            let products = android
                .available_products
                .iter()
                .map(|product| serde_json::to_value(product).unwrap_or(Value::Null))
                .collect::<Vec<_>>();
            (
                json!({
                    "connected": true,
                    "platform": "android",
                    "name": android.source.display_name,
                    "app_version": android.source.app_version,
                    "app_active": android.app_active,
                    "protected_data_available": android.protected_data_available,
                    "export_in_progress": android.export_in_progress,
                    "available_products": products,
                    "active_job_id": android.active_job_id.map(|id| id.to_string().to_lowercase()),
                    "message": android.message
                }),
                Value::Null,
            )
        }
    };
    let payload = json!({
        "source": source,
        "iphone": legacy_iphone,
        "active_export": Value::Null,
        "wake_window": client.wake_status_value(device, WakeWindow::default()).await,
        "direct_cli": {
            "paired": true,
            "transport": "manual-ip",
            "installation_id": client.identity.installation_id.0.to_string().to_lowercase(),
            "port": result.port,
            "service_type": Value::Null,
            "protocol_version": result.application_protocol_version
        }
    });
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_source_status_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_source_status_fixture
            ),
            all(
                windows,
                target_arch = "x86_64",
                healthmd_installed_direct_source_status_fixture
            )
        ),
        feature = "private-direct-source-status-shadow",
        healthmd_installed_direct_source_status_shadow
    ))]
    installed_direct_source_status_shadow::observe(
        client.identity.installation_id.0,
        device,
        &result,
        &payload,
    )
    .await;
    Ok(payload)
}

#[allow(unexpected_cfgs)]
async fn direct_export(
    options: ExportArgs,
    device: Option<Uuid>,
    port: u16,
) -> Result<CommandSuccess, CommandError> {
    if !(5..=900).contains(&options.timeout) {
        return Err(usage_error(
            "export timeout must be between 5 and 900 seconds",
        ));
    }
    validate_wake_timeout(options.wake)?;
    let source_client = DirectClient::open().map_err(client_error)?;
    let selected_source = source_client
        .selected_source(device)
        .await
        .map_err(client_error)?;
    if selected_source.platform == Some(healthmd_protocol::wire::PeerPlatform::Android) {
        return direct_android_export(
            options,
            selected_source.installation_id.0,
            port,
            source_client,
        )
        .await;
    }
    if !options.raw_mode.raw {
        return direct_file_export(options, device, port, selected_source.installation_id.0).await;
    }
    if options.destination.is_some() {
        return Err(usage_error("--destination cannot be used with --raw"));
    }
    if options.use_device_settings
        || options.profile_id.is_some()
        || options.selection.all_metrics
        || !options.selection.metrics.is_empty()
        || !options.selection.categories.is_empty()
        || !options.selection.objects.is_empty()
        || !options.selection.fields.is_empty()
        || !options.selection.sources.is_empty()
    {
        return Err(usage_error(
            "iOS --raw cannot combine with saved settings, profiles, or selectors; use --full-corpus for the complete supported public metric scope",
        ));
    }
    let (raw_profile, canonical_selection) = if options.raw_mode.full_corpus {
        (
            RawProfile::HealthDataProjection,
            Some(CanonicalSelection {
                metric_ids: Vec::new(),
                categories: Vec::new(),
                source_ids: vec!["apple_health".to_owned()],
                object_paths: vec!["/healthkit_record_archive".to_owned()],
                field_pointers: Vec::new(),
                all_metrics: true,
                detail_level: DetailLevel::Lossless,
            }),
        )
    } else {
        (RawProfile::CanonicalSourceRecordsV1, None)
    };
    let job_id = Uuid::new_v4();
    let created_at = whole_second_now();
    let local_today = Local::now().date_naive();
    let request = ExportRequest {
        protocol_version: 1,
        job_id: SwiftUuid(job_id),
        created_at,
        date_selection: resolve_date_selection(&options.dates, local_today)?,
        settings_policy: SettingsPolicy::RequestedDatesOnly,
        profile_reference: None,
        response_mode: ResponseMode::RawJson,
        raw_profile: Some(raw_profile),
        canonical_selection,
        destination: None,
    };
    let client = DirectClient::open().map_err(client_error)?;
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_export_invocation_linux_fixture
            ),
            all(
                windows,
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_windows_fixture
            )
        ),
        feature = "private-direct-export-invocation-shadow",
        healthmd_installed_direct_export_invocation_shadow
    ))]
    let client = if let Some(comparison) = installed_direct_export_invocation_shadow::admit_v1_export(
        &options,
        selected_source.installation_id.0,
    ) {
        #[cfg(unix)]
        let client = comparison.prepare_v1(client, &request, local_today, None).await;
        #[cfg(windows)]
        comparison.observe_v1(&request, local_today, None).await;
        client
    } else {
        client
    };
    wait_for_wake_window(&client, device, port, options.wake).await?;
    let result = client
        .export_raw(request, device, port, Duration::from_secs(options.timeout))
        .await
        .map_err(map_direct_client_error)?;
    let exit_code = u8::from(result.artifact.status == "partial_success" && !options.allow_partial);
    Ok(CommandSuccess {
        output: CommandOutput::Artifact {
            source: result.artifact.path,
            output: options.output,
        },
        exit_code,
    })
}

#[allow(clippy::too_many_lines)]
#[allow(unexpected_cfgs)]
async fn direct_android_export(
    options: ExportArgs,
    source_id: Uuid,
    port: u16,
    client: DirectClient,
) -> Result<CommandSuccess, CommandError> {
    let local_today = Local::now().date_naive();
    let date_selection = resolve_v2_date_selection(&options.dates, local_today)?;
    let created_at = whole_second_now();
    let expires_at = created_at + ChronoDuration::seconds(healthmd_protocol::JOB_LIFETIME_SECONDS);
    let timeout = Duration::from_secs(options.timeout);
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_export_invocation_linux_fixture
            ),
            all(
                windows,
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_windows_fixture
            )
        ),
        feature = "private-direct-export-invocation-shadow",
        healthmd_installed_direct_export_invocation_shadow
    ))]
    let comparison = installed_direct_export_invocation_shadow::admit(&options, source_id);

    if options.raw_mode.raw {
        if options.destination.is_some() {
            return Err(usage_error("--destination cannot be used with --raw"));
        }
        if options.use_device_settings
            || options.profile_id.is_some()
            || !options.selection.categories.is_empty()
            || !options.selection.objects.is_empty()
            || !options.selection.fields.is_empty()
            || !options.selection.sources.is_empty()
        {
            return Err(usage_error(
                "Android --raw supports --metric/--all-metrics and --provider, but not generated-file settings or canonical selectors",
            ));
        }
        if options.selection.all_metrics && !options.selection.metrics.is_empty() {
            return Err(usage_error(
                "--all-metrics cannot be combined with --metric",
            ));
        }
        if options.raw_mode.full_corpus
            && (options.selection.all_metrics || !options.selection.metrics.is_empty())
        {
            return Err(usage_error(
                "--full-corpus already selects every supported authorized record type; remove --metric/--all-metrics",
            ));
        }
        let provider = options.provider.trim().to_lowercase();
        if provider.is_empty() || provider == "all_connected" {
            return Err(usage_error(
                "Android direct raw export requires one explicit provider such as health_connect",
            ));
        }
        let mut metrics = options.selection.metrics;
        metrics.sort();
        metrics.dedup();
        let scope = if options.selection.all_metrics || metrics.is_empty() {
            v2::RawSnapshotScope::AllAuthorizedSupportedData
        } else {
            v2::RawSnapshotScope::SelectedRecordTypes {
                selected_metric_ids: metrics,
            }
        };
        let request = v2::ExportRequest {
            job_id: Uuid::new_v4(),
            created_at,
            expires_at,
            source_installation_id: source_id,
            date_selection,
            product: v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
                provider_id: provider,
                format: match options.raw_format {
                    RawArtifactFormat::Json => v2::RawSnapshotFormat::Json,
                    RawArtifactFormat::Ndjson => v2::RawSnapshotFormat::Ndjson,
                },
                scope,
                include_exercise_routes: options.raw_mode.full_corpus,
            },
            destination: None,
        };
        #[cfg(all(
            any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(
                    target_os = "macos",
                    target_arch = "x86_64",
                    healthmd_installed_direct_export_invocation_macos_x64_fixture
                ),
                all(
                    target_os = "linux",
                    target_env = "gnu",
                    any(target_arch = "aarch64", target_arch = "x86_64"),
                    healthmd_installed_direct_export_invocation_linux_fixture
                ),
                all(
                    windows,
                    target_arch = "x86_64",
                    healthmd_installed_direct_export_invocation_windows_fixture
                )
            ),
            feature = "private-direct-export-invocation-shadow",
            healthmd_installed_direct_export_invocation_shadow
        ))]
        let client = if let Some(comparison) = comparison {
            #[cfg(unix)]
            let client = comparison.prepare_android_v2(client, &request, local_today).await;
            #[cfg(windows)]
            comparison.observe_v2(&request, local_today).await;
            client
        } else {
            client
        };
        wait_for_wake_window(&client, Some(source_id), port, options.wake).await?;
        let result = client
            .export_android(request, None, Some(source_id), port, timeout)
            .await
            .map_err(map_direct_client_error)?;
        let exit_code =
            u8::from(result.receipt.status == "partial_success" && !options.allow_partial);
        return Ok(CommandSuccess {
            output: CommandOutput::Artifact {
                source: result.receipt.path,
                output: options.output,
            },
            exit_code,
        });
    }

    if options.output.is_some() {
        return Err(usage_error("--output requires --raw"));
    }
    if options.selection.all_metrics
        || !options.selection.metrics.is_empty()
        || !options.selection.categories.is_empty()
        || !options.selection.objects.is_empty()
        || !options.selection.fields.is_empty()
        || !options.selection.sources.is_empty()
    {
        return Err(usage_error(
            "Android generated-file direct export uses saved device selections or a profile; remove CLI selectors",
        ));
    }
    let profile_reference = options
        .profile_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|profile_id| v2::ProfileReference {
            profile_id: profile_id.to_owned(),
            name: None,
        });
    if options
        .profile_id
        .as_deref()
        .is_some_and(|id| id.trim().is_empty())
    {
        return Err(usage_error("--profile requires a non-empty profile ID"));
    }
    if profile_reference.is_some() && options.use_device_settings {
        return Err(usage_error(
            "--profile cannot combine with --use-device-settings; the profile owns the settings scope",
        ));
    }
    let (settings_policy, profile_reference) = match profile_reference {
        Some(reference) => (v2::SettingsPolicy::Profile, Some(reference)),
        None => (v2::SettingsPolicy::SavedDeviceSettings, None),
    };
    let destination_path = options
        .destination
        .ok_or_else(|| usage_error("direct generated-file export requires --destination"))?;
    let destination =
        GeneratedDestination::open(&destination_path).map_err(map_direct_file_error)?;
    let display_name = destination
        .root()
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("Health Exports")
        .to_owned();
    let request = v2::ExportRequest {
        job_id: Uuid::new_v4(),
        created_at,
        expires_at,
        source_installation_id: source_id,
        date_selection,
        product: v2::ExportProduct::GeneratedFilesV1 {
            settings_policy,
            profile_reference,
        },
        destination: Some(v2::DestinationBinding {
            binding_sha256: destination
                .binding_sha256()
                .map_err(map_direct_file_error)?,
            display_name,
        }),
    };
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_export_invocation_linux_fixture
            ),
            all(
                windows,
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_windows_fixture
            )
        ),
        feature = "private-direct-export-invocation-shadow",
        healthmd_installed_direct_export_invocation_shadow
    ))]
    let client = if let Some(comparison) = comparison {
        #[cfg(unix)]
        let client = comparison.prepare_android_v2(client, &request, local_today).await;
        #[cfg(windows)]
        comparison.observe_v2(&request, local_today).await;
        client
    } else {
        client
    };
    wait_for_wake_window(&client, Some(source_id), port, options.wake).await?;
    let result = client
        .export_android(
            request,
            Some(destination.root().to_path_buf()),
            Some(source_id),
            port,
            timeout,
        )
        .await
        .map_err(map_direct_file_error)?;
    Ok(CommandSuccess {
        output: CommandOutput::Artifact {
            source: result.receipt.path,
            output: None,
        },
        exit_code: 0,
    })
}

#[allow(clippy::too_many_lines)]
#[allow(unexpected_cfgs)]
async fn direct_file_export(
    options: ExportArgs,
    device: Option<Uuid>,
    port: u16,
    #[allow(unused_variables)] source_id: Uuid,
) -> Result<CommandSuccess, CommandError> {
    if options.output.is_some() {
        return Err(usage_error("--output requires --raw"));
    }
    if !options.selection.objects.is_empty() || !options.selection.fields.is_empty() {
        return Err(usage_error(
            "--object and --field are available only with extract",
        ));
    }
    let destination = options
        .destination
        .as_ref()
        .ok_or_else(|| usage_error("direct generated-file export requires --destination"))?;
    let destination = GeneratedDestination::open(destination)
        .map_err(map_direct_file_error)?
        .root()
        .to_str()
        .ok_or_else(|| usage_error("--destination must be valid UTF-8"))?
        .to_owned();
    let profile = options
        .profile_id
        .as_deref()
        .map(|profile_id| ProfileReference {
            profile_id: profile_id.trim().to_owned(),
            name: None,
        });
    let job_id = Uuid::new_v4();
    let created_at = whole_second_now();
    let local_today = Local::now().date_naive();
    let invocation = GeneratedFileExportInput {
        dates: operation_date_options(&options.dates),
        selection: operation_selection_options(&options.selection),
        use_device_settings: options.use_device_settings,
        profile,
        destination,
        timeout: Duration::from_secs(options.timeout),
    }
    .build(job_id, created_at, local_today)
    .map_err(operation_input_error)?;
    let client = DirectClient::open().map_err(client_error)?;
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_export_invocation_linux_fixture
            ),
            all(
                windows,
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_windows_fixture
            )
        ),
        feature = "private-direct-export-invocation-shadow",
        healthmd_installed_direct_export_invocation_shadow
    ))]
    let client = if let Some(comparison) =
        installed_direct_export_invocation_shadow::admit_v1_export(&options, source_id)
    {
        #[cfg(unix)]
        let client = comparison
            .prepare_v1(client, &invocation.request, local_today, None)
            .await;
        #[cfg(windows)]
        comparison
            .observe_v1(&invocation.request, local_today, None)
            .await;
        client
    } else {
        client
    };
    wait_for_wake_window(&client, device, port, options.wake).await?;
    let result = client
        .export_files(invocation.request, device, port, invocation.timeout)
        .await
        .map_err(map_direct_file_error)?;
    Ok(CommandSuccess {
        output: CommandOutput::Artifact {
            source: result.receipt.response_path,
            output: None,
        },
        exit_code: 0,
    })
}

#[allow(clippy::too_many_lines)]
#[allow(unexpected_cfgs)]
async fn direct_extract(
    options: ExtractArgs,
    device: Option<Uuid>,
    port: u16,
) -> Result<CommandSuccess, CommandError> {
    if !(5..=900).contains(&options.timeout) {
        return Err(usage_error(
            "extract timeout must be between 5 and 900 seconds",
        ));
    }
    validate_wake_timeout(options.wake)?;
    let normalized = operation_selection_options(&options.selection)
        .extract()
        .map_err(operation_input_error)?;
    let client = DirectClient::open().map_err(client_error)?;
    let selected_source = client
        .selected_source(device)
        .await
        .map_err(map_direct_client_error)?;
    if selected_source.platform == Some(healthmd_protocol::wire::PeerPlatform::Android) {
        return Err(usage_error(
            "canonical extraction is currently available for iOS sources only",
        ));
    }
    let job_id = Uuid::new_v4();
    let created_at = whole_second_now();
    let local_today = Local::now().date_naive();
    let request = ExportRequest {
        protocol_version: 1,
        job_id: SwiftUuid(job_id),
        created_at,
        date_selection: resolve_date_selection(&options.dates, local_today)?,
        settings_policy: SettingsPolicy::RequestedDatesOnly,
        profile_reference: None,
        response_mode: ResponseMode::RawJson,
        raw_profile: Some(RawProfile::HealthDataProjection),
        canonical_selection: Some(normalized.selection),
        destination: None,
    };
    let pointers = normalized.projection_pointers;
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_export_invocation_linux_fixture
            ),
            all(
                windows,
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_windows_fixture
            )
        ),
        feature = "private-direct-export-invocation-shadow",
        healthmd_installed_direct_export_invocation_shadow
    ))]
    let client = if let Some(comparison) = installed_direct_export_invocation_shadow::admit_v1_extract(
        &options,
        selected_source.installation_id.0,
    ) {
        #[cfg(unix)]
        let client = comparison.prepare_v1(client, &request, local_today, Some(&pointers)).await;
        #[cfg(windows)]
        comparison
            .observe_v1(&request, local_today, Some(&pointers))
            .await;
        client
    } else {
        client
    };
    wait_for_wake_window(&client, device, port, options.wake).await?;
    let transfer = client
        .export_raw(request, device, port, Duration::from_secs(options.timeout))
        .await
        .map_err(map_direct_client_error)?;
    if transfer.artifact.status == "partial_success" && !options.allow_partial {
        return Err(CommandError {
            code: "partial_canonical_extraction",
            message:
                "Canonical extraction was incomplete; pass --allow-partial to emit retained data."
                    .into(),
        });
    }
    extraction_output(
        &client,
        job_id,
        &pointers,
        options.format == ExtractionFormat::Jsonl,
        options.output,
    )
    .await
}

async fn extraction_output(
    client: &DirectClient,
    job_id: Uuid,
    pointers: &[String],
    jsonl: bool,
    output: Option<PathBuf>,
) -> Result<CommandSuccess, CommandError> {
    if jsonl {
        #[cfg(all(unix, feature = "private-direct-export-invocation-shadow"))]
        let artifact = client.qualified_v1_extraction_jsonl(job_id, pointers).await;
        #[cfg(not(all(unix, feature = "private-direct-export-invocation-shadow")))]
        let artifact = client.extraction_jsonl(job_id, pointers);
        let artifact = artifact.map_err(map_direct_client_error)?;
        return Ok(CommandSuccess {
            output: CommandOutput::JsonlArtifact {
                source: artifact.path,
                receipt: artifact.receipt_path,
                output,
            },
            exit_code: 0,
        });
    }
    #[cfg(all(unix, feature = "private-direct-export-invocation-shadow"))]
    let artifact = client.qualified_v1_extraction(job_id, pointers).await;
    #[cfg(not(all(unix, feature = "private-direct-export-invocation-shadow")))]
    let artifact = client.extraction(job_id, pointers);
    let artifact = artifact.map_err(map_direct_client_error)?;
    Ok(CommandSuccess {
        output: CommandOutput::Artifact {
            source: artifact.path,
            output,
        },
        exit_code: 0,
    })
}

#[allow(clippy::too_many_lines)]
#[allow(unexpected_cfgs)]
async fn direct_resume(
    options: ResumeArgs,
    device: Option<Uuid>,
    port: u16,
    #[allow(unused_variables)] resume_result: &mut ResumeResultObservation,
) -> Result<CommandSuccess, CommandError> {
    if !(5..=900).contains(&options.timeout) {
        return Err(usage_error(
            "resume timeout must be between 5 and 900 seconds",
        ));
    }
    validate_wake_timeout(options.wake)?;
    let Some(job_id) = options.job_id else {
        return Ok(CommandSuccess::json(guidance::resume()));
    };
    let client = DirectClient::open().map_err(client_error)?;
    match client.v2_job_record(job_id) {
        Ok(record) => {
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                any(
                    all(target_os = "macos", target_arch = "aarch64"),
                    all(
                        target_os = "macos",
                        target_arch = "x86_64",
                        healthmd_installed_direct_resume_result_macos_x64_fixture
                    ),
                    all(
                        target_os = "linux",
                        target_env = "gnu",
                        any(target_arch = "aarch64", target_arch = "x86_64"),
                        healthmd_installed_direct_resume_result_fixture
                    ),
                    all(
                        windows,
                        target_arch = "x86_64",
                        healthmd_installed_direct_resume_result_fixture
                    )
                ),
                feature = "private-direct-resume-planner",
                healthmd_installed_direct_resume_result_shadow
            ))]
            {
                *resume_result = installed_direct_resume_result_shadow::for_v2(&record);
            }
            match &record.request.product {
                v2::ExportProduct::AndroidProviderNativeSnapshotV1 { format, .. } => {
                    let matches_saved = options.format.is_none_or(|requested| {
                        matches!(
                            (requested, format),
                            (ExtractionFormat::Json, v2::RawSnapshotFormat::Json)
                                | (ExtractionFormat::Jsonl, v2::RawSnapshotFormat::Ndjson)
                        )
                    });
                    if !matches_saved {
                        return Err(usage_error(
                            "--format must match the immutable Android raw job format",
                        ));
                    }
                }
                _ if options.format == Some(ExtractionFormat::Jsonl) => {
                    return Err(usage_error(
                        "--format jsonl is available for Android raw snapshot jobs only",
                    ));
                }
                _ => {}
            }
            if record.state.resume_requires_source() {
                let wake_device =
                    pinned_wake_device(device, record.request.source_installation_id)?;
                wait_for_wake_window(&client, Some(wake_device), port, options.wake).await?;
            }
            let timeout = Duration::from_secs(options.timeout);
            #[cfg(all(
                target_os = "macos",
                any(
                    target_arch = "aarch64",
                    all(
                        target_arch = "x86_64",
                        healthmd_installed_direct_resume_planner_macos_x64_fixture
                    )
                ),
                feature = "private-direct-resume-planner",
                healthmd_installed_direct_resume_planner
            ))]
            let result = match (
                installed_direct_resume_planner::for_v2(&record),
                installed_direct_resume_planner::transfer_completion(&record),
            ) {
                (Some(runner), Some(report_completed)) => {
                    let runner = if matches!(
                        record.request.product,
                        v2::ExportProduct::AndroidProviderNativeSnapshotV1 { .. }
                    ) {
                        runner.with_synthetic_raw_prepublication_reporter(report_raw_prepublication)
                    } else {
                        runner
                    };
                    client
                        .resume_android_with_private_transfer(
                            &runner,
                            &record,
                            device,
                            port,
                            timeout,
                            report_completed,
                        )
                        .await
                }
                (Some(planner), None) => {
                    let planner = std::sync::Arc::new(planner);
                    let client = if record.state.resume_requires_source()
                        && matches!(record.request.product, v2::ExportProduct::GeneratedFilesV1 { .. })
                    {
                        client.with_native_android_scoped_note_comparison(
                            planner.clone(),
                            report_scoped_note_comparison,
                        )
                    } else {
                        client
                    };
                    client
                        .resume_android_with_private_recovery(&planner, job_id, device, port, timeout)
                        .await
                }
                (None, _) => client.resume_android(job_id, device, port, timeout).await,
            };
            #[cfg(not(all(
                target_os = "macos",
                any(
                    target_arch = "aarch64",
                    all(
                        target_arch = "x86_64",
                        healthmd_installed_direct_resume_planner_macos_x64_fixture
                    )
                ),
                feature = "private-direct-resume-planner",
                healthmd_installed_direct_resume_planner
            )))]
            let result = client.resume_android(job_id, device, port, timeout).await;
            let result = result.map_err(map_direct_client_error)?;
            #[allow(unexpected_cfgs)]
            #[cfg(all(
                any(
                    all(target_os = "macos", target_arch = "aarch64"),
                    all(
                        target_os = "macos",
                        target_arch = "x86_64",
                        healthmd_installed_direct_resume_result_macos_x64_fixture
                    ),
                    all(
                        target_os = "linux",
                        target_env = "gnu",
                        any(target_arch = "aarch64", target_arch = "x86_64"),
                        healthmd_installed_direct_resume_result_fixture
                    ),
                    all(
                        windows,
                        target_arch = "x86_64",
                        healthmd_installed_direct_resume_result_fixture
                    )
                ),
                feature = "private-direct-resume-planner",
                healthmd_installed_direct_resume_result_shadow
            ))]
            if let Some(observation) = resume_result {
                observation.complete(&result.receipt.status);
            }
            let exit_code =
                u8::from(result.receipt.status == "partial_success" && !options.allow_partial);
            return Ok(CommandSuccess {
                output: CommandOutput::Artifact {
                    source: result.receipt.path,
                    output: options.output,
                },
                exit_code,
            });
        }
        Err(ClientError::JobNotFound) => {}
        Err(error) => return Err(map_direct_client_error(error)),
    }
    let record = client.job_record(job_id).map_err(map_direct_client_error)?;
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_resume_result_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_resume_result_fixture
            ),
            all(
                windows,
                target_arch = "x86_64",
                healthmd_installed_direct_resume_result_fixture
            )
        ),
        feature = "private-direct-resume-planner",
        healthmd_installed_direct_resume_result_shadow
    ))]
    {
        *resume_result = installed_direct_resume_result_shadow::for_v1(&record);
    }
    if record.state.resume_requires_source() {
        // An unbound job (crash window before its first connection) keeps the caller's device
        // selection; a bound job pins the wake preflight to its exact source.
        let wake_device = match record
            .peer_binding
            .as_ref()
            .map(|binding| binding.source_installation_id.0)
        {
            Some(pinned) => Some(pinned_wake_device(device, pinned)?),
            None => device,
        };
        wait_for_wake_window(&client, wake_device, port, options.wake).await?;
    }
    #[cfg(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(
                target_arch = "x86_64",
                healthmd_installed_direct_resume_planner_macos_x64_fixture
            )
        ),
        feature = "private-direct-resume-planner",
        healthmd_installed_direct_resume_planner
    ))]
    let client = match installed_direct_resume_planner::for_v1(&record) {
        Some(planner) => client.with_private_legacy_recovery(planner),
        None => client,
    };
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_export_invocation_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_export_invocation_linux_fixture
            ),
        ),
        feature = "private-direct-export-invocation-shadow",
        healthmd_installed_direct_export_invocation_shadow
    ))]
    let client = installed_direct_export_invocation_shadow::prepare_v1_resume(
        client, &record,
    );
    if record.request.response_mode == ResponseMode::WriteFiles {
        if options.format == Some(ExtractionFormat::Jsonl) {
            return Err(usage_error(
                "--format jsonl is available only when resuming canonical extract jobs",
            ));
        }
        let result = client
            .resume_files(job_id, device, port, Duration::from_secs(options.timeout))
            .await
            .map_err(map_direct_file_error)?;
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(
                    target_os = "macos",
                    target_arch = "x86_64",
                    healthmd_installed_direct_resume_result_macos_x64_fixture
                ),
                all(
                    target_os = "linux",
                    target_env = "gnu",
                    any(target_arch = "aarch64", target_arch = "x86_64"),
                    healthmd_installed_direct_resume_result_fixture
                ),
                all(
                    windows,
                    target_arch = "x86_64",
                    healthmd_installed_direct_resume_result_fixture
                )
            ),
            feature = "private-direct-resume-planner",
            healthmd_installed_direct_resume_result_shadow
        ))]
        if let Some(observation) = resume_result {
            observation.complete("success");
        }
        return Ok(CommandSuccess {
            output: CommandOutput::Artifact {
                source: result.receipt.response_path,
                output: options.output,
            },
            exit_code: 0,
        });
    }
    let projection_pointers =
        (record.request.raw_profile == Some(RawProfile::HealthDataProjection)).then(|| {
            let selection = record.request.canonical_selection.as_ref();
            let mut pointers = selection
                .map(|value| value.object_paths.clone())
                .unwrap_or_default();
            if let Some(selection) = selection {
                pointers.extend(selection.field_pointers.clone());
            }
            pointers.sort();
            pointers.dedup();
            pointers
        });
    let result = client
        .resume_raw(job_id, device, port, Duration::from_secs(options.timeout))
        .await
        .map_err(map_direct_client_error)?;
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_resume_result_macos_x64_fixture
            ),
            all(
                target_os = "linux",
                target_env = "gnu",
                any(target_arch = "aarch64", target_arch = "x86_64"),
                healthmd_installed_direct_resume_result_fixture
            ),
            all(
                windows,
                target_arch = "x86_64",
                healthmd_installed_direct_resume_result_fixture
            )
        ),
        feature = "private-direct-resume-planner",
        healthmd_installed_direct_resume_result_shadow
    ))]
    if let Some(observation) = resume_result {
        observation.complete(&result.artifact.status);
    }
    if let Some(pointers) = projection_pointers {
        if result.artifact.status == "partial_success" && !options.allow_partial {
            return Err(CommandError {
                code: "partial_canonical_extraction",
                message: "Canonical extraction was incomplete; rerun resume with --allow-partial to emit retained data."
                    .into(),
            });
        }
        return extraction_output(
            &client,
            job_id,
            &pointers,
            options.format == Some(ExtractionFormat::Jsonl),
            options.output,
        )
        .await;
    }
    if options.format == Some(ExtractionFormat::Jsonl) {
        return Err(usage_error(
            "--format jsonl is available only when resuming canonical extract jobs",
        ));
    }
    let exit_code = u8::from(result.artifact.status == "partial_success" && !options.allow_partial);
    Ok(CommandSuccess {
        output: CommandOutput::Artifact {
            source: result.artifact.path,
            output: options.output,
        },
        exit_code,
    })
}

#[allow(unexpected_cfgs)]
async fn direct_cancel(
    options: JobArgs,
    device: Option<Uuid>,
    port: u16,
    #[allow(unused_variables)] error_context: &guidance::ErrorContext,
    #[allow(unused_variables)] cancellation_result: &mut CancellationResultObservation,
) -> Result<Value, CommandError> {
    validate_wake_timeout(options.wake)?;
    let Some(job_id) = options.job_id else {
        return Ok(guidance::cancel());
    };
    let client = DirectClient::open().map_err(client_error)?;
    #[cfg(all(
        any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(
                target_os = "macos",
                target_arch = "x86_64",
                healthmd_installed_direct_cancellation_macos_x64_fixture
            ),
            all(windows, target_arch = "x86_64", healthmd_installed_direct_cancellation_fixture)
        ),
        feature = "private-direct-cancellation-shadow",
        healthmd_installed_direct_cancellation_shadow
    ))]
    let mut comparison = None;
    let outcome = async {
        match client.v2_job_record(job_id) {
            Ok(record) => {
                #[cfg(all(
                    any(
                        all(target_os = "macos", target_arch = "aarch64"),
                        all(
                            target_os = "macos",
                            target_arch = "x86_64",
                            healthmd_installed_direct_cancellation_macos_x64_fixture
                        ),
                        all(windows, target_arch = "x86_64", healthmd_installed_direct_cancellation_fixture)
                    ),
                    feature = "private-direct-cancellation-shadow",
                    healthmd_installed_direct_cancellation_shadow
                ))]
                {
                    comparison = installed_direct_cancellation_shadow::admit(
                        2,
                        job_id,
                        record.state,
                        &record,
                    );
                }
                let wake_device =
                    pinned_wake_device(device, record.request.source_installation_id)?;
                let already_terminal = record.state.is_terminal();
                if !already_terminal {
                    // Preserve the existing cross-process contract: persist the explicit cancellation
                    // before opening a second listener, so an active export that owns the port can
                    // deliver it.
                    client
                        .request_android_job_cancellation(job_id, Some(wake_device))
                        .map_err(map_direct_client_error)?;
                    if let Err(error) =
                        wait_for_wake_window(&client, Some(wake_device), port, options.wake).await
                    {
                        // The durable marker is already persisted, so local wait expiry or
                        // interruption reports the truthful pending state, never terminal cancellation.
                        if matches!(
                            error.code,
                            "direct_wake_window_expired" | "direct_wait_cancelled"
                        ) {
                            return Err(map_direct_client_error(ClientError::CancellationPending(
                                job_id,
                            )));
                        }
                        return Err(error);
                    }
                }
                client
                    .cancel_android_job(job_id, Some(wake_device), port, Duration::from_secs(20))
                    .await
                    .map_err(map_direct_client_error)?;
                let current = client
                    .v2_job_record(job_id)
                    .map_err(map_direct_client_error)?;
                let status =
                    serde_json::to_value(current.state).unwrap_or_else(|_| json!("unknown"));
                Ok(json!({
                    "job_id": job_id.to_string().to_lowercase(),
                    "status": status,
                    "cancellation_applied": !already_terminal
                }))
            }
            Err(ClientError::JobNotFound) => {
                let record = client.job_record(job_id).map_err(map_direct_client_error)?;
                #[cfg(all(
                    any(
                        all(target_os = "macos", target_arch = "aarch64"),
                        all(
                            target_os = "macos",
                            target_arch = "x86_64",
                            healthmd_installed_direct_cancellation_macos_x64_fixture
                        ),
                        all(windows, target_arch = "x86_64", healthmd_installed_direct_cancellation_fixture)
                    ),
                    feature = "private-direct-cancellation-shadow",
                    healthmd_installed_direct_cancellation_shadow
                ))]
                {
                    comparison = installed_direct_cancellation_shadow::admit(
                        1,
                        job_id,
                        record.state,
                        &record,
                    );
                }
                #[cfg(all(
                    any(
                        all(target_os = "macos", target_arch = "aarch64"),
                        all(
                            target_os = "macos",
                            target_arch = "x86_64",
                            healthmd_installed_direct_export_invocation_macos_x64_fixture
                        ),
                        all(
                            target_os = "linux",
                            target_env = "gnu",
                            any(target_arch = "aarch64", target_arch = "x86_64"),
                            healthmd_installed_direct_export_invocation_linux_fixture
                        ),
                    ),
                    feature = "private-direct-export-invocation-shadow",
                    healthmd_installed_direct_export_invocation_shadow
                ))]
                let client = installed_direct_export_invocation_shadow::prepare_v1_cancel(client, &record);
                let delivery_device = if record.state.is_terminal() {
                    device
                } else {
                    let pinned_device = record
                        .peer_binding
                        .as_ref()
                        .map(|binding| binding.source_installation_id.0)
                        .ok_or_else(|| {
                            map_direct_client_error(ClientError::JobNotResumable(
                                job_id,
                                "unbound".into(),
                            ))
                        })?;
                    let wake_device = pinned_wake_device(device, pinned_device)?;
                    client
                        .request_job_cancellation(job_id, Some(wake_device))
                        .map_err(map_direct_client_error)?;
                    if let Err(error) =
                        wait_for_wake_window(&client, Some(wake_device), port, options.wake).await
                    {
                        // The durable marker is already persisted, so local wait expiry or
                        // interruption reports the truthful pending state, never terminal cancellation.
                        if matches!(
                            error.code,
                            "direct_wake_window_expired" | "direct_wait_cancelled"
                        ) {
                            return Err(map_direct_client_error(ClientError::CancellationPending(
                                job_id,
                            )));
                        }
                        return Err(error);
                    }
                    Some(wake_device)
                };
                client
                    .cancel_job(job_id, delivery_device, port, Duration::from_secs(20))
                    .await
                    .map_err(map_direct_client_error)?;
                Ok(json!({
                    "job_id": job_id.to_string().to_lowercase(),
                    "status": "cancelled"
                }))
            }
            Err(error) => Err(map_direct_client_error(error)),
        }
    }
    .await;
    #[cfg(all(
        target_os = "macos",
        any(
            target_arch = "aarch64",
            all(
                target_arch = "x86_64",
                healthmd_installed_direct_cancellation_macos_x64_fixture
            )
        ),
        feature = "private-direct-cancellation-shadow",
        healthmd_installed_direct_cancellation_shadow
    ))]
    if let Some(comparison) = comparison {
        comparison.observe(outcome.as_ref(), error_context).await;
    }
    #[allow(unexpected_cfgs)]
    #[cfg(all(
        windows,
        target_arch = "x86_64",
        feature = "private-direct-cancellation-shadow",
        healthmd_installed_direct_cancellation_shadow,
        healthmd_installed_direct_cancellation_fixture
    ))]
    {
        *cancellation_result = comparison;
    }
    outcome
}

fn operation_date_options(options: &DateArgs) -> OperationDateOptions {
    OperationDateOptions {
        yesterday: options.yesterday,
        last: options.last,
        from: options.from.clone(),
        to: options.to.clone(),
        all: options.all,
    }
}

fn operation_selection_options(options: &SelectionArgs) -> SelectionOptions {
    SelectionOptions {
        metric_ids: options.metrics.clone(),
        categories: options.categories.clone(),
        all_metrics: options.all_metrics,
        detail: match options.detail {
            Detail::Summary => SelectionDetail::Summary,
            Detail::Lossless => SelectionDetail::Lossless,
        },
        object_paths: options.objects.clone(),
        field_pointers: options.fields.clone(),
        source_ids: options.sources.clone(),
    }
}

fn operation_input_error(OperationInputError { message, .. }: OperationInputError) -> CommandError {
    usage_error(message)
}

fn resolve_date_selection(
    options: &DateArgs,
    local_today: chrono::NaiveDate,
) -> Result<DateSelection, CommandError> {
    operation_date_options(options)
        .resolve(local_today)
        .map_err(operation_input_error)
}

fn resolve_v2_date_selection(
    options: &DateArgs,
    local_today: chrono::NaiveDate,
) -> Result<v2::DateSelection, CommandError> {
    match resolve_date_selection(options, local_today)? {
        DateSelection::Exact(exact) => Ok(v2::DateSelection::Exact {
            start_date: exact.start,
            end_date: exact.end,
        }),
        DateSelection::AllAvailable(_) => Ok(v2::DateSelection::AllAvailable),
    }
}

fn whole_second_now() -> chrono::DateTime<Utc> {
    Utc::now().with_nanosecond(0).unwrap_or_else(Utc::now)
}

fn direct_job_payload(record: &JobRecord) -> Value {
    let status = serde_json::to_value(record.state)
        .ok()
        .and_then(|value| value.as_str().map(ToOwned::to_owned))
        .unwrap_or_else(|| "unknown".into());
    let mut payload = json!({
        "job_id": record.request.job_id.0.to_string().to_lowercase(),
        "status": status,
        "created_at": record.created_at.to_rfc3339_opts(SecondsFormat::Millis, true),
        "updated_at": record.updated_at.to_rfc3339_opts(SecondsFormat::Millis, true),
        "expires_at": record.expires_at.to_rfc3339_opts(SecondsFormat::Millis, true),
        "processed_days": record.processed_days,
        "committed_partitions": record.committed_partitions,
        "committed_bytes": record.committed_bytes,
        "message": direct_job_status_message(record.state),
        "resumable": !record.state.is_terminal() && record.state != JobState::CancellationPending
    });
    if let Some(object) = payload.as_object_mut() {
        if let Some(total) = record.total_days {
            object.insert("total_days".into(), json!(total));
        }
        if let Some(session) = record.session_id {
            object.insert(
                "session_id".into(),
                json!(session.0.to_string().to_lowercase()),
            );
        }
        if let Some(destination) = &record.request.destination {
            object.insert("destination_path".into(), json!(destination.root_path));
        }
        if let Some(failure) = &record.failure {
            object.insert(
                "failure".into(),
                json!({
                    "reason": serde_json::to_value(failure.reason).unwrap_or(Value::Null),
                    "message": "The iPhone export failed."
                }),
            );
        }
    }
    payload
}

fn direct_v2_job_payload(record: &healthmd_client::v2_job::V2JobRecord) -> Value {
    let status = serde_json::to_value(record.state)
        .ok()
        .and_then(|value| value.as_str().map(ToOwned::to_owned))
        .unwrap_or_else(|| "unknown".into());
    json!({
        "application_protocol_version": 2,
        "platform": "android",
        "job_id": record.request.job_id.to_string().to_lowercase(),
        "product_id": record.request.product.product_id(),
        "status": status,
        "created_at": record.request.created_at.to_rfc3339_opts(SecondsFormat::Secs, true),
        "updated_at": record.updated_at.to_rfc3339_opts(SecondsFormat::Secs, true),
        "expires_at": record.request.expires_at.to_rfc3339_opts(SecondsFormat::Secs, true),
        "committed_partitions": record.committed_partitions,
        "committed_bytes": record.committed_bytes,
        "message": direct_job_status_message(record.state),
        "destination_path": record.destination_root,
        "failure": record.failure.as_ref().map(|failure| json!({
            "job_id": failure.job_id,
            "code": failure.code,
            "phase": failure.phase,
            "retryable": failure.retryable,
            "public_message": "The Android export failed.",
            "details": {}
        })),
        "resumable": !record.state.is_terminal() && record.state != JobState::CancellationPending
    })
}

const fn direct_job_status_message(state: JobState) -> &'static str {
    match state {
        JobState::Queued => "Direct export is queued.",
        JobState::Connecting => "Waiting for the paired source to connect.",
        JobState::Sent => "The direct export request was sent.",
        JobState::Accepted => "The paired source accepted the direct export.",
        JobState::Preparing => "The paired source is preparing the direct export.",
        JobState::Transferring => "Direct export transfer is in progress.",
        JobState::Paused => "Direct export is paused and can be resumed.",
        JobState::AwaitingPeerAcknowledgement => {
            "Direct export is awaiting source acknowledgement."
        }
        JobState::CancellationPending => "Direct export cancellation is pending acknowledgement.",
        JobState::Completed => "Direct export completed.",
        JobState::Failed => "Direct export failed.",
        JobState::Cancelled => "Direct export was cancelled.",
    }
}

fn write_text_stdout(text: &str) -> io::Result<()> {
    let mut stdout = io::stdout().lock();
    stdout.write_all(text.as_bytes())?;
    stdout.flush()
}

fn write_json_stdout(value: &Value) -> io::Result<()> {
    let mut stdout = io::stdout().lock();
    serde_json::to_writer_pretty(&mut stdout, value).map_err(io::Error::other)?;
    stdout.write_all(b"\n")?;
    stdout.flush()
}

fn write_value_stdout(value: &Value, output_mode: output::OutputMode) -> io::Result<()> {
    match output_mode {
        output::OutputMode::Human => write_text_stdout(&output::render(
            value,
            output::color_enabled(io::stdout().is_terminal()),
        )),
        output::OutputMode::Json => write_json_stdout(value),
    }
}

async fn emit_output(
    output: CommandOutput,
    output_mode: output::OutputMode,
    _exit_code: u8,
) -> io::Result<()> {
    match output {
        CommandOutput::Json(value) => write_value_stdout(&value, output_mode),
        #[allow(unexpected_cfgs)]
        #[cfg(all(
            target_os = "macos",
            any(
                target_arch = "aarch64",
                all(target_arch = "x86_64", healthmd_installed_agent_ingest_macos_x64_fixture)
            ),
            healthmd_installed_agent_ingest_shadow
        ))]
        CommandOutput::ComparedAgentData(value, pending) => {
            write_value_stdout(&value, output_mode)?;
            pending.after_native_output().await;
            Ok(())
        }
        #[allow(unexpected_cfgs)]
        #[cfg(all(
    any(unix, all(windows, target_arch = "x86_64", feature = "private-mcp-encrypted-fixture")),
    feature = "private-direct-query-shadow",
    healthmd_installed_direct_v3_query_output
))]
        CommandOutput::ComparedQuery(value, pending) => {
            use healthmd_cli::query_shadow::{PublishedQueryOutput, QueryComparison, QueryTerminalPresentation};
            let columns = std::env::var("COLUMNS").ok();
            let terminal = io::stdout().is_terminal();
            let presentation = (output_mode == output::OutputMode::Human).then(|| QueryTerminalPresentation {
                terminal,
                color: output::color_enabled(terminal),
                columns: columns.as_deref(),
            });
            let rendered = if let Some(presentation) = presentation {
                output::render(&value, presentation.color)
            } else {
                let mut rendered = serde_json::to_string_pretty(&value).map_err(io::Error::other)?;
                rendered.push('\n');
                rendered
            };
            write_text_stdout(&rendered)?;
            let QueryOutputObservation {
                runner, argv, capture, #[cfg(windows)] store,
            } = *pending;
            let published = PublishedQueryOutput { bytes: rendered.as_bytes(), exit: _exit_code, presentation };
            let outcome = capture.compare_output(
                &runner, &argv, published, &tokio_util::sync::CancellationToken::new(),
            ).await;
            let label = match outcome {
                QueryComparison::Match => "match",
                QueryComparison::Mismatch => "mismatch",
                QueryComparison::Unavailable => "unavailable",
                QueryComparison::Skipped => return Ok(()),
            };
            #[cfg(unix)]
            let _ = writeln!(io::stderr().lock(), "healthmd Direct v3 query output: {label}");
            #[cfg(windows)]
            if let Ok(store) = store.lock() {
                store.report(healthmd_client::direct::WindowsSettledResultRole::DirectQueryOutput, label);
            }
            Ok(())
        }
        CommandOutput::JsonlArtifact {
            source,
            receipt,
            output: Some(destination),
        } => {
            atomic_private_copy(&source, &destination)?;
            atomic_private_copy(&receipt, &receipt_output_path(&destination))
        }
        CommandOutput::JsonlArtifact {
            source,
            receipt,
            output: None,
        } => {
            let mut data = fs::File::open(source)?;
            let mut stdout = io::stdout().lock();
            io::copy(&mut data, &mut stdout)?;
            stdout.flush()?;
            let mut receipt = fs::File::open(receipt)?;
            let mut stderr = io::stderr().lock();
            io::copy(&mut receipt, &mut stderr)?;
            stderr.flush()
        }
        CommandOutput::Artifact {
            source,
            output: Some(destination),
        } => atomic_private_copy(&source, &destination),
        CommandOutput::Artifact {
            source,
            output: None,
        } => {
            let mut input = fs::File::open(source)?;
            let mut stdout = io::stdout().lock();
            io::copy(&mut input, &mut stdout)?;
            stdout.flush()
        }
    }
}

fn receipt_output_path(destination: &Path) -> PathBuf {
    let mut value = destination.as_os_str().to_owned();
    value.push(".receipt.json");
    PathBuf::from(value)
}

fn atomic_private_copy(source: &Path, destination: &Path) -> io::Result<()> {
    let parent = destination
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let expected_bytes = fs::metadata(source)?.len();
    let layout = healthmd_client::storage::StorageLayout::discover()
        .map_err(|_| io::Error::other("output storage reservation failed"))?;
    let _output_reservation =
        healthmd_client::reserve_output_capacity(&layout.root, parent, expected_bytes)
            .map_err(|_| io::Error::other("output storage reservation failed"))?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    fs2::FileExt::allocate(temporary.as_file(), expected_bytes)?;
    let mut input = fs::File::open(source)?;
    let copied = io::copy(&mut input, &mut temporary)?;
    if copied != expected_bytes {
        return Err(io::Error::other("output source changed during copy"));
    }
    temporary.as_file().set_len(expected_bytes)?;
    temporary.as_file().sync_all()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    temporary
        .persist(destination)
        .map_err(|error| error.error)?;
    Ok(())
}

fn generate_pairing_code(digit_count: usize) -> Result<String, CommandError> {
    healthmd_cli::pairing::generate_numeric_code(digit_count).map_err(|_| CommandError {
        code: "secure_random_unavailable",
        message: "the operating system could not generate a secure pairing code".into(),
    })
}

fn print_pairing_qr(addresses: &[LocalAddress], port: u16, pairing_code: &str) {
    let Some(address) = preferred_pairing_address(addresses) else {
        return;
    };
    let link = pairing_link(&address.address, port, pairing_code);
    let Ok(code) = QrCode::new(link.as_bytes()) else {
        return;
    };
    let rendered = code.render::<unicode::Dense1x2>().quiet_zone(true).build();
    eprintln!(
        "In foreground Health.md on iOS or Android, open Direct CLI Access, tap Scan Pairing QR, and scan this image:\n{rendered}"
    );
}

fn usage_error(message: &str) -> CommandError {
    CommandError {
        code: "invalid_request",
        message: message.into(),
    }
}

#[allow(clippy::needless_pass_by_value)]
fn client_error(error: ClientError) -> CommandError {
    let code = match error {
        ClientError::InvalidTrustState => "direct_trust_invalid",
        ClientError::CredentialMutationOutcomeUnknown => "direct_storage_outcome_unknown",
        _ => "direct_storage_unavailable",
    };
    direct_error(code, error)
}

#[allow(clippy::needless_pass_by_value)]
fn map_direct_pair_error(error: ClientError) -> CommandError {
    let code = match error {
        ClientError::InvalidTrustState => "direct_trust_invalid",
        ClientError::CredentialStore(_) => "direct_storage_unavailable",
        ClientError::CredentialMutationOutcomeUnknown => "direct_storage_outcome_unknown",
        _ => "direct_pairing_failed",
    };
    direct_error(code, error)
}

#[allow(clippy::needless_pass_by_value)]
fn map_direct_file_error(error: ClientError) -> CommandError {
    if matches!(error, ClientError::InvalidTransfer(_)) {
        return direct_error("invalid_direct_file_receipt", error);
    }
    map_direct_client_error(error)
}

#[allow(clippy::needless_pass_by_value)]
fn map_direct_client_error(error: ClientError) -> CommandError {
    if let ClientError::ExportRejected(rejection) = &error {
        return CommandError {
            code: "direct_export_rejected",
            message: rejection.to_string(),
        };
    }
    let code = match error {
        ClientError::JobNotFound => "job_not_found",
        ClientError::JobExpired => "job_expired",
        ClientError::JobBusy(_) => "direct_job_busy",
        ClientError::InvalidTrustState => "direct_trust_invalid",
        ClientError::CredentialStore(_) => "direct_storage_unavailable",
        ClientError::CredentialMutationOutcomeUnknown => "direct_storage_outcome_unknown",
        ClientError::DeviceSelectionRequired(_) => "direct_device_selection_required",
        ClientError::DeviceNotPaired(_) => "direct_device_not_paired",
        ClientError::ExportPaused(_) => "direct_export_paused",
        ClientError::CancellationPending(_) => "direct_cancellation_pending",
        ClientError::JobNotResumable(_, _) => "direct_job_not_resumable",
        ClientError::InvalidTransfer(_) => "invalid_direct_response",
        ClientError::Cancelled => "cancelled",
        _ => "direct_source_unavailable",
    };
    direct_error(code, error)
}

fn direct_error(code: &'static str, _error: impl std::fmt::Display) -> CommandError {
    let message = match code {
        "direct_pairing_failed" => {
            "Direct pairing failed. Verify the one-time code and source app."
        }
        "direct_trust_invalid" => {
            "The saved direct trust state is invalid. Reset trust explicitly before pairing again."
        }
        "direct_storage_unavailable" => {
            "The native credential or private state store is unavailable."
        }
        "direct_storage_outcome_unknown" => {
            "A native credential mutation may have completed. Inspect pairing state before retrying."
        }
        "direct_job_busy" => "Another process is using this durable direct job.",
        "direct_device_selection_required" => {
            "More than one mobile source is paired. Select one explicitly."
        }
        "direct_device_not_paired" => "The selected mobile source is not paired.",
        "direct_export_paused" => "The durable direct export paused and can be resumed.",
        "direct_cancellation_pending" => {
            "Cancellation is pending delivery to the authenticated mobile source."
        }
        "direct_job_not_resumable" => {
            "The durable direct job cannot resume from its current state."
        }
        "invalid_direct_file_receipt" => "The generated-file receipt failed integrity validation.",
        "invalid_direct_response" => {
            "The mobile source returned an invalid or rejected direct response."
        }
        "job_not_found" => "The durable direct job was not found.",
        "job_expired" => "The durable direct job expired after seven days.",
        "cancelled" => "The direct export was cancelled.",
        "direct_wait_cancelled" => "The local direct mobile wait was cancelled.",
        _ => "The direct mobile source is unavailable.",
    };
    CommandError {
        code,
        message: message.into(),
    }
}

const fn command_name(command: &Command) -> &'static str {
    match command {
        Command::Status(_) => "status",
        Command::Export(_) => "export",
        Command::Extract(_) => "extract",
        Command::Query(_) => "query",
        Command::Resume(_) => "resume",
        Command::Cancel(_) => "cancel",
        Command::Direct(DirectArgs {
            command: Some(DirectCommand::Pair(_)),
        }) => "direct pair",
        Command::Direct(DirectArgs {
            command: Some(DirectCommand::Devices),
        }) => "direct devices",
        Command::Direct(DirectArgs {
            command: Some(DirectCommand::Unpair { .. }),
        }) => "direct unpair",
        Command::Direct(DirectArgs {
            command: Some(DirectCommand::ResetTrust { .. }),
        }) => "direct reset-trust",
        Command::Direct(DirectArgs { command: None }) => "direct",
        Command::Data(DataArgs {
            command: Some(DataCommand::Import(_)),
        }) => "data import",
        Command::Data(DataArgs {
            command: Some(DataCommand::Ingest(_)),
        }) => "data ingest",
        Command::Data(DataArgs {
            command: Some(DataCommand::IngestServe(_)),
        }) => "data ingest-serve",
        Command::Data(DataArgs { command: None }) => "data",
        Command::Mcp(McpArgs {
            command: Some(McpCommand::Serve(_)),
        }) => "mcp serve",
        Command::Mcp(McpArgs {
            command: Some(McpCommand::ServeReadOnly(_)),
        }) => "mcp serve-read-only",
        Command::Mcp(McpArgs {
            command: Some(McpCommand::ServeData(_)),
        }) => "mcp serve-data",
        #[cfg(feature = "streamable-http")]
        Command::Mcp(McpArgs {
            command: Some(McpCommand::ServeHttp(_)),
        }) => "mcp serve-http",
        Command::Mcp(McpArgs {
            command: Some(McpCommand::Schema(_)),
        }) => "mcp schema",
        Command::Mcp(McpArgs { command: None }) => "mcp",
        Command::Setup(SetupArgs {
            command: Some(SetupCommand::Codex(_)),
        }) => "setup codex",
        Command::Setup(SetupArgs { command: None }) => "setup",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_query_catalog_shadow_requires_exact_piped_json_discovery() {
        for (words, allowed) in [
            (&["--json", "query"][..], true),
            (&["query", "--json"][..], false),
            (&["query"][..], false),
            (&["--json", "query", "healthmd_sleep_sessions"][..], false),
            (
                &[
                    "--json",
                    "query",
                    "healthmd_sleep_sessions",
                    "--arguments",
                    "{}",
                ][..],
                false,
            ),
            (&["--json", "query", "--timeout", "5"][..], false),
            (
                &["--json", "mcp", "schema", "--data", "healthmd_data_catalog"][..],
                false,
            ),
        ] {
            let args = words
                .iter()
                .copied()
                .map(std::ffi::OsString::from)
                .collect::<Vec<_>>();
            let cli = Cli::try_parse_from(std::iter::once("healthmd").chain(words.iter().copied()))
                .expect("fixture CLI arguments parse");
            assert_eq!(
                offline_query_catalog_shadow_eligible(&args, &cli, output::OutputMode::Json, false),
                allowed,
                "{words:?}",
            );
            assert!(!offline_query_catalog_shadow_eligible(
                &args,
                &cli,
                output::OutputMode::Json,
                true,
            ));
            assert!(!offline_query_catalog_shadow_eligible(
                &args,
                &cli,
                output::OutputMode::Human,
                false,
            ));
        }
    }

    #[test]
    fn ingest_gateway_defaults_to_loopback_8791_and_accepts_explicit_bind() {
        for (extra, expected) in [
            (vec![], "127.0.0.1:8791"),
            (vec!["--bind", "127.0.0.1:48401"], "127.0.0.1:48401"),
        ] {
            let mut args = vec![
                "healthmd",
                "data",
                "ingest-serve",
                "--database",
                "/private/agent.sqlite",
            ];
            args.extend(extra);
            let cli = Cli::try_parse_from(args).unwrap();
            let Command::Data(DataArgs {
                command: Some(DataCommand::IngestServe(options)),
            }) = cli.command
            else {
                panic!("expected ingest-serve arguments");
            };
            assert_eq!(options.bind.to_string(), expected);
        }
    }

    fn empty_dates() -> DateArgs {
        DateArgs {
            yesterday: false,
            last: None,
            from: None,
            to: None,
            all: false,
        }
    }

    #[test]
    fn date_ranges_are_exclusive_and_bounded() {
        let today = chrono::NaiveDate::from_ymd_opt(2026, 7, 25).unwrap();
        assert!(resolve_date_selection(&empty_dates(), today).is_err());
        let mut conflicting = empty_dates();
        conflicting.all = true;
        conflicting.yesterday = true;
        assert!(resolve_date_selection(&conflicting, today).is_err());
        let mut incomplete = empty_dates();
        incomplete.from = Some("2026-07-01".into());
        assert!(resolve_date_selection(&incomplete, today).is_err());
        let mut zero = empty_dates();
        zero.last = Some(0);
        assert!(resolve_date_selection(&zero, today).is_err());
        let exact = DateArgs {
            from: Some("2026-07-01".into()),
            to: Some("2026-07-24".into()),
            ..empty_dates()
        };
        assert_eq!(
            resolve_date_selection(&exact, today).unwrap(),
            DateSelection::Exact(healthmd_protocol::models::ExactDateSelection {
                start: "2026-07-01".into(),
                end: "2026-07-24".into(),
            })
        );
    }

    #[test]
    fn canonical_pointer_validation_rejects_ambiguous_escapes() {
        assert!(healthmd_operations::validate_canonical_pointer("/sleep/samples/0").is_ok());
        assert!(healthmd_operations::validate_canonical_pointer("/a~1b/~0key").is_ok());
        assert!(healthmd_operations::validate_canonical_pointer("sleep").is_err());
        assert!(healthmd_operations::validate_canonical_pointer("/bad~2escape").is_err());
        assert!(healthmd_operations::validate_canonical_pointer("/bad~").is_err());
    }

    #[test]
    fn jsonl_receipt_path_is_appended_without_replacing_extension() {
        assert_eq!(
            receipt_output_path(Path::new("health.jsonl")),
            PathBuf::from("health.jsonl.receipt.json")
        );
    }

    #[test]
    fn shared_pairing_link_is_exact_and_ephemeral() {
        assert_eq!(
            pairing_link("192.168.1.42", 17_647, "12345678901234567890"),
            "healthmd://direct-cli/pair?host=192.168.1.42&port=17647&code=12345678901234567890"
        );
    }

    #[test]
    fn tailscale_carrier_grade_nat_range_is_detected() {
        assert!(healthmd_cli::pairing::is_tailscale_ipv4([100, 64, 0, 1]));
        assert!(healthmd_cli::pairing::is_tailscale_ipv4([
            100, 127, 255, 254
        ]));
        assert!(!healthmd_cli::pairing::is_tailscale_ipv4([100, 128, 0, 1]));
        assert!(!healthmd_cli::pairing::is_tailscale_ipv4([192, 168, 1, 2]));
    }

    #[test]
    fn android_raw_options_and_generic_settings_alias_parse() {
        let parsed = Cli::try_parse_from([
            "healthmd",
            "export",
            "--raw",
            "--yesterday",
            "--provider",
            "health_connect",
            "--raw-format",
            "ndjson",
        ])
        .unwrap();
        let Command::Export(options) = parsed.command else {
            panic!("expected export command");
        };
        assert!(options.raw_mode.raw);
        assert_eq!(options.provider, "health_connect");
        assert_eq!(options.raw_format, RawArtifactFormat::Ndjson);

        let alias = Cli::try_parse_from([
            "healthmd",
            "export",
            "--yesterday",
            "--destination",
            "/tmp",
            "--use-iphone-settings",
        ])
        .unwrap();
        let Command::Export(options) = alias.command else {
            panic!("expected export command");
        };
        assert!(options.use_device_settings);
    }

    #[test]
    fn shared_and_legacy_pairing_code_overrides_parse() {
        let parsed = Cli::try_parse_from([
            "healthmd",
            "direct",
            "pair",
            "--pairing-code",
            "123456",
            "--shared-pairing-code",
            "12345678901234567890",
        ])
        .unwrap();
        let Command::Direct(DirectArgs {
            command: Some(DirectCommand::Pair(options)),
        }) = parsed.command
        else {
            panic!("expected direct pair command");
        };
        assert_eq!(options.pairing_code.as_deref(), Some("123456"));
        assert_eq!(
            options.shared_pairing_code.as_deref(),
            Some("12345678901234567890")
        );
        assert!(options.android_pairing_code.is_none());
    }

    #[test]
    fn v2_dates_use_explicit_platform_neutral_shape() {
        let exact = DateArgs {
            from: Some("2026-07-01".into()),
            to: Some("2026-07-24".into()),
            ..empty_dates()
        };
        assert_eq!(
            resolve_v2_date_selection(&exact, Local::now().date_naive()).unwrap(),
            v2::DateSelection::Exact {
                start_date: "2026-07-01".into(),
                end_date: "2026-07-24".into(),
            }
        );
    }

    #[test]
    fn archive_alias_requests_lossless_detail() {
        let (pointer, category, lossless) =
            healthmd_operations::canonical_object_path("archive").unwrap();
        assert_eq!(pointer, "/healthkit_record_archive");
        assert_eq!(category, None);
        assert!(lossless);
    }

    #[test]
    fn fresh_install_welcome_is_concise_and_actionable() {
        assert!(WELCOME_TEXT.starts_with("Health.md CLI "));
        assert!(WELCOME_TEXT.contains("healthmd direct pair"));
        assert!(WELCOME_TEXT.contains("healthmd setup codex"));
        assert!(WELCOME_TEXT.contains("healthmd status"));
        assert!(WELCOME_TEXT.contains("healthmd --help"));
        assert!(!WELCOME_TEXT.contains("Usage:"));
        assert!(!WELCOME_TEXT.contains("invalid_request"));
    }

    #[test]
    fn generic_help_routes_typed_queries_and_shows_the_sleep_shape() {
        use clap::CommandFactory as _;

        let mut command = Cli::command();
        let help = command.render_long_help().to_string();
        assert!(help.contains("healthmd_sleep_sessions"));
        assert!(help.contains("start_date"));
        assert!(help.contains("healthmd query healthmd_sleep_sessions"));
        assert!(help.contains("healthmd mcp schema"));
        assert!(help.contains("is not the sleep-session query API"));
    }

    #[test]
    fn full_corpus_requires_raw_and_parses_as_an_explicit_scope() {
        assert!(Cli::try_parse_from(["healthmd", "export", "--all", "--full-corpus"]).is_err());
        let parsed = Cli::try_parse_from([
            "healthmd",
            "export",
            "--all",
            "--raw",
            "--full-corpus",
            "--raw-format",
            "ndjson",
        ])
        .unwrap();
        let Command::Export(options) = parsed.command else {
            panic!("expected export command");
        };
        assert!(options.raw_mode.raw);
        assert!(options.raw_mode.full_corpus);
        assert!(options.dates.all);
    }

    #[test]
    fn export_raw_mode_flags_remain_independent_of_settings_and_partial_acceptance() {
        for (raw, full_corpus) in [(false, false), (true, false), (true, true)] {
            for saved_settings in [false, true] {
                for allow_partial in [false, true] {
                    let mut argv = vec!["healthmd", "export", "--all"];
                    for (flag, enabled) in [
                        ("--raw", raw),
                        ("--full-corpus", full_corpus),
                        ("--use-device-settings", saved_settings),
                        ("--allow-partial", allow_partial),
                    ] {
                        if enabled {
                            argv.push(flag);
                        }
                    }
                    let parsed = Cli::try_parse_from(argv).unwrap();
                    let Command::Export(options) = parsed.command else {
                        panic!("expected export command");
                    };
                    assert_eq!(options.raw_mode.raw, raw);
                    assert_eq!(options.raw_mode.full_corpus, full_corpus);
                    assert_eq!(options.use_device_settings, saved_settings);
                    assert_eq!(options.allow_partial, allow_partial);
                }
            }
        }
    }

    #[test]
    fn typed_query_command_uses_fixed_operation_and_json_arguments() {
        let parsed = Cli::try_parse_from([
            "healthmd",
            "query",
            "healthmd_sleep_sessions",
            "--arguments",
            r#"{"dates":{"type":"all_available"},"all_pages":true}"#,
        ])
        .unwrap();
        let Command::Query(options) = parsed.command else {
            panic!("expected query command");
        };
        assert_eq!(
            options.operation.as_deref(),
            Some("healthmd_sleep_sessions")
        );
        assert!(options.arguments.is_some());
        assert_eq!(options.timeout, 1_200);
        assert_eq!(options.wake.wake_timeout, DEFAULT_WAKE_TIMEOUT_SECONDS);

        let disabled = Cli::try_parse_from([
            "healthmd",
            "query",
            "healthmd_sleep_sessions",
            "--arguments",
            r#"{"dates":{"type":"all_available"}}"#,
            "--wake-timeout",
            "0",
        ])
        .unwrap();
        let Command::Query(options) = disabled.command else {
            panic!("expected query command");
        };
        assert_eq!(options.wake.wake_timeout, 0);
    }

    #[test]
    fn durable_wake_uses_the_job_pinned_device() {
        let pinned = Uuid::new_v4();
        assert_eq!(pinned_wake_device(None, pinned).unwrap(), pinned);
        assert_eq!(pinned_wake_device(Some(pinned), pinned).unwrap(), pinned);

        let other = Uuid::new_v4();
        let error = pinned_wake_device(Some(other), pinned).unwrap_err();
        assert_eq!(error.code, "direct_device_not_paired");
    }

    #[test]
    fn incomplete_commands_enter_non_network_guidance_mode() {
        let export = Cli::try_parse_from(["healthmd", "export"]).unwrap();
        let export = incomplete_command_guidance(&export).expect("export should guide");
        assert_eq!(export["status"], "guidance");
        assert_eq!(export["request_sent"], false);
        assert_eq!(export["missing"].as_array().map(Vec::len), Some(2));

        let query = Cli::try_parse_from(["healthmd", "query", "healthmd_sleep_sessions"]).unwrap();
        let query = incomplete_command_guidance(&query).expect("query should expose schema");
        assert_eq!(
            query.pointer("/input_schema/required/0"),
            Some(&json!("dates"))
        );

        let resume = Cli::try_parse_from(["healthmd", "resume"]).unwrap();
        let resume = incomplete_command_guidance(&resume).expect("resume should guide");
        assert_eq!(
            resume.pointer("/required/0/argument"),
            Some(&json!("JOB_ID"))
        );
    }

    #[test]
    fn complete_requests_do_not_enter_guidance_mode() {
        let export = Cli::try_parse_from(["healthmd", "export", "--yesterday", "--raw"]).unwrap();
        assert!(incomplete_command_guidance(&export).is_none());

        let query = Cli::try_parse_from([
            "healthmd",
            "query",
            "healthmd_sleep_sessions",
            "--arguments",
            r#"{"dates":{"type":"all_available"}}"#,
        ])
        .unwrap();
        assert!(incomplete_command_guidance(&query).is_none());
    }

    #[test]
    fn destructive_reset_requires_discovery_before_confirmation() {
        let inspect = Cli::try_parse_from(["healthmd", "direct", "reset-trust"]).unwrap();
        let guidance = incomplete_command_guidance(&inspect).expect("reset should guide");
        assert_eq!(guidance["request_sent"], false);
        assert_eq!(
            guidance.pointer("/required/0/argument"),
            Some(&json!("--confirm"))
        );

        let confirmed =
            Cli::try_parse_from(["healthmd", "direct", "reset-trust", "--confirm"]).unwrap();
        assert!(incomplete_command_guidance(&confirmed).is_none());
    }

    #[test]
    fn same_binary_mcp_and_codex_setup_commands_parse() {
        let mcp = Cli::try_parse_from([
            "healthmd",
            "--device",
            "01234567-89ab-4cde-8fab-0123456789ab",
            "mcp",
            "serve",
            "--timeout-seconds",
            "900",
        ])
        .unwrap();
        assert_eq!(
            mcp.device,
            Some(Uuid::parse_str("01234567-89ab-4cde-8fab-0123456789ab").unwrap())
        );
        let Command::Mcp(McpArgs {
            command: Some(McpCommand::Serve(options)),
        }) = mcp.command
        else {
            panic!("expected MCP serve command");
        };
        assert_eq!(options.timeout_seconds, 900);

        let read_only = Cli::try_parse_from([
            "healthmd",
            "--device",
            "01234567-89ab-4cde-8fab-0123456789ab",
            "mcp",
            "serve-read-only",
            "--timeout-seconds",
            "600",
        ])
        .unwrap();
        let Command::Mcp(McpArgs {
            command: Some(McpCommand::ServeReadOnly(options)),
        }) = read_only.command
        else {
            panic!("expected read-only MCP serve command");
        };
        assert_eq!(options.timeout_seconds, 600);

        let schema =
            Cli::try_parse_from(["healthmd", "mcp", "schema", "healthmd_sleep_sessions"]).unwrap();
        let Command::Mcp(McpArgs {
            command: Some(McpCommand::Schema(options)),
        }) = schema.command
        else {
            panic!("expected MCP schema command");
        };
        assert_eq!(options.tool.as_deref(), Some("healthmd_sleep_sessions"));
        assert!(!options.data);

        let setup = Cli::try_parse_from([
            "healthmd",
            "setup",
            "codex",
            "--skip-pairing",
            "--pairing-timeout",
            "240",
        ])
        .unwrap();
        let Command::Setup(SetupArgs {
            command: Some(SetupCommand::Codex(options)),
        }) = setup.command
        else {
            panic!("expected Codex setup command");
        };
        assert!(options.skip_pairing);
        assert_eq!(options.pairing_timeout, 240);
    }

    #[test]
    #[allow(clippy::too_many_lines)]
    fn data_mcp_commands_parse() {
        let data = Cli::try_parse_from([
            "healthmd",
            "mcp",
            "serve-data",
            "--directory",
            "/tmp/healthmd-exports",
            "--grant",
            "/tmp/healthmd-grant.json",
            "--index",
            "/tmp/healthmd-index.json",
        ])
        .unwrap();
        let Command::Mcp(McpArgs {
            command: Some(McpCommand::ServeData(options)),
        }) = data.command
        else {
            panic!("expected data MCP serve command");
        };
        assert_eq!(
            options.directory.as_deref(),
            Some(Path::new("/tmp/healthmd-exports"))
        );
        assert_eq!(options.database, None);
        assert_eq!(options.grant, PathBuf::from("/tmp/healthmd-grant.json"));
        assert_eq!(
            options.index.as_deref(),
            Some(Path::new("/tmp/healthmd-index.json"))
        );

        let database = Cli::try_parse_from([
            "healthmd",
            "mcp",
            "serve-data",
            "--database",
            "/tmp/healthmd-agent-data.sqlite",
            "--grant",
            "/tmp/healthmd-grant.json",
        ])
        .unwrap();
        let Command::Mcp(McpArgs {
            command: Some(McpCommand::ServeData(options)),
        }) = database.command
        else {
            panic!("expected database MCP serve command");
        };
        assert_eq!(options.directory, None);
        assert_eq!(
            options.database.as_deref(),
            Some(Path::new("/tmp/healthmd-agent-data.sqlite"))
        );

        assert!(
            Cli::try_parse_from([
                "healthmd",
                "mcp",
                "serve-data",
                "--database",
                "/tmp/db.sqlite",
                "--directory",
                "/tmp/exports",
                "--grant",
                "/tmp/grant.json"
            ])
            .is_err(),
            "--database and --directory must be mutually exclusive"
        );
        assert!(
            Cli::try_parse_from([
                "healthmd",
                "mcp",
                "serve-data",
                "--grant",
                "/tmp/grant.json"
            ])
            .is_err(),
            "exactly one backing store argument is required"
        );
        // Parse succeeds; the dispatcher rejects --index with --database at runtime with a
        // health-free message (covered end-to-end in tests/agent_data_sqlite.rs).
        assert!(
            Cli::try_parse_from([
                "healthmd",
                "mcp",
                "serve-data",
                "--database",
                "/tmp/db.sqlite",
                "--grant",
                "/tmp/grant.json",
                "--index",
                "/tmp/index.json"
            ])
            .is_ok()
        );

        // Parse succeeds; the dispatcher rejects --bucket/--prefix alongside a
        // non-object-store backing at runtime with a health-free message (covered
        // end-to-end in tests/agent_data_object.rs).
        assert!(
            Cli::try_parse_from([
                "healthmd",
                "mcp",
                "serve-data",
                "--directory",
                "/tmp/exports",
                "--bucket",
                "healthmd-test",
                "--grant",
                "/tmp/grant.json"
            ])
            .is_ok()
        );

        // --serve-transport defaults to stdio; the streamable-http value and its listener
        // options exist only in builds that compile the shared HTTP transport (covered
        // end-to-end in tests/agent_data_http.rs).
        let default_transport = Cli::try_parse_from([
            "healthmd",
            "mcp",
            "serve-data",
            "--directory",
            "/tmp/healthmd-exports",
            "--grant",
            "/tmp/healthmd-grant.json",
        ])
        .unwrap();
        let Command::Mcp(McpArgs {
            command: Some(McpCommand::ServeData(options)),
        }) = default_transport.command
        else {
            panic!("expected data MCP serve command");
        };
        assert_eq!(options.transport, DataServeTransport::Stdio);
        #[cfg(feature = "streamable-http")]
        {
            assert!(
                Cli::try_parse_from([
                    "healthmd",
                    "mcp",
                    "serve-data",
                    "--serve-transport",
                    "streamable-http",
                    "--bind",
                    "127.0.0.1:8787",
                    "--allowed-host",
                    "localhost:8787",
                    "--allowed-origin",
                    "http://127.0.0.1:3000",
                    "--directory",
                    "/tmp/healthmd-exports",
                    "--grant",
                    "/tmp/healthmd-grant.json"
                ])
                .is_ok()
            );
        }
        #[cfg(not(feature = "streamable-http"))]
        {
            assert!(
                Cli::try_parse_from([
                    "healthmd",
                    "mcp",
                    "serve-data",
                    "--serve-transport",
                    "streamable-http",
                    "--grant",
                    "/tmp/grant.json"
                ])
                .is_err(),
                "the streamable-http transport value requires the streamable-http feature"
            );
        }

        let schema = Cli::try_parse_from([
            "healthmd",
            "mcp",
            "schema",
            "--data",
            "healthmd_data_catalog",
        ])
        .unwrap();
        let Command::Mcp(McpArgs {
            command: Some(McpCommand::Schema(options)),
        }) = schema.command
        else {
            panic!("expected Agent Data MCP schema command");
        };
        assert!(options.data);
        assert_eq!(options.tool.as_deref(), Some("healthmd_data_catalog"));
    }

    #[test]
    fn data_import_command_parses() {
        let parsed = Cli::try_parse_from([
            "healthmd",
            "data",
            "import",
            "--database",
            "/tmp/healthmd-agent-data.sqlite",
            "--directory",
            "/tmp/healthmd-exports",
        ])
        .unwrap();
        let Command::Data(DataArgs {
            command: Some(DataCommand::Import(options)),
        }) = parsed.command
        else {
            panic!("expected data import command");
        };
        assert_eq!(
            options.database,
            PathBuf::from("/tmp/healthmd-agent-data.sqlite")
        );
        assert_eq!(options.directory, PathBuf::from("/tmp/healthmd-exports"));

        let discovery = Cli::try_parse_from(["healthmd", "data"]).unwrap();
        let Command::Data(DataArgs { command: None }) = discovery.command else {
            panic!("expected data discovery command");
        };
    }

    #[test]
    fn data_ingest_command_parses() {
        let parsed = Cli::try_parse_from([
            "healthmd",
            "data",
            "ingest",
            "--database",
            "/tmp/healthmd-agent-data.sqlite",
            "--manifest",
            "/tmp/upload/manifest.json",
            "--artifact",
            "/tmp/upload/day.json",
        ])
        .unwrap();
        let Command::Data(DataArgs {
            command: Some(DataCommand::Ingest(options)),
        }) = parsed.command
        else {
            panic!("expected data ingest command");
        };
        assert_eq!(
            options.database,
            PathBuf::from("/tmp/healthmd-agent-data.sqlite")
        );
        assert_eq!(options.manifest, PathBuf::from("/tmp/upload/manifest.json"));
        assert_eq!(options.artifact, PathBuf::from("/tmp/upload/day.json"));
    }

    #[cfg(not(feature = "streamable-http"))]
    #[test]
    fn default_build_exposes_only_local_mcp_commands() {
        assert!(Cli::try_parse_from(["healthmd", "mcp", "serve-http"]).is_err());
        assert!(Cli::try_parse_from(["healthmd", "mcp", "serve-hosted"]).is_err());
        assert!(Cli::try_parse_from(["healthmd", "mcp", "serve"]).is_ok());
        assert!(Cli::try_parse_from(["healthmd", "mcp", "serve-read-only"]).is_ok());
        assert!(Cli::try_parse_from(["healthmd", "mcp", "schema"]).is_ok());
    }

    #[cfg(feature = "streamable-http")]
    #[test]
    fn streamable_http_feature_exposes_loopback_server() {
        let parsed = Cli::try_parse_from([
            "healthmd",
            "mcp",
            "serve-http",
            "--bind",
            "127.0.0.1:8787",
            "--allowed-host",
            "localhost:8787",
        ])
        .unwrap();
        let Command::Mcp(McpArgs {
            command: Some(McpCommand::ServeHttp(options)),
        }) = parsed.command
        else {
            panic!("expected MCP Streamable HTTP command");
        };
        assert_eq!(options.bind, "127.0.0.1:8787".parse().unwrap());
        assert_eq!(options.allowed_hosts, ["localhost:8787"]);
    }

    #[test]
    fn removed_hosted_server_command_is_rejected() {
        assert!(Cli::try_parse_from(["healthmd", "mcp", "serve-hosted"]).is_err());
    }

    #[cfg(feature = "oauth-resource-server")]
    #[test]
    fn remote_mcp_http_oauth_configuration_parses_without_a_vendor_specific_client() {
        let parsed = Cli::try_parse_from([
            "healthmd",
            "mcp",
            "serve-http",
            "--bind",
            "127.0.0.1:8787",
            "--allowed-host",
            "mcp.health.md",
            "--oauth-resource",
            "https://mcp.health.md/mcp",
            "--oauth-issuer",
            "https://auth.health.md/",
            "--oauth-jwks-uri",
            "https://auth.health.md/.well-known/jwks.json",
        ])
        .unwrap();
        let Command::Mcp(McpArgs {
            command: Some(McpCommand::ServeHttp(options)),
        }) = parsed.command
        else {
            panic!("expected MCP Streamable HTTP command");
        };
        assert_eq!(options.bind, "127.0.0.1:8787".parse().unwrap());
        assert_eq!(options.allowed_hosts, ["mcp.health.md"]);
        assert_eq!(
            options.oauth_resource.unwrap().as_str(),
            "https://mcp.health.md/mcp"
        );
        assert_eq!(
            options.oauth_issuer.unwrap().as_str(),
            "https://auth.health.md/"
        );
    }

    #[tokio::test]
    async fn encrypted_android_denial_reaches_cli_without_receipt_corruption() {
        for malformed in [false, true] {
            for (map, integrity_code) in [
                (
                    map_direct_file_error as fn(ClientError) -> CommandError,
                    "invalid_direct_file_receipt",
                ),
                (map_direct_client_error, "invalid_direct_response"),
            ] {
                let (error, _) =
                    crate::direct_denial_test_support::encrypted_denial(malformed).await;
                let mapped = map(error);
                if malformed {
                    assert_eq!(mapped.code, integrity_code);
                } else {
                    assert_eq!(mapped.code, "direct_export_rejected");
                    assert!(mapped.message.contains("quota_exhausted"));
                    assert!(mapped.message.contains("preparing"));
                    assert!(mapped.message.contains("retryable: false"));
                    assert!(mapped.message.contains("billing"));
                    assert!(!mapped.message.contains("integrity"));
                }
                assert!(!mapped.message.contains("synthetic-private"));
            }
        }
    }

    #[test]
    fn android_export_rejection_is_not_cli_receipt_corruption() {
        use healthmd_protocol::v2::{ErrorCode, ExportPhase};
        for map in [map_direct_file_error, map_direct_client_error] {
            let mapped = map(ClientError::ExportRejected(
                healthmd_client::ExportRejection {
                    code: ErrorCode::QuotaExhausted,
                    phase: ExportPhase::Preparing,
                    retryable: false,
                },
            ));
            assert_eq!(mapped.code, "direct_export_rejected");
            assert!(mapped.message.contains("quota_exhausted"));
            assert!(mapped.message.contains("preparing"));
            assert!(mapped.message.contains("retryable: false"));
            assert!(mapped.message.contains("billing"));
            assert!(!mapped.message.contains("integrity"));
        }
        let corrupt = map_direct_file_error(ClientError::InvalidTransfer("digest mismatch".into()));
        assert_eq!(corrupt.code, "invalid_direct_file_receipt");
        let malformed = map_direct_client_error(ClientError::MalformedPacket);
        assert_ne!(malformed.code, "direct_export_rejected");
    }

    #[test]
    fn internal_and_peer_error_text_never_reaches_public_json_messages() {
        let private = "synthetic-private-health-value";
        let mapped = map_direct_client_error(ClientError::InvalidTransfer(private.into()));
        assert_eq!(mapped.code, "invalid_direct_response");
        assert!(!mapped.message.contains(private));

        let pairing = direct_error("direct_pairing_failed", private);
        assert!(!pairing.message.contains(private));

        let unknown = map_direct_pair_error(ClientError::CredentialMutationOutcomeUnknown);
        assert_eq!(unknown.code, "direct_storage_outcome_unknown");
    }
}
