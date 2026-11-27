//! Installed comparison for the incumbent Direct export invocation in a synthetic store.

use std::{path::Path, time::Duration};

#[cfg(unix)]
use std::{fs, os::unix::fs::MetadataExt as _};

use chrono::{NaiveDate, SecondsFormat};
#[cfg(unix)]
use healthmd_client::direct::{
    DirectClient, PrivateAgentDataRunner, PrivateAndroidRunner, PrivateV1ExportReports,
};
#[cfg(windows)]
use healthmd_client::direct::{
    PrivateExportResultRunner, WindowsSettledResultFixture, WindowsSettledResultRole,
};
use healthmd_client::storage::StorageLayout;
use healthmd_protocol::{
    encoding::canonical_json, models::ExportRequest, transfer::sha256_hex, v2,
};
use serde_json::{Value, json};
use tokio::time::Instant;
#[cfg(unix)]
use tokio::time::timeout_at;
#[cfg(windows)]
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{DateArgs, Detail, ExportArgs, ExtractArgs, RawArtifactFormat, SelectionArgs};

include!(env!(
    "HEALTHMD_INSTALLED_DIRECT_EXPORT_INVOCATION_SHADOW_CONFIG"
));

const STARTUP_LIMIT: Duration = Duration::from_secs(20);
const COMPARISON_LIMIT: Duration = Duration::from_secs(3);

#[cfg(windows)]
type QualificationStore = WindowsSettledResultFixture;
#[cfg(unix)]
type QualificationStore = ();

pub(super) struct ExportComparison {
    input: Value,
    mode: &'static str,
    timeout_seconds: u64,
    #[cfg(windows)]
    store: QualificationStore,
}

#[cfg(unix)]
fn qualification_store() -> Option<QualificationStore> {
    let expected = Path::new(QUALIFICATION_STORE_ROOT);
    if !StorageLayout::discover().is_ok_and(|layout| layout.root == expected)
        || !expected.canonicalize().is_ok_and(|path| path == expected)
        || !expected
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_dir() && metadata.mode() & 0o077 == 0)
    {
        return None;
    }
    let identity = expected.join("identity.json");
    (identity.symlink_metadata().is_ok_and(|metadata| {
        metadata.is_file() && metadata.nlink() == 1 && metadata.len() <= 4096
    }) && fs::read(identity)
        .is_ok_and(|bytes| sha256_hex(&bytes) == QUALIFICATION_IDENTITY_SHA256))
    .then_some(())
}

#[cfg(windows)]
fn qualification_store() -> Option<QualificationStore> {
    let root = Path::new(QUALIFICATION_STORE_ROOT);
    if StorageLayout::discover().ok()?.root != root
        || std::env::var_os("HEALTHMD_NO_WAKE").as_deref() != Some("1".as_ref())
    {
        return None;
    }
    WindowsSettledResultFixture::open(
        root,
        Path::new(RESULT_REPORT_ROOT),
        QUALIFICATION_IDENTITY_SHA256,
    )
    .ok()
}

fn admit_store(
    source_id: Uuid,
    expected: &str,
    admissions: &[&[&str]],
) -> Option<QualificationStore> {
    if Uuid::parse_str(expected).ok() != Some(source_id) {
        return None;
    }
    let arguments = std::env::args_os().skip(1).collect::<Vec<_>>();
    arguments
        .iter()
        .map(|argument| argument.to_str())
        .collect::<Option<Vec<_>>>()
        .filter(|argv| admissions.contains(&argv.as_slice()))?;
    qualification_store()
}

fn request_input(options: &DateArgs, selection: &SelectionArgs, timeout: u64) -> Value {
    let mut dates = json!({"yesterday": options.yesterday, "all": options.all});
    if let Some(last) = options.last {
        dates["last"] = json!(last);
    }
    if let Some(from) = &options.from {
        dates["from"] = json!(from);
    }
    if let Some(to) = &options.to {
        dates["to"] = json!(to);
    }
    json!({
        "dates": dates,
        "selection": {
            "metricIds": selection.metrics, "categories": selection.categories,
            "sourceIds": selection.sources, "fieldPointers": selection.fields,
            "objectPaths": selection.objects, "allMetrics": selection.all_metrics,
            "detail": match selection.detail { Detail::Summary => "summary", Detail::Lossless => "lossless" },
        },
        "timeoutSeconds": timeout,
    })
}

pub(super) fn admit(options: &ExportArgs, source_id: Uuid) -> Option<ExportComparison> {
    let _store = admit_store(
        source_id,
        QUALIFICATION_ANDROID_SOURCE,
        ADMITTED_ANDROID_ARGV,
    )?;
    let mut input = request_input(&options.dates, &options.selection, options.timeout);
    input["useDeviceSettings"] = json!(options.use_device_settings);
    if let Some(profile) = &options.profile_id {
        input["profileId"] = json!(profile);
    }
    let mode = if options.raw_mode.raw {
        input["destinationSupplied"] = json!(options.destination.is_some());
        input["fullCorpus"] = json!(options.raw_mode.full_corpus);
        input["provider"] = json!(options.provider);
        input["rawFormat"] = json!(match options.raw_format {
            RawArtifactFormat::Json => "json",
            RawArtifactFormat::Ndjson => "ndjson",
        });
        "raw"
    } else {
        input["outputSupplied"] = json!(options.output.is_some());
        "generated"
    };
    input["mode"] = json!(mode);
    Some(ExportComparison {
        input,
        mode,
        timeout_seconds: options.timeout,
        #[cfg(windows)]
        store: _store,
    })
}

pub(super) fn admit_v1_export(options: &ExportArgs, source_id: Uuid) -> Option<ExportComparison> {
    let _store = admit_store(source_id, QUALIFICATION_IOS_SOURCE, ADMITTED_IOS_ARGV)?;
    let mut input = request_input(&options.dates, &options.selection, options.timeout);
    input["useDeviceSettings"] = json!(options.use_device_settings);
    let mode = if options.raw_mode.raw {
        input["fullCorpus"] = json!(options.raw_mode.full_corpus);
        input["destinationSupplied"] = json!(options.destination.is_some());
        input["profileSupplied"] = json!(options.profile_id.is_some());
        "raw"
    } else {
        if let Some(profile) = &options.profile_id {
            input["profile"] = json!({"profileID": profile.trim()});
        }
        "generated"
    };
    Some(ExportComparison {
        input,
        mode,
        timeout_seconds: options.timeout,
        #[cfg(windows)]
        store: _store,
    })
}

pub(super) fn admit_v1_extract(options: &ExtractArgs, source_id: Uuid) -> Option<ExportComparison> {
    let _store = admit_store(source_id, QUALIFICATION_IOS_SOURCE, ADMITTED_IOS_ARGV)?;
    Some(ExportComparison {
        input: request_input(&options.dates, &options.selection, options.timeout),
        mode: "extract",
        timeout_seconds: options.timeout,
        #[cfg(windows)]
        store: _store,
    })
}

fn digest(bytes: &[u8]) -> Value {
    json!({"bytes": bytes.len(), "sha256": sha256_hex(bytes)})
}

impl ExportComparison {
    #[cfg(unix)]
    #[allow(unexpected_cfgs)]
    pub(super) async fn prepare_android_v2(
        self,
        client: DirectClient,
        request: &v2::ExportRequest,
        local_today: NaiveDate,
    ) -> DirectClient {
        let generated = self.mode == "generated";
        let live = self.observe_v2(request, local_today).await
            && if generated {
                cfg!(healthmd_installed_direct_export_live_android)
            } else {
                cfg!(healthmd_installed_direct_export_live_android_raw)
            };
        if !generated && !live {
            return client;
        }
        let Ok(runner) =
            PrivateAndroidRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
        else {
            return client;
        };
        if live {
            let report_completed: fn() = if generated {
                || eprintln!("healthmd Direct v2 generated-file TypeScript receiver completed")
            } else {
                || eprintln!("healthmd Direct v2 Android raw TypeScript receiver completed")
            };
            let runner = if generated {
                runner
            } else {
                runner.with_synthetic_raw_prepublication_reporter(crate::report_raw_prepublication)
            };
            return client.with_private_android_fresh_export(runner, report_completed);
        }
        client.with_native_android_scoped_note_comparison(
            runner,
            crate::report_scoped_note_comparison,
        )
    }

    #[cfg(unix)]
    #[allow(unexpected_cfgs)]
    pub(super) async fn prepare_v1(
        self,
        client: DirectClient,
        request: &ExportRequest,
        local_today: NaiveDate,
        projection: Option<&[String]>,
    ) -> DirectClient {
        let extraction = self.mode == "extract" && cfg!(healthmd_installed_direct_v1_extraction);
        let matched = self.observe_v1(request, local_today, projection).await;
        let wire = cfg!(healthmd_installed_direct_v1_export_wire);
        let negotiation = cfg!(healthmd_installed_direct_v1_transfer_negotiation);
        let session = cfg!(healthmd_installed_direct_v1_session_binding);
        let manifest = cfg!(healthmd_installed_direct_v1_manifest_admission);
        let partition = cfg!(healthmd_installed_direct_v1_partition_disposition);
        let progress = cfg!(healthmd_installed_direct_v1_partition_progress);
        let finalization = cfg!(healthmd_installed_direct_v1_finalization);
        let terminal = cfg!(healthmd_installed_direct_v1_terminal_control);
        let artifact = cfg!(healthmd_installed_direct_v1_final_artifact);
        let export_control = cfg!(healthmd_installed_direct_v1_export_control);
        let corpus = cfg!(healthmd_installed_direct_v1_corpus);
        if matched
            && (wire
                || negotiation
                || session
                || manifest
                || partition
                || progress
                || finalization
                || terminal
                || artifact
                || extraction
                || export_control
                || corpus)
            && let Ok(runner) =
                PrivateAndroidRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
        {
            let wire_report: fn(bool) = |matched| report_v1_selection("export wire", matched);
            let negotiation_report: fn(bool) =
                |matched| report_v1_selection("transfer negotiation", matched);
            return client.with_private_v1_export(
                runner,
                PrivateV1ExportReports {
                    wire: wire.then_some(wire_report),
                    negotiation: negotiation.then_some(negotiation_report),
                    session: session
                        .then_some(|matched| report_v1_selection("session binding", matched)),
                    manifest: manifest
                        .then_some(|matched| report_v1_selection("manifest admission", matched)),
                    partition: partition
                        .then_some(|matched| report_v1_selection("partition disposition", matched)),
                    progress: progress
                        .then_some(|matched| report_v1_selection("partition progress", matched)),
                    finalization: finalization
                        .then_some(|matched| report_v1_selection("finalization", matched)),
                    terminal: terminal
                        .then_some(|matched| report_v1_selection("terminal control", matched)),
                    artifact: artifact
                        .then_some(|matched| report_v1_selection("final artifact", matched)),
                    extraction: extraction.then_some(report_v1_extraction),
                    retained: None,
                    job_admission: None,
                    export_control: export_control
                        .then_some(|matched| report_v1_selection("export control", matched)),
                    corpus: corpus.then_some(|matched| report_v1_selection("corpus", matched)),
                },
            );
        }
        client
    }

    pub(super) async fn observe_v1(
        mut self,
        request: &ExportRequest,
        local_today: NaiveDate,
        projection: Option<&[String]>,
    ) -> bool {
        if let Some(destination) = &request.destination {
            self.input["nativeDestination"] = json!({
                "rootPath": destination.root_path,
                "absolute": Path::new(&destination.root_path).is_absolute(),
            });
        }
        let Ok(request_bytes) = canonical_json(request) else {
            return false;
        };
        let mut expected =
            json!({"request": digest(&request_bytes), "timeoutSeconds": self.timeout_seconds});
        if let Some(pointers) = projection {
            let Ok(bytes) = canonical_json(&pointers) else {
                return false;
            };
            expected["projection"] = digest(&bytes);
        }
        let frame = json!({
            "version": 1, "role": "direct_export_invocation_compare", "protocol": 1,
            "mode": self.mode, "input": self.input,
            "context": {
                "jobId": request.job_id.0.to_string(), "localToday": local_today.to_string(),
                "createdAt": request.created_at.to_rfc3339_opts(SecondsFormat::Secs, true),
            },
        });
        let outcome = compare(frame, expected).await;
        #[cfg(unix)]
        eprintln!("healthmd Direct v1 export invocation shadow: {outcome}");
        #[cfg(windows)]
        self.store
            .report(WindowsSettledResultRole::ExportInvocation, outcome);
        outcome == "match"
    }

    pub(super) async fn observe_v2(
        mut self,
        request: &v2::ExportRequest,
        local_today: NaiveDate,
    ) -> bool {
        if let Some(destination) = &request.destination {
            self.input["nativeDestination"] = json!({
                "bindingSha256": destination.binding_sha256, "displayName": destination.display_name,
            });
        }
        let envelope = v2::Envelope::new(v2::Message::ExportRequest(request.clone()));
        let (Ok(bytes), Ok(request_sha)) =
            (canonical_json(&envelope), v2::request_fingerprint(request))
        else {
            return false;
        };
        let expected = json!({
            "requestSha256": request_sha, "timeoutSeconds": self.timeout_seconds,
            "envelope": digest(&bytes),
        });
        let frame = json!({
            "version": 1, "role": "direct_export_invocation_compare", "protocol": 2,
            "mode": self.mode, "input": self.input,
            "context": {
                "jobId": request.job_id.to_string(), "sourceInstallationId": request.source_installation_id.to_string(),
                "localToday": local_today.to_string(), "createdAt": request.created_at.to_rfc3339_opts(SecondsFormat::Secs, true),
            },
        });
        let outcome = compare(frame, expected).await;
        #[cfg(unix)]
        eprintln!("healthmd Direct v2 export invocation shadow: {outcome}");
        #[cfg(windows)]
        self.store
            .report(WindowsSettledResultRole::ExportInvocation, outcome);
        outcome == "match"
    }
}

#[cfg(unix)]
fn report_v1_extraction(matched: bool) {
    report_v1_selection("extraction artifact", matched);
}

#[cfg(unix)]
#[allow(unexpected_cfgs)]
pub(super) fn prepare_v1_resume(
    client: DirectClient,
    record: &healthmd_client::job::JobRecord,
) -> DirectClient {
    use healthmd_client::job::JobState;
    use healthmd_protocol::{models::ResponseMode, wire::RawProfile};

    let completed = record.state == JobState::Completed && record.response_artifact.is_some();
    let extraction = cfg!(healthmd_installed_direct_v1_extraction)
        && completed
        && record.request.response_mode == ResponseMode::RawJson
        && record.request.raw_profile == Some(RawProfile::HealthDataProjection)
        && record.request.canonical_selection.is_some();
    let artifact = cfg!(healthmd_installed_direct_v1_resume_artifact);
    let retained = artifact && completed;
    let reconnect = artifact
        && matches!(
            record.state,
            JobState::Paused | JobState::AwaitingPeerAcknowledgement
        );
    let frontier =
        cfg!(healthmd_installed_direct_v1_paused_frontier) && record.state == JobState::Paused;
    prepare_v1_job(
        client,
        record,
        "resume",
        PrivateV1ExportReports {
            extraction: extraction.then_some(report_v1_extraction),
            retained: retained
                .then_some(|matched| report_v1_selection("retained artifact", matched)),
            finalization: (reconnect || frontier)
                .then_some(|matched| report_v1_selection("finalization", matched)),
            artifact: (reconnect || frontier)
                .then_some(|matched| report_v1_selection("final artifact", matched)),
            terminal: (reconnect || frontier)
                .then_some(|matched| report_v1_selection("terminal control", matched)),
            partition: frontier
                .then_some(|matched| report_v1_selection("partition disposition", matched)),
            progress: frontier
                .then_some(|matched| report_v1_selection("partition progress", matched)),
            job_admission: frontier.then_some(report_v1_job_admission),
            ..PrivateV1ExportReports::default()
        },
        extraction || retained || reconnect || frontier,
    )
}

#[cfg(unix)]
#[allow(unexpected_cfgs)]
pub(super) fn prepare_v1_cancel(
    client: DirectClient,
    record: &healthmd_client::job::JobRecord,
) -> DirectClient {
    let enabled = cfg!(healthmd_installed_direct_v1_cancel) && !record.state.is_terminal();
    prepare_v1_job(
        client,
        record,
        "cancel",
        PrivateV1ExportReports {
            job_admission: Some(report_v1_job_admission),
            terminal: Some(|matched| report_v1_selection("cancellation acknowledgement", matched)),
            ..PrivateV1ExportReports::default()
        },
        enabled,
    )
}

#[cfg(unix)]
fn report_v1_job_admission(matched: bool) {
    report_v1_selection("job admission", matched);
}

#[cfg(unix)]
fn prepare_v1_job(
    client: DirectClient,
    record: &healthmd_client::job::JobRecord,
    command: &str,
    reports: PrivateV1ExportReports,
    enabled: bool,
) -> DirectClient {
    if !enabled
        || record.request.protocol_version != 1
        || record.peer_binding.as_ref().is_none_or(|binding| {
            Uuid::parse_str(QUALIFICATION_IOS_SOURCE).ok() != Some(binding.source_installation_id.0)
        })
        || qualification_store().is_none()
    {
        return client;
    }
    let job = record.request.job_id.0.to_string();
    let argv = std::env::args_os().skip(1).collect::<Vec<_>>();
    let matches_command = ADMITTED_IOS_ARGV.iter().any(|shape| {
        shape.len() == argv.len()
            && shape
                .windows(2)
                .filter(|pair| *pair == [command, "{job}"])
                .count()
                == 1
            && shape.iter().zip(&argv).all(|(expected, actual)| {
                actual
                    == if *expected == "{job}" {
                        job.as_str()
                    } else {
                        *expected
                    }
            })
    });
    if matches_command
        && let Ok(runner) =
            PrivateAndroidRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    {
        return client.with_private_v1_export(runner, reports);
    }
    client
}

// Hold the selected slot for the whole CLI invocation or MCP stdio session.
#[allow(unexpected_cfgs)]
#[cfg(all(unix, healthmd_installed_direct_v3_query_preview_slot))]
pub(super) fn query_preview_slot() -> Option<&'static healthmd_client::direct::InstalledPreviewSlot> {
    use healthmd_client::direct::{InstalledPreviewSlot, PrivateAndroidRunnerPins};
    use std::sync::OnceLock;

    static SLOT: OnceLock<Option<InstalledPreviewSlot>> = OnceLock::new();
    SLOT.get_or_init(|| {
        let prefix = Path::new(QUERY_PREVIEW_PREFIX);
        let relative = Path::new("versions").join(QUERY_PREVIEW_ARCHIVE_SHA256);
        let selector = prefix.join("current");
        let selected = || fs::read_link(&selector).is_ok_and(|target| target == relative);
        if !prefix.canonicalize().is_ok_and(|path| path == prefix) || !selected() {
            return None;
        }
        let pins = PrivateAndroidRunnerPins {
            runtime_sha256: QUERY_PREVIEW_RUNTIME_SHA256.into(),
            package_sha256: QUERY_PREVIEW_PACKAGE_SHA256.into(),
            runtime_libraries: Default::default(),
        };
        let slot = InstalledPreviewSlot::open(
            &prefix.join(&relative),
            QUERY_PREVIEW_ARCHIVE_SHA256,
            QUERY_PREVIEW_MANIFEST_SHA256,
            pins,
        ).ok()?;
        selected().then_some(slot)
    }).as_ref()
}

#[cfg(unix)]
#[allow(unexpected_cfgs)]
fn query_transport_runner() -> Result<PrivateAndroidRunner, healthmd_client::ClientError> {
    #[cfg(healthmd_installed_direct_v3_query_preview_slot)]
    return PrivateAndroidRunner::from_preview_slot(
        query_preview_slot().ok_or(healthmd_client::ClientError::UnexpectedMessage)?,
    );
    #[cfg(not(healthmd_installed_direct_v3_query_preview_slot))]
    PrivateAndroidRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
}

#[allow(unexpected_cfgs)]
#[cfg(all(unix, any(
    all(feature = "private-direct-query-planner", healthmd_installed_direct_v3_query_plan),
    all(feature = "private-direct-query-shadow", healthmd_installed_direct_v3_query_output)
)))]
fn query_replay_runner() -> Result<PrivateAgentDataRunner, healthmd_client::ClientError> {
    #[cfg(healthmd_installed_direct_v3_query_preview_slot)]
    return PrivateAgentDataRunner::from_preview_slot(
        query_preview_slot().ok_or(healthmd_client::ClientError::UnexpectedMessage)?,
    );
    #[cfg(not(healthmd_installed_direct_v3_query_preview_slot))]
    PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
}

#[cfg(unix)]
#[allow(unexpected_cfgs)]
pub(crate) fn prepare_v3_query<C: healthmd_client::credentials::CredentialStore>(
    client: DirectClient<C>,
    source: Option<Uuid>,
) -> DirectClient<C> {
    if cfg!(healthmd_installed_direct_v3_query)
        && let Some(source) = source
        && admit_store(source, QUALIFICATION_IOS_SOURCE, ADMITTED_IOS_ARGV).is_some()
        && let Ok(runner) = query_transport_runner()
    {
        return client.with_private_v3_query(
            runner,
            report_v3_query,
            cfg!(healthmd_installed_direct_v3_hello),
        );
    }
    client
}

#[allow(unexpected_cfgs)]
#[cfg(all(
    unix,
    feature = "private-direct-query-planner",
    healthmd_installed_direct_v3_query_plan
))]
pub(super) async fn select_v3_query_plan(
    native: healthmd_operations::QueryInvocation,
    source: Option<Uuid>,
    operation: &str,
    arguments: &Value,
    cancellation: &tokio_util::sync::CancellationToken,
) -> healthmd_operations::QueryInvocation {
    use std::io::Write as _;

    if source.and_then(|source| admit_store(source, QUALIFICATION_IOS_SOURCE, ADMITTED_IOS_ARGV)).is_none()
    {
        return native;
    }
    let Ok(installation) = query_replay_runner() else {
        return native;
    };
    let (candidate, outcome) =
        replay_v3_query_plan(installation, operation, arguments, cancellation).await;
    if let Some(used) = outcome {
        let status = if used { "used" } else { "native fallback" };
        let _ = writeln!(std::io::stderr().lock(), "healthmd Direct v3 query plan: {status}");
    }
    candidate.unwrap_or(native)
}

#[allow(unexpected_cfgs)]
#[cfg(all(
    any(unix, all(windows, feature = "private-mcp-encrypted-fixture",
        feature = "private-direct-query-shadow", healthmd_installed_direct_v3_query_output)),
    feature = "private-direct-query-planner",
    healthmd_installed_direct_v3_query_plan
))]
async fn replay_v3_query_plan(
    installation: healthmd_cli::mcp_export_shadow::ExportResultInstallation,
    operation: &str,
    arguments: &Value,
    cancellation: &tokio_util::sync::CancellationToken,
) -> (Option<healthmd_operations::QueryInvocation>, Option<bool>) {
    use healthmd_mcp::application::DirectQueryPlanner as _;

    let (report, mut outcomes) = tokio::sync::mpsc::channel(1);
    let planner = crate::mcp::FrozenQueryPlanner::new(installation, QUERY_PLAN_WITNESSES, report);
    let candidate = planner.plan(operation, arguments, cancellation).await;
    (candidate, outcomes.try_recv().ok())
}

#[allow(unexpected_cfgs)]
#[cfg(all(
    unix,
    feature = "private-direct-query-shadow",
    healthmd_installed_direct_v3_query_output
))]
pub(super) fn prepare_v3_query_output(source: Option<Uuid>) -> Option<(PrivateAgentDataRunner, Vec<String>)> {
    admit_store(source?, QUALIFICATION_IOS_SOURCE, ADMITTED_IOS_ARGV)?;
    let argv = std::env::args_os().skip(1)
        .map(|word| word.into_string().ok())
        .collect::<Option<Vec<_>>>()?;
    let runner = query_replay_runner().ok()?;
    Some((runner, argv))
}

#[allow(unexpected_cfgs)]
#[cfg(all(windows, feature = "private-mcp-encrypted-fixture", feature = "private-direct-query-shadow",
    healthmd_installed_direct_v3_query_output))]
pub(super) fn windows_query_output_allowed() -> bool {
    ADMITTED_IOS_ARGV.iter().any(|expected| {
        std::env::args_os().skip(1).eq(expected.iter().copied())
    }) && qualification_store().is_some()
}

#[allow(unexpected_cfgs)]
#[cfg(all(windows, feature = "private-mcp-encrypted-fixture", feature = "private-direct-query-shadow",
    healthmd_installed_direct_v3_query_output))]
pub(super) struct WindowsQueryFixture {
    pub(super) client: healthmd_client::direct::DirectClient<healthmd_cli::synthetic_query_trust::SyntheticTrust>,
    pub(super) installation: PrivateExportResultRunner,
    pub(super) store: std::sync::Arc<std::sync::Mutex<WindowsSettledResultFixture>>,
    pub(super) argv: Vec<String>,
}

#[allow(unexpected_cfgs)]
#[cfg(all(
    windows, feature = "private-mcp-encrypted-fixture", feature = "private-direct-query-shadow",
    feature = "private-direct-query-planner",
    healthmd_installed_direct_v3_query_output,
    healthmd_installed_direct_v3_query_plan
))]
impl WindowsQueryFixture {
    pub(super) async fn select_query_plan(
        &self,
        native: healthmd_operations::QueryInvocation,
        operation: &str,
        arguments: &Value,
        cancellation: &tokio_util::sync::CancellationToken,
    ) -> healthmd_operations::QueryInvocation {
        let (candidate, outcome) =
            replay_v3_query_plan(self.installation.clone(), operation, arguments, cancellation)
                .await;
        if let Some(used) = outcome
            && let Ok(store) = self.store.lock()
        {
            store.report(
                WindowsSettledResultRole::DirectQueryPlan,
                if used { "match" } else { "unavailable" },
            );
        }
        candidate.unwrap_or(native)
    }
}

#[allow(unexpected_cfgs)]
#[cfg(all(windows, feature = "private-mcp-encrypted-fixture", feature = "private-direct-query-shadow",
    healthmd_installed_direct_v3_query_output))]
pub(super) fn prepare_windows_query_output(source: Option<Uuid>) -> Option<WindowsQueryFixture> {
    use healthmd_cli::synthetic_query_trust::SyntheticTrust;
    use healthmd_client::direct::DirectClient;

    let source = source?;
    let store = admit_store(source, QUALIFICATION_IOS_SOURCE, ADMITTED_IOS_ARGV)?;
    let store = std::sync::Arc::new(std::sync::Mutex::new(store));
    let trust = SyntheticTrust::new(QUERY_FIXTURE_TRUST).ok()?;
    if !trust.admits_only(source) {
        return None;
    }
    let client = DirectClient::with_credentials(
        StorageLayout { root: Path::new(QUALIFICATION_STORE_ROOT).to_owned() },
        trust,
    ).ok()?;
    let installation = PrivateExportResultRunner::from_installed_slot(
        Path::new(BUNDLE_ROOT), ARCHIVE_DIGEST, MANIFEST_DIGEST,
    ).ok()?;
    #[allow(unexpected_cfgs)]
    #[cfg(healthmd_installed_windows_direct_v3_query_wire)]
    let client = client.with_private_windows_v3_query(installation.clone(), store.clone());
    let argv = std::env::args_os().skip(1)
        .map(|word| word.into_string().ok())
        .collect::<Option<Vec<_>>>()?;
    Some(WindowsQueryFixture { client, installation, store, argv })
}

#[allow(unexpected_cfgs)]
#[cfg(all(
    any(unix, all(windows, target_arch = "x86_64", feature = "private-mcp-encrypted-fixture")),
    feature = "private-direct-query-shadow",
    healthmd_installed_direct_v3_query_output
))]
pub(super) fn admit_v3_query_capture(capture: &healthmd_cli::query_shadow::CapturedQuery) -> bool {
    QUERY_OUTPUT_CAPTURE_PINS.iter().any(|pin| capture.matches_pin(pin))
}

#[cfg(unix)]
fn report_v3_query(stage: &str, matched: bool) {
    use std::io::Write as _;
    let outcome = if matched {
        "match"
    } else {
        "unavailable or mismatch"
    };
    let _ = writeln!(
        std::io::stderr().lock(),
        "healthmd Direct v3 {stage}: {outcome}"
    );
}

#[cfg(unix)]
fn report_v1_selection(operation: &str, matched: bool) {
    use std::io::Write as _;
    let outcome = if matched {
        "match"
    } else {
        "unavailable or mismatch"
    };
    let _ = writeln!(
        std::io::stderr().lock(),
        "healthmd Direct v1 {operation}: {outcome}"
    );
}

#[cfg(unix)]
async fn compare(frame: Value, expected: Value) -> &'static str {
    let Ok(runner) =
        PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    else {
        return "unavailable";
    };
    let Ok(mut child) = runner.start(Instant::now() + STARTUP_LIMIT).await else {
        return "unavailable";
    };
    let deadline = Instant::now() + COMPARISON_LIMIT;
    let Ok(Ok(observed)) = timeout_at(deadline, async {
        child.send(frame).await?;
        child.receive().await
    })
    .await
    else {
        let _ = child.terminate().await;
        return "unavailable";
    };
    if child.close(deadline).await.is_err() {
        return "unavailable";
    }
    if observed == expected {
        "match"
    } else {
        "mismatch"
    }
}

#[cfg(windows)]
async fn compare(frame: Value, expected: Value) -> &'static str {
    let Ok(runner) = PrivateExportResultRunner::from_installed_slot(
        Path::new(BUNDLE_ROOT),
        ARCHIVE_DIGEST,
        MANIFEST_DIGEST,
    ) else {
        return "unavailable";
    };
    match runner
        .replay(
            frame,
            Instant::now() + STARTUP_LIMIT,
            COMPARISON_LIMIT,
            &CancellationToken::new(),
        )
        .await
    {
        Ok(observed) if observed == expected => "match",
        Ok(_) => "mismatch",
        Err(_) => "unavailable",
    }
}
