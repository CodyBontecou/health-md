use std::{env, fs, io, time::Duration};

use chrono::{NaiveDate, Utc};
use healthmd_protocol::{
    ANDROID_APPLICATION_PROTOCOL_VERSION, IOS_APPLICATION_PROTOCOL_VERSION,
    IOS_QUERY_APPLICATION_PROTOCOL_VERSION, JOB_LIFETIME_SECONDS,
    encoding::SwiftUuid,
    models::{
        DateSelection, ExportFailure, ExportFailureReason, ExportRequest, JobIdPayload,
        PeerBinding, ResponseMode,
    },
    transfer::{TransferNegotiation, decode_binary_chunk, negotiate_transfer},
    v2,
    wire::{
        DirectMessage, DirectQueryCapabilities, DirectQueryDetailLevel, DirectQueryRequest, Empty,
        IphoneStatus, PeerCapabilities, PeerPlatform, StatusRequest, TransferCapabilities,
        Unlabeled,
    },
};
use tokio::{net::TcpListener, time::Instant};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{
    ClientError,
    credentials::OsCredentialStore,
    file_receiver::{FileExportReceipt, FileReceiver, GeneratedDestination},
    handshake::{AuthenticatedConnection, NewPairingPolicy, authenticate_with_policy},
    job::{ExportAdmission, JobRecord, JobState, JobStore},
    limits::{MAXIMUM_DATES_PER_JOB, MAXIMUM_JOB_BYTES, MAXIMUM_PARTITIONS_PER_JOB},
    packet::PacketConnection,
    raw_receiver::{JsonlExtractionArtifact, RawReceiveArtifact, RawReceiver},
    secure_channel::{SecureChannel, SecurePayload},
    storage::{ClientIdentity, IdentityStore, StorageLayout},
    trust::{TrustState, TrustStore, TrustedClient},
    v2_job::{V2ExportAdmission, V2JobRecord, V2JobStore},
    v2_receiver::{V2ArtifactReceipt, V2ArtifactReceiver},
};

#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
pub(crate) fn retained_request_digest(request: &ExportRequest) -> String {
    use healthmd_protocol::{encoding::canonical_json, transfer::sha256_hex};
    // Wire encoding drops fractional seconds. Retained request equality includes them.
    let binding = canonical_json(&(request, request.created_at.timestamp_subsec_nanos())).unwrap();
    sha256_hex(&binding)
}

#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
pub(crate) fn retained_job_projection(mode: &str, record: &JobRecord) -> serde_json::Value {
    use serde_json::json;
    let mut job = json!({
        "mode":mode,"jobID":record.request.job_id,
        "requestSHA256":retained_request_digest(&record.request),
    });
    if let Some(profile) = record.request.raw_profile {
        job["rawProfile"] = json!(profile);
    }
    if let Some(saved) = &record.response_artifact {
        job["artifact"] = json!({"byteCount":saved.byte_count.to_string(),"sha256":saved.sha256});
        if let Some(history) = &saved.history_observation_sha256 {
            job["artifact"]["historySHA256"] = json!(history);
        }
    }
    job
}

pub(crate) mod android_transfer;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
pub(crate) mod v1_corpus_shadow;
#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
mod v1_export_control_projection;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
mod v1_export_control_shadow;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
pub(crate) mod v1_file_admission_shadow;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
pub(crate) mod v1_file_receipt_shadow;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
pub(crate) mod v1_finalization_shadow;
mod v1_job_admission;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
pub(crate) mod v1_partition_progress_shadow;
#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
mod v1_partition_projection;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
pub(crate) mod v1_partition_shadow;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
pub(crate) mod v1_raw_admission_shadow;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
pub(crate) mod v1_raw_response_shadow;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
mod v1_receive_qualification;
use v1_job_admission::{JobAdmission, Operation as JobOperation};
#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
mod v1_job_admission_shadow;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
mod v1_negotiation;
mod v1_terminal_control;
mod v2_export_binding;
use v2_export_binding::{ExportBinding, LocalDestination};
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
mod v1_terminal_control_shadow;
use v1_terminal_control::TerminalAction;
#[cfg(feature = "private-synthetic-query-proof")]
#[doc(hidden)]
pub mod synthetic_query_proof;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
pub(crate) mod v1_retained_result_shadow;
#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
mod v1_session_shadow;
#[cfg(all(
    any(unix, all(windows, target_arch = "x86_64")),
    any(test, feature = "private-android-typescript")
))]
mod v3_query_shadow;
#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
pub(crate) use v3_query_shadow::observe_export_request;

use android_transfer::{
    AndroidTransferAction, AndroidTransferReceiver, poll_android_transfer_payload,
};

#[cfg(any(test, feature = "private-android-typescript"))]
mod android_runner;
#[cfg(all(
    any(unix, all(windows, target_arch = "x86_64")),
    any(test, feature = "private-android-typescript")
))]
#[doc(hidden)]
pub use android_runner::SyntheticRawSnapshotComparison;
#[cfg(any(test, feature = "private-android-typescript"))]
pub use android_runner::{PairingReceiptAddress, PrivateAndroidRunner, PrivateAndroidRunnerPins};
#[cfg(all(unix, any(test, feature = "private-android-typescript")))]
#[doc(hidden)]
pub use android_runner::{
    InstalledPreviewSlot, PrivateAgentDataProcess, PrivateAgentDataRunner, PrivateOAuthPreviewRunner,
};
#[cfg(all(
    windows,
    target_arch = "x86_64",
    any(test, feature = "private-android-typescript")
))]
#[doc(hidden)]
pub use android_runner::{
    PrivateExportResultRunner, PrivateOAuthPreviewRunner, WindowsInstalledOAuthSlot,
    WindowsSettledResultFixture, WindowsSettledResultRole,
};
#[cfg(test)]
pub(crate) use android_runner::{TestRunnerEvents, measure_test_pins};

#[cfg(test)]
tokio::task_local! {
    static SYNTHETIC_RECOVERY_PLAN: (std::sync::Arc<tokio::sync::Notify>, std::sync::Arc<tokio::sync::Notify>);
}

const MAXIMUM_AUTHENTICATION_ATTEMPTS: usize = 8;
const MAXIMUM_REQUEST_CLOCK_SKEW: chrono::Duration = chrono::Duration::minutes(5);
const WAKE_INITIAL_BACKOFF: Duration = Duration::from_millis(250);
const WAKE_MAXIMUM_BACKOFF: Duration = Duration::from_secs(2);
const WAKE_PROGRESS_INTERVAL: Duration = Duration::from_secs(10);

pub const DEFAULT_WAKE_TIMEOUT_SECONDS: u64 = 120;
pub const MAXIMUM_WAKE_TIMEOUT_SECONDS: u64 = 3_600;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WakeWindow {
    timeout: Duration,
}

/// The RFC-0005 wake enrollment truth for one selected paired device.
///
/// [`WakeEnrollment::Enrolled`] means a stored wake credential exists for the selected device, so
/// a wait can fire the best-effort push nudge. [`WakeEnrollment::WaitOnly`] is the honest report
/// when no credential exists (or no single device is selected): waits degrade to P1 wait-only.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WakeEnrollment {
    /// A stored wake credential exists for the selected device (P2 push wake can fire).
    Enrolled,
    /// No stored credential exists for the selected device; waits stay wait-only (P1).
    WaitOnly,
}

impl WakeEnrollment {
    #[must_use]
    pub const fn state(self) -> &'static str {
        match self {
            Self::Enrolled => "available",
            Self::WaitOnly => "unavailable",
        }
    }

    #[must_use]
    pub const fn mode(self) -> &'static str {
        match self {
            Self::Enrolled => "enrolled",
            Self::WaitOnly => "wait_only",
        }
    }
}

impl WakeWindow {
    #[must_use]
    pub const fn from_seconds(timeout_seconds: u64) -> Self {
        Self {
            timeout: Duration::from_secs(timeout_seconds),
        }
    }

    #[must_use]
    pub const fn timeout(self) -> Duration {
        self.timeout
    }

    #[must_use]
    pub const fn timeout_seconds(self) -> u64 {
        self.timeout.as_secs()
    }

    #[must_use]
    pub const fn enabled(self) -> bool {
        !self.timeout.is_zero()
    }

    /// Serialize the shared wake-window status object with the enrollment truth for the
    /// selected device. This is the single implementation behind both the CLI `wake_window`
    /// object and the MCP `wake` object (RFC-0005 decision 2).
    #[must_use]
    pub fn status_value(self, enrollment: WakeEnrollment) -> serde_json::Value {
        serde_json::json!({
            "enabled": self.enabled(),
            "timeout_seconds": self.timeout_seconds(),
            "enrollment": {
                "state": enrollment.state(),
                "mode": enrollment.mode()
            }
        })
    }
}

impl Default for WakeWindow {
    fn default() -> Self {
        Self::from_seconds(DEFAULT_WAKE_TIMEOUT_SECONDS)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WakeProgress {
    pub elapsed_seconds: u64,
    pub timeout_seconds: u64,
    pub message: &'static str,
}

struct TrustLease {
    _file: fs::File,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SourceKind {
    Ios,
    Android,
}

impl SourceKind {
    #[must_use]
    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::Ios => "ios",
            Self::Android => "android",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PairingResult {
    pub device: TrustedClient,
    pub source: SourceKind,
    pub port: u16,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SourceStatus {
    Ios(IphoneStatus),
    Android(v2::SourceStatus),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StatusResult {
    pub status: SourceStatus,
    pub peer_capabilities: PeerCapabilities,
    pub android_capabilities: Option<v2::SourceHello>,
    pub application_protocol_version: i32,
    pub port: u16,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RawExportResult {
    pub artifact: RawReceiveArtifact,
    pub port: u16,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FileExportResult {
    pub receipt: FileExportReceipt,
    pub port: u16,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidExportResult {
    pub receipt: V2ArtifactReceipt,
    pub port: u16,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
    any(test, feature = "private-android-typescript"),
    derive(serde::Deserialize),
    serde(rename_all = "snake_case")
)]
enum DirectRecoveryAction {
    Cached,
    Connect,
    Reconcile,
    Blocked,
}

impl DirectRecoveryAction {
    const fn for_state(state: JobState) -> Self {
        match state {
            JobState::Completed => Self::Cached,
            JobState::AwaitingPeerAcknowledgement => Self::Reconcile,
            JobState::Cancelled | JobState::CancellationPending | JobState::Failed => Self::Blocked,
            _ => Self::Connect,
        }
    }
}

#[cfg(any(test, feature = "private-android-typescript"))]
enum PrivateAndroidRecovery<'a> {
    Planner(&'a PrivateAndroidRunner),
    PausedTransfer {
        runner: &'a PrivateAndroidRunner,
        expected: &'a V2JobRecord,
        report_completed: fn(),
    },
}

#[cfg(any(test, feature = "private-android-typescript"))]
enum PrivateAndroidReceiver {
    Explicit(PrivateAndroidRunner),
    FreshExport(PrivateAndroidRunner, fn()),
}

#[cfg(any(test, feature = "private-android-typescript"))]
impl PrivateAndroidReceiver {
    fn for_export(
        &self,
        record: &V2JobRecord,
        create_if_missing: bool,
    ) -> Option<(&PrivateAndroidRunner, Option<fn()>)> {
        match self {
            Self::Explicit(runner) => Some((runner, None)),
            Self::FreshExport(runner, report)
                if create_if_missing
                    && matches!(
                        record.request.product,
                        v2::ExportProduct::GeneratedFilesV1 { .. }
                            | v2::ExportProduct::AndroidProviderNativeSnapshotV1 { .. }
                    )
                    && *record
                        == V2JobRecord::new(
                            record.request.clone(),
                            record.destination_root.clone(),
                        ) =>
            {
                Some((runner, Some(*report)))
            }
            Self::FreshExport(..) => None,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueryResult {
    pub response: serde_json::Value,
    pub port: u16,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RawArtifactPlatform {
    Ios,
    Android,
}

#[cfg(all(unix, any(test, feature = "private-android-typescript")))]
struct PrivateV1Export {
    runner: PrivateAndroidRunner,
    reports: PrivateV1ExportReports,
}

#[cfg(all(unix, any(test, feature = "private-android-typescript")))]
#[doc(hidden)]
#[derive(Default)]
pub struct PrivateV1ExportReports {
    pub wire: Option<fn(bool)>,
    pub negotiation: Option<fn(bool)>,
    pub session: Option<fn(bool)>,
    pub manifest: Option<fn(bool)>,
    pub partition: Option<fn(bool)>,
    pub progress: Option<fn(bool)>,
    pub finalization: Option<fn(bool)>,
    pub terminal: Option<fn(bool)>,
    pub artifact: Option<fn(bool)>,
    pub extraction: Option<fn(bool)>,
    pub retained: Option<fn(bool)>,
    pub job_admission: Option<fn(bool)>,
    pub export_control: Option<fn(bool)>,
    pub corpus: Option<fn(bool)>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DurableRawArtifact {
    pub path: std::path::PathBuf,
    pub platform: RawArtifactPlatform,
    pub format: &'static str,
    pub profile: String,
    pub history_observation: Option<healthmd_protocol::history::ExportHistoryObservation>,
    pub provider_id: Option<String>,
    pub status: String,
    pub byte_count: u64,
    pub sha256: String,
}

pub struct DirectClient<C = OsCredentialStore> {
    pub identity: ClientIdentity,
    pub layout: StorageLayout,
    display_name: String,
    trust_store: TrustStore<C>,
    #[cfg(any(test, feature = "private-android-typescript"))]
    android_runner: Option<PrivateAndroidReceiver>,
    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    native_scoped_note_runner: Option<(std::sync::Arc<PrivateAndroidRunner>, fn(bool))>,
    #[cfg(any(test, feature = "private-android-typescript"))]
    legacy_recovery_runner: Option<PrivateAndroidRunner>,
    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    v1_export_preview: Option<PrivateV1Export>,
    #[cfg(all(
        any(unix, all(windows, target_arch = "x86_64")),
        any(test, feature = "private-android-typescript")
    ))]
    v3_query_preview: Option<v3_query_shadow::InstalledQuery>,
    #[cfg(feature = "private-synthetic-query-proof")]
    synthetic_query_observer: Option<synthetic_query_proof::Observer>,
    #[cfg(all(
        windows,
        target_arch = "x86_64",
        any(test, feature = "private-android-typescript")
    ))]
    windows_kotlin_raw_comparison: Option<(
        PrivateExportResultRunner,
        tokio::sync::mpsc::Sender<SyntheticRawSnapshotComparison>,
    )>,
    #[cfg(all(
        windows,
        target_arch = "x86_64",
        any(test, feature = "private-android-typescript")
    ))]
    windows_kotlin_raw_before_publication: Option<(
        PrivateExportResultRunner,
        tokio::sync::mpsc::Sender<SyntheticRawSnapshotComparison>,
    )>,
    #[cfg(any(test, feature = "private-android-typescript"))]
    loopback_reads: bool,
}

struct PairedWakeListener<'a, C> {
    client: &'a DirectClient<C>,
    selected: Uuid,
    platform: Option<PeerPlatform>,
    listener: TcpListener,
    bound_port: u16,
}

enum WakeReadiness {
    Active,
    Inactive,
    Unreachable,
    AttemptTimedOut,
}

impl<C: crate::credentials::CredentialStore> PairedWakeListener<'_, C> {
    async fn readiness(
        &self,
        attempt_timeout: Duration,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<WakeReadiness, ClientError> {
        let attempt = tokio::select! {
            result = self.client.status_on_listener(
                &self.listener,
                self.selected,
                self.bound_port,
                attempt_timeout,
            ) => result,
            () = tokio::time::sleep_until(deadline) => return Err(ClientError::TimedOut),
            () = cancellation.cancelled() => return Err(ClientError::WaitCancelled),
        };
        match attempt {
            Ok(result) if source_status_is_active(&result.status) => Ok(WakeReadiness::Active),
            Ok(_) => Ok(WakeReadiness::Inactive),
            Err(ClientError::TimedOut) => Ok(WakeReadiness::AttemptTimedOut),
            Err(ClientError::Connection(_)) => Ok(WakeReadiness::Unreachable),
            Err(error) => Err(error),
        }
    }

    async fn request_enrolled_wake(
        &self,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<bool, ClientError> {
        if self.platform == Some(PeerPlatform::Android) {
            return Ok(false);
        }
        let (Some(base_url), Ok(Some(credential))) = (
            crate::wake::worker_base_url(),
            self.client.wake_credential(self.selected).await,
        ) else {
            return Ok(false);
        };

        // Bind happens before this P2 attempt. Missing enrollment, an unreachable Worker, or a
        // rejected request degrades silently to P1; the health-data path never depends on it.
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(ClientError::TimedOut);
        }
        if cancellation.is_cancelled() {
            return Err(ClientError::WaitCancelled);
        }
        tokio::select! {
            biased;
            () = cancellation.cancelled() => return Err(ClientError::WaitCancelled),
            () = tokio::time::sleep(remaining) => return Err(ClientError::TimedOut),
            _ = crate::wake::request_wake(
                &base_url,
                &credential.wake_id,
                &credential.wake_key,
                &self.client.display_name,
            ) => {}
        }
        Ok(true)
    }
}

impl DirectClient<OsCredentialStore> {
    /// Open the durable portable direct-client context.
    ///
    /// # Errors
    ///
    /// Returns an error when private storage or the installation identity is unavailable.
    pub fn open() -> Result<Self, ClientError> {
        Self::with_credentials(StorageLayout::discover()?, OsCredentialStore)
    }
}

impl<C: crate::credentials::CredentialStore> DirectClient<C> {
    /// Open a direct client with explicit private storage and a credential provider.
    ///
    /// # Errors
    ///
    /// Returns an error when private storage or the installation identity is unavailable.
    pub fn with_credentials(layout: StorageLayout, credentials: C) -> Result<Self, ClientError> {
        let identity = IdentityStore::new(layout.clone()).load_or_create(Utc::now())?;
        Ok(Self {
            identity,
            layout,
            display_name: local_display_name(),
            trust_store: TrustStore::new(credentials),
            #[cfg(any(test, feature = "private-android-typescript"))]
            android_runner: None,
            #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
            native_scoped_note_runner: None,
            #[cfg(any(test, feature = "private-android-typescript"))]
            legacy_recovery_runner: None,
            #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
            v1_export_preview: None,
            #[cfg(all(
                any(unix, all(windows, target_arch = "x86_64")),
                any(test, feature = "private-android-typescript")
            ))]
            v3_query_preview: None,
            #[cfg(feature = "private-synthetic-query-proof")]
            synthetic_query_observer: None,
            #[cfg(all(
                windows,
                target_arch = "x86_64",
                any(test, feature = "private-android-typescript")
            ))]
            windows_kotlin_raw_comparison: None,
            #[cfg(all(
                windows,
                target_arch = "x86_64",
                any(test, feature = "private-android-typescript")
            ))]
            windows_kotlin_raw_before_publication: None,
            #[cfg(any(test, feature = "private-android-typescript"))]
            loopback_reads: false,
        })
    }

    /// Restrict private synthetic read traffic to a numeric loopback listener.
    #[doc(hidden)]
    #[cfg(any(test, feature = "private-android-typescript"))]
    #[must_use]
    pub fn with_loopback_reads(mut self) -> Self {
        self.loopback_reads = true;
        self
    }

    /// Observe exact, pinned synthetic query proofs on the native loopback connection.
    #[doc(hidden)]
    #[cfg(feature = "private-synthetic-query-proof")]
    #[must_use]
    pub fn with_synthetic_query_proofs(
        mut self,
        pins: Vec<synthetic_query_proof::Pin>,
        reports: tokio::sync::mpsc::Sender<synthetic_query_proof::Proof>,
    ) -> Self {
        self.loopback_reads = true;
        self.synthetic_query_observer = Some(synthetic_query_proof::Observer::new(pins, reports));
        self
    }

    async fn bind_read_listener(&self, port: u16) -> Result<TcpListener, ClientError> {
        #[cfg(any(test, feature = "private-android-typescript"))]
        if self.loopback_reads {
            return TcpListener::bind(("127.0.0.1", port))
                .await
                .map_err(connection_error);
        }
        bind_listener(port).await
    }

    /// Select an explicitly provisioned private runner for admitted Android v2 transfers.
    #[cfg(any(test, feature = "private-android-typescript"))]
    #[must_use]
    pub fn with_private_android_runner(mut self, runner: PrivateAndroidRunner) -> Self {
        self.android_runner = Some(PrivateAndroidReceiver::Explicit(runner));
        self
    }

    /// Qualify only the initial transfer of a fresh Android raw or generated-file request.
    #[cfg(any(test, feature = "private-android-typescript"))]
    #[doc(hidden)]
    #[must_use]
    pub fn with_private_android_fresh_export(
        mut self,
        runner: PrivateAndroidRunner,
        report_completed: fn(),
    ) -> Self {
        self.android_runner = Some(PrivateAndroidReceiver::FreshExport(
            runner,
            report_completed,
        ));
        self
    }

    /// Compare scoped-note stage bytes during the native Android transfer.
    /// The observer has a bounded deadline and cannot approve or veto the native write.
    /// The callback receives whether an attempted comparison matched the native stage.
    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    #[doc(hidden)]
    #[must_use]
    pub fn with_native_android_scoped_note_comparison(
        mut self,
        runner: impl Into<std::sync::Arc<PrivateAndroidRunner>>,
        report_match: fn(bool),
    ) -> Self {
        self.native_scoped_note_runner = Some((runner.into(), report_match));
        self
    }

    /// Observe a confirmed, exact synthetic Android raw receipt through the protected Windows slot.
    #[cfg(all(
        windows,
        target_arch = "x86_64",
        any(test, feature = "private-android-typescript")
    ))]
    #[doc(hidden)]
    #[must_use]
    pub fn with_windows_kotlin_raw_comparison(
        mut self,
        runner: PrivateExportResultRunner,
        observer: tokio::sync::mpsc::Sender<SyntheticRawSnapshotComparison>,
    ) -> Self {
        self.windows_kotlin_raw_comparison = Some((runner, observer));
        self
    }

    /// Compare an exact synthetic Android raw snapshot before native publication through the protected Windows slot.
    #[cfg(all(
        windows,
        target_arch = "x86_64",
        any(test, feature = "private-android-typescript")
    ))]
    #[doc(hidden)]
    #[must_use]
    pub fn with_windows_kotlin_raw_prepublication_comparison(
        mut self,
        runner: PrivateExportResultRunner,
        observer: tokio::sync::mpsc::Sender<SyntheticRawSnapshotComparison>,
    ) -> Self {
        self.windows_kotlin_raw_before_publication = Some((runner, observer));
        self
    }

    /// Select an explicitly installed recovery planner for legacy raw and file resumes.
    #[cfg(any(test, feature = "private-android-typescript"))]
    #[must_use]
    pub fn with_private_legacy_recovery(mut self, runner: PrivateAndroidRunner) -> Self {
        self.legacy_recovery_runner = Some(runner);
        self
    }

    async fn legacy_recovery_action(
        &self,
        state: JobState,
        create_if_missing: bool,
    ) -> Result<DirectRecoveryAction, ClientError> {
        if create_if_missing {
            return Ok(DirectRecoveryAction::for_state(state));
        }
        #[cfg(any(test, feature = "private-android-typescript"))]
        if let Some(runner) = &self.legacy_recovery_runner {
            return runner.plan_recovery(state).await;
        }
        Ok(DirectRecoveryAction::for_state(state))
    }

    /// List locally trusted mobile sources without making a network connection.
    ///
    /// # Errors
    ///
    /// Returns an error when the operating system credential store is unavailable.
    pub async fn paired_devices(&self) -> Result<Vec<TrustedClient>, ClientError> {
        let mut devices = self.load_trust().await?.trusted_clients;
        devices.sort_by_cached_key(|device| device.display_name.to_lowercase());
        Ok(devices)
    }

    /// Resolve the selected paired source platform without making a network connection.
    ///
    /// Existing v1 trust records predate platform metadata and are treated as iOS until their next
    /// authenticated hello updates the record.
    ///
    /// # Errors
    ///
    /// Returns a device-selection or trust-store error.
    pub async fn selected_source_kind(
        &self,
        requested: Option<Uuid>,
    ) -> Result<SourceKind, ClientError> {
        let device = self.selected_source(requested).await?;
        Ok(if device.platform == Some(PeerPlatform::Android) {
            SourceKind::Android
        } else {
            SourceKind::Ios
        })
    }

    /// Resolve the selected paired source record without a network connection.
    ///
    /// # Errors
    ///
    /// Returns a device-selection or trust-store error.
    pub async fn selected_source(
        &self,
        requested: Option<Uuid>,
    ) -> Result<TrustedClient, ClientError> {
        let selected = self.selected_device_id(requested).await?;
        self.paired_devices()
            .await?
            .into_iter()
            .find(|device| device.installation_id.0 == selected)
            .ok_or(ClientError::DeviceNotPaired(selected))
    }

    /// Remove local trust for one mobile source.
    ///
    /// # Errors
    ///
    /// Returns an error when the operating system credential store cannot be updated.
    pub async fn unpair(&self, device_id: Uuid) -> Result<bool, ClientError> {
        let _lease = acquire_trust_lease(self.layout.clone()).await?;
        let mut state = self.load_trust().await?;
        let removed = state.forget_client(device_id);
        self.trust_store.save(&state).await?;
        Ok(removed)
    }

    /// Explicitly replace unusable or unwanted local direct trust with an empty state.
    ///
    /// # Errors
    ///
    /// Returns an error when the native credential store cannot be updated.
    pub async fn reset_trust(&self) -> Result<(), ClientError> {
        let _lease = acquire_trust_lease(self.layout.clone()).await?;
        self.trust_store
            .save(&TrustState::empty(self.identity.installation_id))
            .await
    }

    /// Listen for and pair one foreground Health.md mobile source using platform-specific codes.
    ///
    /// `on_listening` runs only after the port is bound, so callers can safely print connection
    /// instructions before waiting for the source.
    ///
    /// # Errors
    ///
    /// Returns an error for an invalid code/timeout, listener failure, authentication failure,
    /// incompatible source, or unavailable secure storage.
    pub async fn pair<F>(
        &self,
        legacy_apple_pairing_code: &str,
        shared_pairing_code: &str,
        port: u16,
        timeout: Duration,
        on_listening: F,
    ) -> Result<PairingResult, ClientError>
    where
        F: FnOnce(u16),
    {
        self.pair_expected_source(
            legacy_apple_pairing_code,
            shared_pairing_code,
            port,
            timeout,
            None,
            NewPairingPolicy::AllowAny,
            on_listening,
        )
        .await
    }

    /// Listen for and pair one foreground Health.md iPhone.
    ///
    /// A non-iOS peer is rejected and any newly written trust is removed before this returns.
    ///
    /// # Errors
    ///
    /// Returns the same bounded listener, authentication, compatibility, and storage errors as
    /// [`Self::pair`], plus an authentication error when the peer is not an iPhone.
    pub async fn pair_ios<F>(
        &self,
        legacy_apple_pairing_code: &str,
        shared_pairing_code: &str,
        port: u16,
        timeout: Duration,
        on_listening: F,
    ) -> Result<PairingResult, ClientError>
    where
        F: FnOnce(u16),
    {
        self.pair_expected_source(
            legacy_apple_pairing_code,
            shared_pairing_code,
            port,
            timeout,
            Some(SourceKind::Ios),
            NewPairingPolicy::AllowAny,
            on_listening,
        )
        .await
    }

    /// Listen for and onboard the first foreground Health.md iPhone.
    ///
    /// The cross-process trust lease atomically rejects a different new device if another process
    /// added trust after the caller's onboarding preflight.
    ///
    /// # Errors
    ///
    /// Returns [`ClientError::PairingConflict`] when code pairing would add a second trusted device,
    /// plus the bounded errors documented by [`Self::pair_ios`].
    pub async fn pair_first_ios<F>(
        &self,
        legacy_apple_pairing_code: &str,
        shared_pairing_code: &str,
        port: u16,
        timeout: Duration,
        on_listening: F,
    ) -> Result<PairingResult, ClientError>
    where
        F: FnOnce(u16),
    {
        self.pair_expected_source(
            legacy_apple_pairing_code,
            shared_pairing_code,
            port,
            timeout,
            Some(SourceKind::Ios),
            NewPairingPolicy::RequireNoOtherTrust,
            on_listening,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn pair_expected_source<F>(
        &self,
        legacy_apple_pairing_code: &str,
        shared_pairing_code: &str,
        port: u16,
        timeout: Duration,
        expected_source: Option<SourceKind>,
        new_pairing_policy: NewPairingPolicy,
        on_listening: F,
    ) -> Result<PairingResult, ClientError>
    where
        F: FnOnce(u16),
    {
        let legacy_apple_code = crate::handshake::normalize_pairing_code(legacy_apple_pairing_code);
        let shared_code = crate::handshake::normalize_pairing_code(shared_pairing_code);
        if legacy_apple_code.len() != 6 || shared_code.len() != 20 {
            return Err(ClientError::Authentication(
                "shared pairing requires 20 digits; legacy Apple v1 requires 6 digits".into(),
            ));
        }
        let listener = bind_listener(port).await?;
        let bound_port = listener.local_addr().map_err(connection_error)?.port();
        on_listening(bound_port);
        let mut connection = self
            .accept_compatible_with_policy(
                &listener,
                Some((&legacy_apple_code, &shared_code)),
                None,
                timeout,
                new_pairing_policy,
            )
            .await?;
        let device_id = connection.device.installation_id.0;
        let was_new_pairing = connection.was_new_pairing;
        let result = async {
            let (peer, wake_enrollment, _) = exchange_hello(
                &mut connection.channel,
                self.identity.installation_id,
                connection.device.platform,
            )
            .await?;
            let (source, _) = validate_source_peer(&connection.channel, &peer)?;
            if expected_source.is_some_and(|expected| expected != source) {
                return Err(ClientError::Authentication(
                    "the paired source platform is not allowed by this operation".into(),
                ));
            }
            if !pairing_protocol_matches_source(connection.pairing_protocol_version, source) {
                return Err(ClientError::Authentication(
                    "the source platform does not match its pairing protocol".into(),
                ));
            }
            if source == SourceKind::Android {
                let hello =
                    receive_android_source_hello(&mut connection.channel, device_id).await?;
                if hello.source.display_name != connection.device.display_name {
                    return Err(ClientError::Authentication(
                        "the Android source identity changed during negotiation".into(),
                    ));
                }
            }
            self.remember_platform(device_id, peer.platform).await?;
            connection.device.platform = Some(peer.platform);
            if let Some(enrollment) = wake_enrollment {
                self.store_wake_enrollment(device_id, enrollment).await?;
            }
            Ok(PairingResult {
                device: connection.device,
                source,
                port: bound_port,
            })
        }
        .await;
        if result.is_err() && was_new_pairing {
            let _ = self.unpair(device_id).await;
        }
        result
    }

    /// Connect to the selected paired foreground source and request readiness.
    ///
    /// # Errors
    ///
    /// Returns an error for device selection, listener/timeout/authentication failure, or an
    /// incompatible/unexpected source response.
    pub async fn status(
        &self,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<StatusResult, ClientError> {
        let selected = self.selected_device_id(device_id).await?;
        let listener = self.bind_read_listener(port).await?;
        let bound_port = listener.local_addr().map_err(connection_error)?.port();
        self.status_on_listener(&listener, selected, bound_port, timeout)
            .await
    }

    /// Wait for the selected authenticated mobile app to report that it is active.
    ///
    /// The listener remains bound for the complete bounded wake window. Unreachable peers and
    /// authenticated inactive statuses are retried with a 250 ms to 2 s backoff. A local waiter
    /// cancellation is distinct from phone-side durable-job cancellation.
    ///
    /// # Errors
    ///
    /// Returns [`ClientError::WaitCancelled`] on local cancellation, [`ClientError::TimedOut`] on
    /// wake-window expiry, or a non-retryable trust/authentication/protocol error.
    pub async fn wait_for_active_source<F>(
        &self,
        device_id: Option<Uuid>,
        port: u16,
        wake_window: WakeWindow,
        wake_request: bool,
        cancellation: &CancellationToken,
        mut on_progress: F,
    ) -> Result<(), ClientError>
    where
        F: FnMut(WakeProgress),
    {
        if !wake_window.enabled() {
            return Ok(());
        }
        let listener = self.open_paired_wake_listener(device_id, port).await?;
        let started = Instant::now();
        let deadline = started + wake_window.timeout();
        let mut wake_attempted = !wake_request;
        let mut wake_notification_requested = false;
        let mut backoff = WAKE_INITIAL_BACKOFF;
        let mut waiting_reported = false;
        let mut next_progress = WAKE_PROGRESS_INTERVAL;

        loop {
            if cancellation.is_cancelled() {
                return Err(ClientError::WaitCancelled);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(ClientError::TimedOut);
            }
            let attempt_timeout = remaining.min(backoff);
            let attempt_started = Instant::now();
            match listener
                .readiness(attempt_timeout, deadline, cancellation)
                .await?
            {
                WakeReadiness::Active => return Ok(()),
                WakeReadiness::Inactive
                | WakeReadiness::Unreachable
                | WakeReadiness::AttemptTimedOut => {}
            }

            if !wake_attempted {
                wake_attempted = true;
                wake_notification_requested = listener
                    .request_enrolled_wake(deadline, cancellation)
                    .await?;
            }
            let waiting_message =
                wake_progress_message(listener.platform, wake_notification_requested);
            let elapsed = started.elapsed();
            if waiting_reported {
                while elapsed >= next_progress {
                    on_progress(WakeProgress {
                        elapsed_seconds: elapsed.as_secs(),
                        timeout_seconds: wake_window.timeout_seconds(),
                        message: waiting_message,
                    });
                    next_progress += WAKE_PROGRESS_INTERVAL;
                }
            } else {
                waiting_reported = true;
                on_progress(WakeProgress {
                    elapsed_seconds: elapsed.as_secs(),
                    timeout_seconds: wake_window.timeout_seconds(),
                    message: waiting_message,
                });
                while elapsed >= next_progress {
                    next_progress += WAKE_PROGRESS_INTERVAL;
                }
            }

            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(ClientError::TimedOut);
            }
            let delay = attempt_timeout
                .saturating_sub(attempt_started.elapsed())
                .min(remaining);
            if !delay.is_zero() {
                tokio::select! {
                    () = tokio::time::sleep(delay) => {}
                    () = cancellation.cancelled() => return Err(ClientError::WaitCancelled),
                }
            }
            backoff = backoff.saturating_mul(2).min(WAKE_MAXIMUM_BACKOFF);
        }
    }

    /// Run the private TypeScript wait policy through an explicitly pinned desktop installation.
    /// CLI and MCP use the native wait path during coexistence.
    ///
    /// # Errors
    ///
    /// Returns the native selection, authentication, deadline or cancellation error, or an error
    /// if the explicitly selected runner fails launch verification or violates its local protocol.
    #[cfg(any(test, feature = "private-android-typescript"))]
    #[allow(clippy::too_many_arguments)]
    pub async fn wait_for_active_source_with_private_runner<F>(
        &self,
        runner: &PrivateAndroidRunner,
        device_id: Option<Uuid>,
        port: u16,
        wake_window: WakeWindow,
        wake_request: bool,
        cancellation: &CancellationToken,
        on_progress: F,
    ) -> Result<(), ClientError>
    where
        F: FnMut(WakeProgress),
    {
        if !wake_window.enabled() {
            return Ok(());
        }
        if wake_window.timeout_seconds() > MAXIMUM_WAKE_TIMEOUT_SECONDS {
            return Err(ClientError::UnexpectedMessage);
        }
        let listener = self.open_paired_wake_listener(device_id, port).await?;
        runner
            .drive_wake(
                listener,
                wake_window,
                wake_request,
                cancellation,
                on_progress,
            )
            .await
    }

    async fn open_paired_wake_listener(
        &self,
        device_id: Option<Uuid>,
        port: u16,
    ) -> Result<PairedWakeListener<'_, C>, ClientError> {
        let selected = self.selected_device_id(device_id).await?;
        let source = self.selected_source(Some(selected)).await?;
        let listener = self.bind_read_listener(port).await?;
        let bound_port = listener.local_addr().map_err(connection_error)?.port();
        Ok(PairedWakeListener {
            client: self,
            selected,
            platform: source.platform,
            listener,
            bound_port,
        })
    }

    async fn status_on_listener(
        &self,
        listener: &TcpListener,
        selected: Uuid,
        bound_port: u16,
        timeout: Duration,
    ) -> Result<StatusResult, ClientError> {
        let mut connection = self
            .accept_compatible(listener, None, Some(selected), timeout)
            .await?;
        let (peer, wake_enrollment, _) = exchange_hello(
            &mut connection.channel,
            self.identity.installation_id,
            connection.device.platform,
        )
        .await?;
        let (source, application_protocol_version) =
            validate_source_peer(&connection.channel, &peer)?;
        self.remember_platform(selected, peer.platform).await?;
        if let Some(enrollment) = wake_enrollment {
            self.store_wake_enrollment(selected, enrollment).await?;
        }

        let (status, android_capabilities) = match source {
            SourceKind::Ios => {
                connection
                    .channel
                    .send(&DirectMessage::StatusRequest(Unlabeled::from(
                        StatusRequest {
                            requested_at: Utc::now(),
                        },
                    )))
                    .await?;
                let DirectMessage::StatusResponse(Unlabeled { value: mut status }) =
                    receive_message(&mut connection.channel, Duration::from_secs(10)).await?
                else {
                    return Err(ClientError::UnexpectedMessage);
                };
                if status.name != connection.device.display_name
                    || !is_safe_peer_metadata(&status.name, 128)
                    || status
                        .message
                        .as_deref()
                        .is_some_and(|message| !is_safe_peer_message(message))
                {
                    return Err(ClientError::UnexpectedMessage);
                }
                status.message = Some("Authenticated iPhone readiness received.".into());
                (SourceStatus::Ios(status), None)
            }
            SourceKind::Android => {
                let capabilities =
                    receive_android_source_hello(&mut connection.channel, selected).await?;
                connection
                    .channel
                    .send_v2(&v2::Envelope::new(v2::Message::StatusRequest(
                        v2::StatusRequest {
                            requested_at: Utc::now(),
                        },
                    )))
                    .await?;
                let envelope =
                    receive_v2_message(&mut connection.channel, Duration::from_secs(10)).await?;
                let v2::Message::StatusResponse(mut status) = envelope.message else {
                    return Err(ClientError::UnexpectedMessage);
                };
                if status.source != capabilities.source
                    || status.available_products.len() > 32
                    || status
                        .message
                        .as_deref()
                        .is_some_and(|message| !is_safe_peer_message(message))
                {
                    return Err(ClientError::Authentication(
                        "the Android status source identity does not match the paired device"
                            .into(),
                    ));
                }
                status.message = Some("Authenticated Android readiness received.".into());
                (SourceStatus::Android(status), Some(capabilities))
            }
        };
        Ok(StatusResult {
            status,
            peer_capabilities: peer,
            android_capabilities,
            application_protocol_version,
            port: bound_port,
        })
    }

    #[cfg(all(unix, feature = "private-android-typescript"))]
    #[doc(hidden)]
    #[must_use]
    pub fn with_private_v3_query(
        mut self,
        runner: PrivateAndroidRunner,
        report: fn(&str, bool),
        compare_hello: bool,
    ) -> Self {
        self.v3_query_preview = Some(v3_query_shadow::InstalledQuery {
            runner: std::sync::Arc::new(runner),
            report,
            compare_hello,
        });
        self
    }

    #[cfg(all(
        windows,
        target_arch = "x86_64",
        feature = "private-android-typescript"
    ))]
    #[doc(hidden)]
    #[must_use]
    pub fn with_private_windows_v3_query(
        mut self,
        runner: PrivateExportResultRunner,
        report: std::sync::Arc<std::sync::Mutex<WindowsSettledResultFixture>>,
    ) -> Self {
        self.v3_query_preview = Some(v3_query_shadow::InstalledQuery {
            runner: std::sync::Arc::new(runner),
            report,
            compare_hello: true,
        });
        self
    }

    /// Execute one bounded query page on a foreground paired iPhone.
    ///
    /// Query protocol v3 is capability-gated and reuses the deployed iOS pairing and encrypted
    /// transport. No Health.md macOS app or localhost service is involved.
    ///
    /// # Errors
    ///
    /// Returns an error for device selection, listener/authentication failure, missing v3 query
    /// capability, timeout, malformed response, or a stable health-free iPhone rejection.
    #[allow(clippy::too_many_lines)]
    pub async fn query(
        &self,
        request: DirectQueryRequest,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<QueryResult, ClientError> {
        #[cfg(all(
            any(unix, all(windows, target_arch = "x86_64")),
            any(test, feature = "private-android-typescript")
        ))]
        if let Some(preview) = &self.v3_query_preview {
            return v3_query_shadow::INSTALLED_QUERY
                .scope(
                    preview.clone(),
                    self.query_native(request, device_id, port, timeout),
                )
                .await;
        }
        self.query_native(request, device_id, port, timeout).await
    }

    #[allow(clippy::too_many_lines)]
    async fn query_native(
        &self,
        mut request: DirectQueryRequest,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<QueryResult, ClientError> {
        if request.protocol_version != IOS_QUERY_APPLICATION_PROTOCOL_VERSION
            || request
                .query
                .get("schema")
                .and_then(serde_json::Value::as_str)
                != Some("healthmd.query_request")
            || request
                .query
                .get("schema_version")
                .and_then(serde_json::Value::as_i64)
                != Some(1)
        {
            return Err(ClientError::QueryUnsupported);
        }
        let selected = self.selected_device_id(device_id).await?;
        let listener = self.bind_read_listener(port).await?;
        let bound_port = listener.local_addr().map_err(connection_error)?.port();
        let mut connection = self
            .accept_compatible(&listener, None, Some(selected), timeout)
            .await?;
        let (peer, _wake_enrollment, _) = exchange_hello(
            &mut connection.channel,
            self.identity.installation_id,
            connection.device.platform,
        )
        .await?;
        let (source, _) = validate_source_peer(&connection.channel, &peer)?;
        self.remember_platform(selected, peer.platform).await?;
        if source != SourceKind::Ios {
            return Err(ClientError::QueryUnsupported);
        }
        #[cfg(all(
            any(unix, all(windows, target_arch = "x86_64")),
            any(test, feature = "private-android-typescript")
        ))]
        let shadow = v3_query_shadow::input(&request, &peer);
        #[cfg(feature = "private-synthetic-query-proof")]
        let proof = self
            .synthetic_query_observer
            .as_ref()
            .and_then(|observer| observer.request(&request));
        let admission = admit_query_page(&mut request, &peer);
        #[cfg(all(
            any(unix, all(windows, target_arch = "x86_64")),
            any(test, feature = "private-android-typescript")
        ))]
        if let Some(frame) = shadow {
            v3_query_shadow::compare(frame, &request, &admission).await;
        }
        let (max_items, max_bytes) = admission?;

        let request_id = request.request_id;
        let history_query = request.query.clone();
        #[cfg(feature = "private-synthetic-query-proof")]
        let proof = proof.and_then(|proof| proof.admit(&history_query));
        #[cfg(all(
            any(unix, all(windows, target_arch = "x86_64")),
            any(test, feature = "private-android-typescript")
        ))]
        let history_binding = v3_query_shadow::HistoryBinding {
            query: &history_query,
            trusted_peer: self.identity.installation_id.0,
            source: selected,
        };
        connection
            .channel
            .send(&DirectMessage::QueryRequest(Unlabeled::from(request)))
            .await?;
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(ClientError::TimedOut);
            }
            #[cfg(all(
                any(unix, all(windows, target_arch = "x86_64")),
                any(test, feature = "private-android-typescript")
            ))]
            let (incoming, wire) =
                v3_query_shadow::receive(&mut connection.channel, remaining).await;
            #[cfg(not(all(
                any(unix, all(windows, target_arch = "x86_64")),
                any(test, feature = "private-android-typescript")
            )))]
            let incoming = receive_message(&mut connection.channel, remaining).await;
            #[cfg(all(
                any(unix, all(windows, target_arch = "x86_64")),
                any(test, feature = "private-android-typescript")
            ))]
            if matches!(incoming, Err(ClientError::MalformedPacket)) {
                if let Some(wire) = wire {
                    v3_query_shadow::compare_reply(
                        wire,
                        request_id,
                        max_items,
                        max_bytes,
                        v3_query_shadow::malformed(),
                        &history_binding,
                    )
                    .await;
                }
                return Err(ClientError::MalformedPacket);
            }
            match incoming? {
                DirectMessage::QueryResponse(Unlabeled { value }) => {
                    let validation = validate_query_page(&value, request_id, max_items, max_bytes);
                    let history = if validation.is_ok() {
                        crate::history::validate_response(
                            &value.response,
                            &history_query,
                            self.identity.installation_id.0,
                            selected,
                        )
                        .map_err(|_| ClientError::MalformedPacket)
                    } else {
                        Err(ClientError::MalformedPacket)
                    };
                    #[cfg(all(
                        any(unix, all(windows, target_arch = "x86_64")),
                        any(test, feature = "private-android-typescript")
                    ))]
                    if let Some(wire) = wire {
                        let expected =
                            v3_query_shadow::page_verdict(&value, &validation, history.is_ok());
                        v3_query_shadow::compare_reply(
                            wire,
                            request_id,
                            max_items,
                            max_bytes,
                            expected,
                            &history_binding,
                        )
                        .await;
                    }
                    validation?;
                    history?;
                    #[cfg(feature = "private-synthetic-query-proof")]
                    if let Some(proof) = proof {
                        proof.page(&value.response);
                    }
                    return Ok(QueryResult {
                        response: value.response,
                        port: bound_port,
                    });
                }
                DirectMessage::QueryRejected(Unlabeled { value }) => {
                    let validation = validate_query_rejection(&value, request_id);
                    #[cfg(all(
                        any(unix, all(windows, target_arch = "x86_64")),
                        any(test, feature = "private-android-typescript")
                    ))]
                    if let Some(wire) = wire {
                        let expected = v3_query_shadow::rejection_verdict(&value, &validation);
                        v3_query_shadow::compare_reply(
                            wire,
                            request_id,
                            max_items,
                            max_bytes,
                            expected,
                            &history_binding,
                        )
                        .await;
                    }
                    validation?;
                    #[cfg(feature = "private-synthetic-query-proof")]
                    if let Some(proof) = proof {
                        proof.rejection();
                    }
                    return Err(ClientError::QueryRejected {
                        code: value.code,
                        message: "the iPhone rejected the bounded query".into(),
                        retryable: value.retryable,
                    });
                }
                DirectMessage::Ping(Empty {}) => {
                    connection
                        .channel
                        .send(&DirectMessage::Pong(Empty {}))
                        .await?;
                }
                _ => return Err(ClientError::UnexpectedMessage),
            }
        }
    }

    /// Start or resume a durable Android v2 export.
    ///
    /// # Errors
    ///
    /// Returns an error for incompatible source/product, changed request/destination, transfer
    /// protocol violations, interruption, cancellation, validation, or destination commit failure.
    pub async fn export_android(
        &self,
        request: v2::ExportRequest,
        destination_root: Option<std::path::PathBuf>,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<AndroidExportResult, ClientError> {
        self.export_android_for(
            request,
            destination_root,
            device_id,
            port,
            timeout,
            true,
            #[cfg(any(test, feature = "private-android-typescript"))]
            None,
        )
        .await
    }

    #[allow(clippy::too_many_arguments, clippy::too_many_lines)]
    async fn export_android_for(
        &self,
        request: v2::ExportRequest,
        destination_root: Option<std::path::PathBuf>,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
        create_if_missing: bool,
        #[cfg(any(test, feature = "private-android-typescript"))] recovery: Option<
            PrivateAndroidRecovery<'_>,
        >,
    ) -> Result<AndroidExportResult, ClientError> {
        validate_v2_job_time(request.created_at, request.expires_at)?;
        let selected = self.selected_device_id(device_id).await?;
        let local_root = destination_root.as_deref().map(std::path::Path::to_str);
        ExportBinding::Request {
            source: request.source_installation_id,
            selected,
            generated: matches!(request.product, v2::ExportProduct::GeneratedFilesV1 { .. }),
            wire_destination: request.destination.is_some(),
            local_destination: match local_root {
                None => LocalDestination::Absent,
                Some(Some(_)) => LocalDestination::Utf8,
                Some(None) => LocalDestination::InvalidEncoding,
            },
        }
        .check()?;
        let destination_root = local_root.flatten().map(ToOwned::to_owned);
        let jobs = V2JobStore::new(self.layout.clone())?;
        let _ = jobs.remove_expired(Utc::now())?;
        let (_execution, mut record) =
            match jobs.open_for_export(&request, destination_root.as_deref(), create_if_missing)? {
                V2ExportAdmission::Completed => {
                    #[cfg(any(test, feature = "private-android-typescript"))]
                    if let Some(PrivateAndroidRecovery::Planner(runner)) = recovery {
                        runner.plan_recovery(JobState::Completed).await?;
                    }
                    return Ok(AndroidExportResult {
                        receipt: V2ArtifactReceiver::new(self.layout.clone(), jobs)
                            .receipt(request.job_id)?,
                        port,
                    });
                }
                V2ExportAdmission::Execute(execution, record) => (execution, *record),
            };
        let required = chrono::Duration::from_std(timeout).map_err(|_| ClientError::JobExpired)?;
        let ensure_lifetime = || {
            if request.expires_at - Utc::now() <= required {
                return Err(ClientError::JobExpired);
            }
            Ok(())
        };
        #[cfg(any(test, feature = "private-android-typescript"))]
        let configured_transfer = || {
            self.android_runner
                .as_ref()
                .and_then(|receiver| receiver.for_export(&record, create_if_missing))
        };
        #[cfg(any(test, feature = "private-android-typescript"))]
        let (recovery_runner, transfer) = match recovery {
            Some(PrivateAndroidRecovery::PausedTransfer {
                runner,
                expected,
                report_completed,
            }) if record == *expected
                && record.state == JobState::Paused
                && matches!(
                    record.request.product,
                    v2::ExportProduct::GeneratedFilesV1 { .. }
                        | v2::ExportProduct::AndroidProviderNativeSnapshotV1 { .. }
                ) =>
            {
                (Some(runner), Some((runner, Some(report_completed))))
            }
            // A changed record uses incumbent recovery, including confirmation-only jobs.
            Some(PrivateAndroidRecovery::PausedTransfer { .. }) => (None, None),
            Some(PrivateAndroidRecovery::Planner(runner)) => (Some(runner), configured_transfer()),
            None => (None, configured_transfer()),
        };
        ensure_lifetime()?;
        let action = DirectRecoveryAction::for_state(record.state);
        #[cfg(any(test, feature = "private-android-typescript"))]
        let action = if let Some(runner) = recovery_runner {
            let plan = runner.plan_recovery(record.state).await?;
            ensure_lifetime()?;
            plan
        } else {
            action
        };
        if action == DirectRecoveryAction::Blocked {
            return Err(ClientError::JobNotResumable(
                request.job_id,
                format!("{:?}", record.state).to_lowercase(),
            ));
        }
        let local = self.identity.installation_id.0;
        ExportBinding::Retained {
            selected,
            local,
            saved: record.peer_binding.as_ref(),
        }
        .check()?;
        record.peer_binding = Some(v2::PeerBinding {
            source_installation_id: selected,
            destination_installation_id: local,
        });
        if action == DirectRecoveryAction::Connect {
            record.state = JobState::Connecting;
            record.updated_at = Utc::now();
            record.message = Some("Waiting for the paired Android source to connect.".into());
        }
        jobs.save(&record)?;

        let operation_deadline = Instant::now() + timeout;
        let listener = bind_listener(port).await?;
        let bound_port = listener.local_addr().map_err(connection_error)?.port();
        let overall_remaining = operation_deadline.saturating_duration_since(Instant::now());
        if overall_remaining.is_zero() {
            return Err(ClientError::TimedOut);
        }
        let result = async {
            let mut connection = self
                .accept_compatible(&listener, None, Some(selected), overall_remaining)
                .await?;
            let extensions = negotiate_android_export_peer(
                &mut connection.channel,
                self.identity.installation_id,
                connection.device.platform,
            )
            .await?;
            self.remember_platform(selected, PeerPlatform::Android)
                .await?;
            admit_android_export_request(&mut connection.channel, selected, &request).await?;
            #[cfg(any(test, feature = "private-android-typescript"))]
            if let Some((runner, report_completed)) = transfer {
                let receiver = AndroidTransferReceiver::new(
                    self.layout.clone(),
                    &jobs,
                    &request,
                    self.identity.installation_id.0,
                    operation_deadline,
                    extensions.scoped_daily_note_version,
                )?;
                let result = runner
                    .drive(
                        receiver,
                        &request,
                        &mut connection.channel,
                        operation_deadline,
                    )
                    .await;
                if result.is_ok()
                    && let Some(report_completed) = report_completed
                {
                    report_completed();
                }
                return result;
            }
            connection
                .channel
                .send_v2(&v2::Envelope::new(v2::Message::ExportRequest(
                    request.clone(),
                )))
                .await?;
            let remaining = operation_deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(ClientError::TimedOut);
            }
            self.process_android_export(
                &mut connection.channel,
                &request,
                &jobs,
                remaining,
                extensions.scoped_daily_note_version,
            )
            .await
        }
        .await;

        match result {
            Ok(receipt) => {
                #[cfg(all(
                    windows,
                    target_arch = "x86_64",
                    any(test, feature = "private-android-typescript")
                ))]
                if let Some((runner, observer)) = &self.windows_kotlin_raw_comparison {
                    runner.observe_kotlin_raw_snapshot(&self.layout, &request, &receipt, observer);
                }
                Ok(AndroidExportResult {
                    receipt,
                    port: bound_port,
                })
            }
            Err(error) => {
                if let Ok(mut paused) = jobs.load(request.job_id) {
                    if !paused.state.is_terminal()
                        && paused.state != JobState::AwaitingPeerAcknowledgement
                    {
                        paused.state = JobState::Paused;
                        paused.updated_at = Utc::now();
                        paused.message = Some("Direct export paused before completion.".into());
                        let _ = jobs.save(&paused);
                    }
                }
                if matches!(
                    error,
                    ClientError::InvalidTransfer(_)
                        | ClientError::ExportRejected(_)
                        | ClientError::Cancelled
                        | ClientError::JobNotResumable(_, _)
                ) {
                    Err(error)
                } else {
                    Err(ClientError::ExportPaused(request.job_id))
                }
            }
        }
    }

    /// Resume a durable Android export without changing its request or destination.
    ///
    /// # Errors
    ///
    /// Returns an error when the job is absent/non-resumable or transfer fails.
    pub async fn resume_android(
        &self,
        job_id: Uuid,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<AndroidExportResult, ClientError> {
        self.resume_android_for(
            job_id,
            device_id,
            port,
            timeout,
            #[cfg(any(test, feature = "private-android-typescript"))]
            None,
        )
        .await
    }

    /// Resume through an explicitly installed private TypeScript recovery planner.
    /// The planner receives only the state of a native-admitted durable job.
    ///
    /// # Errors
    ///
    /// Returns the native resume error or an error when the runner cannot verify its plan.
    #[cfg(any(test, feature = "private-android-typescript"))]
    pub async fn resume_android_with_private_recovery(
        &self,
        runner: &PrivateAndroidRunner,
        job_id: Uuid,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<AndroidExportResult, ClientError> {
        self.resume_android_for(
            job_id,
            device_id,
            port,
            timeout,
            Some(PrivateAndroidRecovery::Planner(runner)),
        )
        .await
    }

    /// Qualify the private TypeScript receiver against an exact paused raw or generated-file job.
    /// Rust still owns source authentication, the execution lease and durable writes.
    ///
    /// # Errors
    ///
    /// Returns native resume errors or errors reported by the qualified receiver.
    #[cfg(any(test, feature = "private-android-typescript"))]
    #[doc(hidden)]
    pub async fn resume_android_with_private_transfer(
        &self,
        runner: &PrivateAndroidRunner,
        expected: &V2JobRecord,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
        report_completed: fn(),
    ) -> Result<AndroidExportResult, ClientError> {
        self.resume_android_for(
            expected.request.job_id,
            device_id,
            port,
            timeout,
            Some(PrivateAndroidRecovery::PausedTransfer {
                runner,
                expected,
                report_completed,
            }),
        )
        .await
    }

    async fn resume_android_for(
        &self,
        job_id: Uuid,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
        #[cfg(any(test, feature = "private-android-typescript"))] recovery: Option<
            PrivateAndroidRecovery<'_>,
        >,
    ) -> Result<AndroidExportResult, ClientError> {
        let jobs = V2JobStore::new(self.layout.clone())?;
        let record = jobs.load(job_id)?;
        let selected = record.request.source_installation_id;
        ExportBinding::Resume {
            source: selected,
            requested: device_id,
        }
        .check()?;
        self.export_android_for(
            record.request,
            record.destination_root.map(Into::into),
            Some(selected),
            port,
            timeout,
            false,
            #[cfg(any(test, feature = "private-android-typescript"))]
            recovery,
        )
        .await
    }

    /// Read a durable Android v2 job without contacting the source.
    ///
    /// # Errors
    ///
    /// Returns an error when the job is absent, expired, or corrupt.
    pub fn v2_job_record(&self, job_id: Uuid) -> Result<V2JobRecord, ClientError> {
        V2JobStore::new(self.layout.clone())?.load(job_id)
    }

    /// Start or resume a durable strict-raw export over Manual IP/Tailscale.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid requests/jobs, peer selection or authentication failure,
    /// protocol violations, interrupted transfer, cancellation, or durable storage failure.
    pub async fn export_raw(
        &self,
        request: ExportRequest,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<RawExportResult, ClientError> {
        self.export_raw_for(request, device_id, port, timeout, true)
            .await
    }

    /// Select the sealed transfer operations for an explicitly admitted synthetic v1 export.
    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    #[doc(hidden)]
    #[must_use]
    pub fn with_private_v1_export(
        mut self,
        runner: PrivateAndroidRunner,
        reports: PrivateV1ExportReports,
    ) -> Self {
        self.v1_export_preview = Some(PrivateV1Export { runner, reports });
        self
    }

    async fn select_v1_negotiation(
        &self,
        local: &TransferCapabilities,
        peer: &TransferCapabilities,
        #[allow(unused_variables)] timeout: Duration,
    ) -> Option<TransferNegotiation> {
        let native = negotiate_transfer(local, peer);
        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
        v3_query_shadow::compare_transfer(local, peer, native).await;
        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
        if let Some(preview) = &self.v1_export_preview
            && let Some(report_match) = preview.reports.negotiation
        {
            let deadline = Instant::now() + timeout.min(Duration::from_secs(15));
            let candidate = preview
                .runner
                .v1_negotiation_candidate(local, peer, deadline)
                .await;
            let matched = candidate == Some(native);
            report_match(matched);
            if matched {
                return candidate.flatten();
            }
        }
        native
    }

    #[cfg(any(
        all(unix, any(test, feature = "private-android-typescript")),
        all(test, windows, target_arch = "x86_64")
    ))]
    async fn qualify_v1_session(
        &self,
        binding: v1_session_shadow::SessionBinding<'_>,
        #[allow(unused_variables)] deadline: Instant,
    ) -> Result<(), ClientError> {
        #[cfg(test)]
        binding.compare_before_journal().await;
        #[cfg(unix)]
        if let Some(preview) = &self.v1_export_preview
            && let Some(report) = preview.reports.session
        {
            return binding
                .select(
                    &preview.runner,
                    deadline.min(Instant::now() + Duration::from_secs(15)),
                    report,
                )
                .await;
        }
        Ok(())
    }

    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    async fn qualify_v1_receiver<T>(
        &self,
        select_report: impl FnOnce(&PrivateV1Export) -> Option<fn(bool)>,
        deadline: Instant,
        native: impl FnOnce() -> Result<T, ClientError>,
        project: impl FnOnce(
            v1_receive_qualification::Observation,
            &Result<T, ClientError>,
        ) -> Option<(serde_json::Value, serde_json::Value)>,
    ) -> Result<T, ClientError> {
        let Some((preview, report)) = self
            .v1_export_preview
            .as_ref()
            .and_then(|preview| select_report(preview).map(|report| (preview, report)))
        else {
            return native();
        };

        let (result, observation) = v1_receive_qualification::capture(native);
        let matched = if let Some((frame, expected)) =
            observation.and_then(|observed| project(observed, &result))
        {
            preview
                .runner
                .compare_v1_receiver(
                    std::iter::once(frame),
                    expected,
                    deadline.min(Instant::now() + Duration::from_secs(15)),
                )
                .await
        } else {
            false
        };
        report(matched);
        result
    }

    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    async fn qualify_v1_finalization<T>(
        &self,
        deadline: Instant,
        native: impl FnOnce() -> Result<T, ClientError>,
        project_finalization: impl FnOnce(
            serde_json::Value,
            &Result<T, ClientError>,
        ) -> Option<(serde_json::Value, serde_json::Value)>,
        project_artifact: impl FnOnce(
            v1_receive_qualification::ArtifactObservation,
            &Result<T, ClientError>,
        ) -> Option<(Vec<serde_json::Value>, serde_json::Value)>,
    ) -> Result<T, ClientError> {
        let Some(preview) = &self.v1_export_preview else {
            return native();
        };
        let reports = &preview.reports;
        if reports.finalization.is_none() && reports.artifact.is_none() && reports.corpus.is_none()
        {
            return native();
        }
        let capture = || {
            v1_receive_qualification::capture_result(
                reports.finalization.is_some(),
                reports.artifact.is_some(),
                native,
            )
        };
        let ((result, receiver, artifact), corpus) = if reports.corpus.is_some() {
            v1_corpus_shadow::capture(capture)
        } else {
            (capture(), None)
        };
        if let Some(report) = reports.corpus {
            let matched =
                if let Some((frame, expected)) = corpus.and_then(v1_corpus_shadow::comparison) {
                    preview
                        .runner
                        .compare_v1_receiver(
                            std::iter::once(frame),
                            expected,
                            deadline.min(Instant::now() + Duration::from_secs(15)),
                        )
                        .await
                } else {
                    false
                };
            report(matched);
        }
        if let Some(report) = reports.finalization {
            let matched = if let Some((frame, expected)) = receiver
                .and_then(|entry| entry.frame)
                .and_then(|frame| project_finalization(frame, &result))
            {
                preview
                    .runner
                    .compare_v1_receiver(
                        std::iter::once(frame),
                        expected,
                        deadline.min(Instant::now() + Duration::from_secs(15)),
                    )
                    .await
            } else {
                false
            };
            report(matched);
        }
        if let Some(report) = reports.artifact {
            let matched = if let Some((frames, expected)) = project_artifact(artifact, &result) {
                preview
                    .runner
                    .compare_v1_receiver(
                        frames.into_iter(),
                        expected,
                        deadline.min(Instant::now() + Duration::from_secs(15)),
                    )
                    .await
            } else {
                false
            };
            report(matched);
        }
        result
    }

    async fn select_v1_terminal_action(
        &self,
        payload: &SecurePayload,
        job_id: SwiftUuid,
        finalized: bool,
        #[allow(unused_variables)] deadline: Instant,
    ) -> TerminalAction {
        let native = v1_terminal_control::transfer_action(payload, job_id, finalized);
        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
        v1_terminal_control_shadow::compare_transfer(payload, job_id, finalized, native).await;
        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
        return self
            .select_v1_terminal_candidate(native, deadline, || {
                v1_terminal_control_shadow::transfer_frame(payload, job_id, finalized, native)
            })
            .await;
        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
        native
    }

    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    async fn select_v1_terminal_candidate(
        &self,
        native: TerminalAction,
        deadline: Instant,
        frame: impl FnOnce() -> Option<serde_json::Value>,
    ) -> TerminalAction {
        if let Some(preview) = &self.v1_export_preview
            && let Some(report) = preview.reports.terminal
            && let Some(frame) = frame()
        {
            let candidate = preview
                .runner
                .v1_terminal_candidate(
                    frame,
                    deadline.min(Instant::now() + Duration::from_secs(15)),
                )
                .await;
            if let Some(candidate) = candidate.filter(|action| *action == native) {
                report(true);
                return candidate;
            }
            report(false);
        }
        native
    }

    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    async fn compare_v1_job_admission(
        &self,
        input: JobAdmission,
        native: v1_job_admission::Admission,
    ) {
        if let Some(preview) = &self.v1_export_preview
            && let Some(report) = preview.reports.job_admission
        {
            let frame = serde_json::json!({
                "version":1,"role":"direct_v1_job_admission_compare","input":input,
            });
            report(
                preview
                    .runner
                    .compare_v1_receiver(
                        std::iter::once(frame),
                        serde_json::json!(native),
                        Instant::now() + Duration::from_secs(15),
                    )
                    .await,
            );
        }
    }

    async fn send_v1_export_request(
        &self,
        channel: &mut SecureChannel,
        request: &ExportRequest,
        #[allow(unused_variables)] timeout: Duration,
    ) -> Result<(), ClientError> {
        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
        if let Some(preview) = &self.v1_export_preview
            && let Some(report_match) = preview.reports.wire
        {
            let deadline = Instant::now() + timeout.min(Duration::from_secs(15));
            return channel
                .send_v1_export_with_preview(request, &preview.runner, report_match, deadline)
                .await;
        }
        channel
            .send(&DirectMessage::ExportRequest(Unlabeled::from(
                request.clone(),
            )))
            .await
    }

    async fn admit_legacy_connection(
        &self,
        jobs: &JobStore,
        record: &JobRecord,
        timeout: Duration,
        create_if_missing: bool,
    ) -> Result<(), ClientError> {
        ensure_job_execution_window(record, timeout)?;
        if matches!(
            record.state,
            JobState::Cancelled | JobState::CancellationPending | JobState::Failed
        ) || jobs.cancellation_requested(record.request.job_id.0)
        {
            return Err(ClientError::JobNotResumable(
                record.request.job_id.0,
                format!("{:?}", record.state).to_lowercase(),
            ));
        }
        let action = self
            .legacy_recovery_action(record.state, create_if_missing)
            .await?;
        ensure_job_execution_window(record, timeout)?;
        if !matches!(
            action,
            DirectRecoveryAction::Connect | DirectRecoveryAction::Reconcile
        ) || jobs.cancellation_requested(record.request.job_id.0)
        {
            return Err(ClientError::JobNotResumable(
                record.request.job_id.0,
                format!("{:?}", record.state).to_lowercase(),
            ));
        }
        Ok(())
    }

    #[allow(clippy::too_many_lines)]
    async fn export_raw_for(
        &self,
        request: ExportRequest,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
        create_if_missing: bool,
    ) -> Result<RawExportResult, ClientError> {
        if request.response_mode != ResponseMode::RawJson || request.raw_profile.is_none() {
            return Err(ClientError::InvalidTransfer(
                "raw export request has incompatible response settings".into(),
            ));
        }
        validate_v1_job_time(request.created_at)?;
        let selected = self.selected_device_id(device_id).await?;
        let jobs = JobStore::new(self.layout.clone())?;
        let _ = jobs.remove_expired(Utc::now())?;
        let (_execution, mut record) = match jobs.open_for_export(&request, create_if_missing)? {
            ExportAdmission::Completed => {
                if self
                    .legacy_recovery_action(JobState::Completed, create_if_missing)
                    .await?
                    != DirectRecoveryAction::Cached
                {
                    return Err(ClientError::UnexpectedMessage);
                }
                let receiver = RawReceiver::new(self.layout.clone(), jobs);
                #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                let artifact = self
                    .qualify_v1_receiver(
                        |preview| preview.reports.retained,
                        Instant::now() + timeout,
                        || receiver.artifact(request.job_id.0),
                        v1_retained_result_shadow::raw_comparison,
                    )
                    .await;
                #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                let artifact = receiver.artifact(request.job_id.0);
                #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                v1_retained_result_shadow::compare_raw(&artifact).await;
                return Ok(RawExportResult {
                    artifact: artifact?,
                    port,
                });
            }
            ExportAdmission::Execute(execution, record) => (execution, *record),
        };
        self.admit_legacy_connection(&jobs, &record, timeout, create_if_missing)
            .await?;
        let intended_binding = PeerBinding {
            source_installation_id: SwiftUuid(selected),
            destination_installation_id: self.identity.installation_id,
        };
        if record
            .peer_binding
            .as_ref()
            .is_some_and(|binding| binding != &intended_binding)
        {
            return Err(ClientError::DeviceNotPaired(selected));
        }
        record.peer_binding = Some(intended_binding);
        record.state = JobState::Connecting;
        record.updated_at = Utc::now();
        record.message = Some("Waiting for the paired iPhone to connect.".into());
        jobs.save(&record)?;

        let listener = bind_listener(port).await?;
        let bound_port = listener.local_addr().map_err(connection_error)?.port();
        let result = async {
            let mut connection = self
                .accept_compatible(&listener, None, Some(selected), timeout)
                .await?;
            let (peer, _wake_enrollment, extensions) = exchange_hello(
                &mut connection.channel,
                self.identity.installation_id,
                connection.device.platform,
            )
            .await?;
            validate_iphone_peer(&connection.channel, &peer)?;
            let local = PeerCapabilities::portable_cli(self.identity.installation_id).transfer;
            let negotiation = self
                .select_v1_negotiation(&local, &peer.transfer, timeout)
                .await;
            let negotiation = negotiation.ok_or_else(|| {
                ClientError::Authentication(
                    "the iPhone cannot negotiate bounded direct transfer".into(),
                )
            })?;
            self.send_v1_export_request(&mut connection.channel, &request, timeout)
                .await?;
            self.process_raw_export(
                &mut connection.channel,
                extensions.history_observation_version,
                &request,
                &jobs,
                negotiation.partition_target_bytes,
                timeout,
            )
            .await
        }
        .await;

        match result {
            Ok(artifact) => Ok(RawExportResult {
                artifact,
                port: bound_port,
            }),
            Err(error) => {
                if let Ok(mut paused) = jobs.load(request.job_id.0) {
                    if !paused.state.is_terminal()
                        && paused.state != JobState::AwaitingPeerAcknowledgement
                    {
                        paused.state = JobState::Paused;
                        paused.updated_at = Utc::now();
                        paused.message = Some("Direct export paused before completion.".into());
                        let _ = jobs.save(&paused);
                    }
                }
                if matches!(
                    error,
                    ClientError::InvalidTransfer(_)
                        | ClientError::Cancelled
                        | ClientError::JobNotResumable(_, _)
                ) {
                    Err(error)
                } else {
                    Err(ClientError::ExportPaused(request.job_id.0))
                }
            }
        }
    }

    /// Start or resume a durable production-generated file export.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid destination/request, peer or protocol failure, interrupted
    /// transfer, destination conflict, or durable storage failure.
    pub async fn export_files(
        &self,
        request: ExportRequest,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<FileExportResult, ClientError> {
        self.export_files_for(request, device_id, port, timeout, true)
            .await
    }

    #[allow(clippy::too_many_lines)]
    async fn export_files_for(
        &self,
        request: ExportRequest,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
        create_if_missing: bool,
    ) -> Result<FileExportResult, ClientError> {
        if request.response_mode != ResponseMode::WriteFiles || request.raw_profile.is_some() {
            return Err(ClientError::InvalidTransfer(
                "generated-file request has incompatible response settings".into(),
            ));
        }
        let destination = request.destination.as_ref().ok_or_else(|| {
            ClientError::InvalidTransfer("generated-file destination is missing".into())
        })?;
        let _validated_destination =
            GeneratedDestination::open(std::path::Path::new(&destination.root_path))?;
        validate_v1_job_time(request.created_at)?;
        let selected = self.selected_device_id(device_id).await?;
        let jobs = JobStore::new(self.layout.clone())?;
        let _ = jobs.remove_expired(Utc::now())?;
        let (_execution, mut record) = match jobs.open_for_export(&request, create_if_missing)? {
            ExportAdmission::Completed => {
                if self
                    .legacy_recovery_action(JobState::Completed, create_if_missing)
                    .await?
                    != DirectRecoveryAction::Cached
                {
                    return Err(ClientError::UnexpectedMessage);
                }
                let receiver = FileReceiver::new(self.layout.clone(), jobs);
                #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                let receipt = self
                    .qualify_v1_receiver(
                        |preview| preview.reports.retained,
                        Instant::now() + timeout,
                        || receiver.receipt(request.job_id.0),
                        v1_retained_result_shadow::file_comparison,
                    )
                    .await;
                #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                let receipt = receiver.receipt(request.job_id.0);
                #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                v1_retained_result_shadow::compare_file(&receipt).await;
                return Ok(FileExportResult {
                    receipt: receipt?,
                    port,
                });
            }
            ExportAdmission::Execute(execution, record) => (execution, *record),
        };
        self.admit_legacy_connection(&jobs, &record, timeout, create_if_missing)
            .await?;
        let binding = PeerBinding {
            source_installation_id: SwiftUuid(selected),
            destination_installation_id: self.identity.installation_id,
        };
        if record
            .peer_binding
            .as_ref()
            .is_some_and(|saved| saved != &binding)
        {
            return Err(ClientError::DeviceNotPaired(selected));
        }
        record.peer_binding = Some(binding);
        record.state = JobState::Connecting;
        record.updated_at = Utc::now();
        record.message = Some("Waiting for the paired iPhone to connect.".into());
        jobs.save(&record)?;
        let listener = bind_listener(port).await?;
        let bound_port = listener.local_addr().map_err(connection_error)?.port();
        let result = async {
            let mut connection = self
                .accept_compatible(&listener, None, Some(selected), timeout)
                .await?;
            let (peer, _wake_enrollment, extensions) = exchange_hello(
                &mut connection.channel,
                self.identity.installation_id,
                connection.device.platform,
            )
            .await?;
            validate_iphone_peer(&connection.channel, &peer)?;
            let local = PeerCapabilities::portable_cli(self.identity.installation_id).transfer;
            let negotiation = self
                .select_v1_negotiation(&local, &peer.transfer, timeout)
                .await;
            let negotiation = negotiation.ok_or_else(|| {
                ClientError::Authentication(
                    "the iPhone cannot negotiate bounded direct transfer".into(),
                )
            })?;
            self.send_v1_export_request(&mut connection.channel, &request, timeout)
                .await?;
            self.process_file_export(
                &mut connection.channel,
                extensions,
                &request,
                &jobs,
                negotiation.partition_target_bytes,
                timeout,
            )
            .await
        }
        .await;
        match result {
            Ok(receipt) => Ok(FileExportResult {
                receipt,
                port: bound_port,
            }),
            Err(error) => {
                if let Ok(mut paused) = jobs.load(request.job_id.0) {
                    if !paused.state.is_terminal()
                        && paused.state != JobState::AwaitingPeerAcknowledgement
                    {
                        paused.state = JobState::Paused;
                        paused.updated_at = Utc::now();
                        paused.message = Some("Direct export paused before completion.".into());
                        let _ = jobs.save(&paused);
                    }
                }
                if matches!(
                    error,
                    ClientError::InvalidTransfer(_)
                        | ClientError::Cancelled
                        | ClientError::JobNotResumable(_, _)
                ) {
                    Err(error)
                } else {
                    Err(ClientError::ExportPaused(request.job_id.0))
                }
            }
        }
    }

    /// Resume a durable raw job without allowing its immutable request to change.
    ///
    /// # Errors
    ///
    /// Returns an error when the job is absent/non-resumable or the export fails.
    pub async fn resume_raw(
        &self,
        job_id: Uuid,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<RawExportResult, ClientError> {
        let (request, selected) = self.admit_v1_resume(job_id, device_id).await?;
        self.export_raw_for(request, selected, port, timeout, false)
            .await
    }

    async fn admit_v1_resume(
        &self,
        job_id: Uuid,
        device_id: Option<Uuid>,
    ) -> Result<(ExportRequest, Option<Uuid>), ClientError> {
        let jobs = JobStore::new(self.layout.clone())?;
        let record = jobs.load(job_id)?;
        let input = v1_job_admission(JobOperation::Resume, &record, device_id, &jobs);
        let admission = input.plan();
        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
        v1_job_admission_shadow::compare(input, admission).await;
        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
        self.compare_v1_job_admission(input, admission).await;
        Ok((record.request, input.apply(job_id, admission)?))
    }

    /// Read a durable iOS v1 direct job without contacting the source.
    ///
    /// # Errors
    ///
    /// Returns an error when the job is absent, expired, or corrupt.
    pub fn job_record(&self, job_id: Uuid) -> Result<JobRecord, ClientError> {
        let jobs = JobStore::new(self.layout.clone())?;
        let mut record = jobs.load(job_id)?;
        if jobs.cancellation_requested(job_id) && !record.state.is_terminal() {
            record.state = JobState::CancellationPending;
            record.message = Some("Cancellation is pending delivery to the paired iPhone.".into());
        }
        Ok(record)
    }

    /// Reopen a completed raw artifact from either durable mobile protocol and verify its exact
    /// byte count and SHA-256 before returning a job-bound path.
    ///
    /// # Errors
    ///
    /// Returns an error when the job is absent, incomplete, not a raw product, or changed on disk.
    pub fn raw_artifact(&self, job_id: Uuid) -> Result<DurableRawArtifact, ClientError> {
        match self.job_record(job_id) {
            Ok(record) => {
                if record.request.response_mode != ResponseMode::RawJson {
                    return Err(ClientError::JobNotResumable(job_id, "not_raw".into()));
                }
                if record.state != JobState::Completed {
                    return Err(ClientError::JobNotResumable(
                        job_id,
                        format!("{:?}", record.state).to_lowercase(),
                    ));
                }
                let artifact =
                    RawReceiver::new(self.layout.clone(), JobStore::new(self.layout.clone())?)
                        .artifact(job_id)?;
                let profile = match artifact.profile {
                    healthmd_protocol::wire::RawProfile::CanonicalSourceRecordsV1 => {
                        "canonical_source_records_v1"
                    }
                    healthmd_protocol::wire::RawProfile::HealthDataProjection => {
                        "health_data_projection"
                    }
                };
                Ok(DurableRawArtifact {
                    path: artifact.path,
                    platform: RawArtifactPlatform::Ios,
                    format: "json",
                    profile: profile.to_owned(),
                    history_observation: artifact.history_observation,
                    provider_id: Some("apple_health".to_owned()),
                    status: artifact.status,
                    byte_count: u64::try_from(artifact.byte_count)
                        .map_err(|_| ClientError::InvalidJob)?,
                    sha256: artifact.sha256,
                })
            }
            Err(ClientError::JobNotFound) => {
                let record = self.v2_job_record(job_id)?;
                if record.state != JobState::Completed {
                    return Err(ClientError::JobNotResumable(
                        job_id,
                        format!("{:?}", record.state).to_lowercase(),
                    ));
                }
                let (format, provider_id) = match &record.request.product {
                    v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
                        provider_id,
                        format,
                        ..
                    } => (
                        match format {
                            v2::RawSnapshotFormat::Json => "json",
                            v2::RawSnapshotFormat::Ndjson => "ndjson",
                        },
                        provider_id.clone(),
                    ),
                    _ => {
                        return Err(ClientError::JobNotResumable(job_id, "not_raw".into()));
                    }
                };
                let receipt = V2ArtifactReceiver::new(
                    self.layout.clone(),
                    V2JobStore::new(self.layout.clone())?,
                )
                .receipt(job_id)?;
                Ok(DurableRawArtifact {
                    path: receipt.path,
                    platform: RawArtifactPlatform::Android,
                    format,
                    profile: "android_provider_native_snapshot_v1".to_owned(),
                    history_observation: None,
                    provider_id: Some(provider_id),
                    status: receipt.status,
                    byte_count: receipt.byte_count,
                    sha256: receipt.sha256,
                })
            }
            Err(error) => Err(error),
        }
    }

    /// Materialize a completed canonical projection into the public extraction envelope.
    ///
    /// # Errors
    ///
    /// Returns an error when the durable projection corpus is absent, incomplete, or invalid.
    pub fn extraction(
        &self,
        job_id: Uuid,
        pointers: &[String],
    ) -> Result<RawReceiveArtifact, ClientError> {
        let jobs = JobStore::new(self.layout.clone())?;
        RawReceiver::new(self.layout.clone(), jobs).extraction(job_id, pointers)
    }

    /// Materialize a completed projection as bounded JSONL plus its receipt sidecar.
    ///
    /// # Errors
    ///
    /// Returns an error when the durable projection is absent, invalid, or has an item over 64 MiB.
    pub fn extraction_jsonl(
        &self,
        job_id: Uuid,
        pointers: &[String],
    ) -> Result<JsonlExtractionArtifact, ClientError> {
        let jobs = JobStore::new(self.layout.clone())?;
        RawReceiver::new(self.layout.clone(), jobs).extraction_jsonl(job_id, pointers)
    }

    #[cfg(all(unix, feature = "private-android-typescript"))]
    #[doc(hidden)]
    pub async fn qualified_v1_extraction(
        &self,
        job_id: Uuid,
        pointers: &[String],
    ) -> Result<RawReceiveArtifact, ClientError> {
        self.qualify_v1_extraction_result(
            || self.extraction(job_id, pointers),
            v1_raw_response_shadow::comparison,
        )
        .await
    }

    #[cfg(all(unix, feature = "private-android-typescript"))]
    #[doc(hidden)]
    pub async fn qualified_v1_extraction_jsonl(
        &self,
        job_id: Uuid,
        pointers: &[String],
    ) -> Result<JsonlExtractionArtifact, ClientError> {
        self.qualify_v1_extraction_result(
            || self.extraction_jsonl(job_id, pointers),
            v1_raw_response_shadow::comparison_jsonl,
        )
        .await
    }

    #[cfg(all(unix, feature = "private-android-typescript"))]
    async fn qualify_v1_extraction_result<T>(
        &self,
        native: impl FnOnce() -> Result<T, ClientError>,
        project: impl FnOnce(
            v1_receive_qualification::ArtifactObservation,
            &Result<T, ClientError>,
        ) -> Option<(Vec<serde_json::Value>, serde_json::Value)>,
    ) -> Result<T, ClientError> {
        let Some(preview) = &self.v1_export_preview else {
            return native();
        };
        let Some(report) = preview.reports.extraction else {
            return native();
        };
        let (result, _, artifact) = v1_receive_qualification::capture_result(false, true, native);
        let matched = if let Some((frames, expected)) = project(artifact, &result) {
            preview
                .runner
                .compare_v1_receiver(
                    frames.into_iter(),
                    expected,
                    Instant::now() + Duration::from_secs(15),
                )
                .await
        } else {
            false
        };
        report(matched);
        result
    }

    /// Durably record an explicit cancellation request for an Android job without opening a
    /// network listener. An already-running export process can observe and deliver this marker.
    ///
    /// # Errors
    ///
    /// Returns an error when the job is absent, corrupt, pinned to another device, or terminal in
    /// a state other than already cancelled.
    pub fn request_android_job_cancellation(
        &self,
        job_id: Uuid,
        device_id: Option<Uuid>,
    ) -> Result<(), ClientError> {
        self.prepare_android_job_cancellation(job_id, device_id)
            .map(|_| ())
    }

    /// Deliver a durable cancellation request to the Android source.
    ///
    /// # Errors
    ///
    /// Returns `CancellationPending` if Android does not acknowledge before timeout.
    pub async fn cancel_android_job(
        &self,
        job_id: Uuid,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<(), ClientError> {
        let Some((jobs, selected)) = self.prepare_android_job_cancellation(job_id, device_id)?
        else {
            return Ok(());
        };
        let deadline = Instant::now() + timeout;
        let result = async {
            let listener = bind_listener(port).await?;
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(ClientError::TimedOut);
            }
            let mut connection = self
                .accept_compatible(&listener, None, Some(selected), remaining)
                .await?;
            let (peer, _wake_enrollment, _) = exchange_hello(
                &mut connection.channel,
                self.identity.installation_id,
                connection.device.platform,
            )
            .await?;
            if validate_source_peer(&connection.channel, &peer)?.0 != SourceKind::Android {
                return Err(ClientError::Authentication(
                    "the selected cancellation source is not Android".into(),
                ));
            }
            let _ = receive_android_source_hello(&mut connection.channel, selected).await?;
            connection
                .channel
                .send_v2(&v2::Envelope::new(v2::Message::Cancel(v2::JobPayload {
                    job_id,
                })))
                .await?;
            loop {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(ClientError::TimedOut);
                }
                let envelope = receive_v2_message(&mut connection.channel, remaining).await?;
                match envelope.message {
                    v2::Message::CancelAcknowledged(payload) if payload.job_id == job_id => {
                        jobs.mark_cancelled(job_id)?;
                        return Ok(());
                    }
                    v2::Message::Ping(v2::Empty {}) => {
                        connection
                            .channel
                            .send_v2(&v2::Envelope::new(v2::Message::Pong(v2::Empty {})))
                            .await?;
                    }
                    _ => return Err(ClientError::UnexpectedMessage),
                }
            }
        }
        .await;
        result.map_err(|_| ClientError::CancellationPending(job_id))
    }

    /// Durably record an explicit cancellation request for an iPhone job without opening a
    /// network listener. An already-running export process can observe and deliver this marker.
    ///
    /// # Errors
    ///
    /// Returns an error when the job is absent, corrupt, unbound, pinned to another device, or
    /// terminal in a state other than already cancelled.
    pub fn request_job_cancellation(
        &self,
        job_id: Uuid,
        device_id: Option<Uuid>,
    ) -> Result<(), ClientError> {
        let jobs = JobStore::new(self.layout.clone())?;
        let mut record = jobs.load(job_id)?;
        let input = v1_job_admission(JobOperation::Cancel, &record, device_id, &jobs);
        if input.apply(job_id, input.plan())?.is_some() {
            Self::record_job_cancellation(&jobs, &mut record)?;
        }
        Ok(())
    }

    /// Deliver a durable cancellation request to the job's pinned iPhone.
    ///
    /// # Errors
    ///
    /// Returns `CancellationPending` if iPhone does not acknowledge before the timeout.
    pub async fn cancel_job(
        &self,
        job_id: Uuid,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<(), ClientError> {
        let jobs = JobStore::new(self.layout.clone())?;
        let mut record = jobs.load(job_id)?;
        let input = v1_job_admission(JobOperation::Cancel, &record, device_id, &jobs);
        let admission = input.plan();
        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
        v1_job_admission_shadow::compare(input, admission).await;
        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
        self.compare_v1_job_admission(input, admission).await;
        let Some(selected) = input.apply(job_id, admission)? else {
            return Ok(());
        };
        Self::record_job_cancellation(&jobs, &mut record)?;
        let result = async {
            let listener = bind_listener(port).await?;
            let mut connection = self
                .accept_compatible(&listener, None, Some(selected), timeout)
                .await?;
            let (peer, _wake_enrollment, _) = exchange_hello(
                &mut connection.channel,
                self.identity.installation_id,
                connection.device.platform,
            )
            .await?;
            validate_iphone_peer(&connection.channel, &peer)?;
            connection
                .channel
                .send(&DirectMessage::Cancel(JobIdPayload {
                    job_id: SwiftUuid(job_id),
                }))
                .await?;
            let message = receive_message(&mut connection.channel, timeout).await?;
            let action = v1_terminal_control::cancellation_action(&message, SwiftUuid(job_id));
            #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
            v1_terminal_control_shadow::compare_cancel(&message, SwiftUuid(job_id), action).await;
            #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
            let action = self
                .select_v1_terminal_candidate(action, Instant::now() + timeout, || {
                    Some(v1_terminal_control_shadow::cancel_frame(
                        &message,
                        SwiftUuid(job_id),
                    ))
                })
                .await;
            if action != TerminalAction::Cancel {
                return Err(ClientError::UnexpectedMessage);
            }
            let mut receiver = RawReceiver::new(self.layout.clone(), jobs.clone());
            receiver.cancel(job_id)?;
            jobs.clear_cancellation_request(job_id);
            Ok(())
        }
        .await;
        result.map_err(|_| ClientError::CancellationPending(job_id))
    }

    fn prepare_android_job_cancellation(
        &self,
        job_id: Uuid,
        device_id: Option<Uuid>,
    ) -> Result<Option<(V2JobStore, Uuid)>, ClientError> {
        let jobs = V2JobStore::new(self.layout.clone())?;
        let mut record = jobs.load(job_id)?;
        if record.state == JobState::Cancelled {
            return Ok(None);
        }
        if record.state.is_terminal() {
            return Err(ClientError::JobNotResumable(
                job_id,
                format!("{:?}", record.state).to_lowercase(),
            ));
        }
        let selected = record.request.source_installation_id;
        if let Some(requested) = device_id {
            if requested != selected {
                return Err(ClientError::DeviceNotPaired(requested));
            }
        }
        jobs.request_cancellation(job_id)?;
        record.state = JobState::CancellationPending;
        record.updated_at = Utc::now();
        record.message = Some("Cancellation is pending delivery to Android.".into());
        jobs.save(&record)?;
        Ok(Some((jobs, selected)))
    }

    fn record_job_cancellation(jobs: &JobStore, record: &mut JobRecord) -> Result<(), ClientError> {
        jobs.request_cancellation(record.request.job_id.0)?;
        record.state = JobState::CancellationPending;
        record.updated_at = Utc::now();
        record.message = Some("Cancellation is pending delivery to the paired iPhone.".into());
        jobs.save(record)
    }

    /// Resume a durable generated-file job without changing its request or destination.
    ///
    /// # Errors
    ///
    /// Returns an error when the job is absent/non-resumable or transfer/commit fails.
    pub async fn resume_files(
        &self,
        job_id: Uuid,
        device_id: Option<Uuid>,
        port: u16,
        timeout: Duration,
    ) -> Result<FileExportResult, ClientError> {
        let (request, selected) = self.admit_v1_resume(job_id, device_id).await?;
        self.export_files_for(request, selected, port, timeout, false)
            .await
    }

    #[allow(clippy::too_many_lines)]
    #[cfg_attr(windows, allow(dead_code))]
    async fn process_file_export(
        &self,
        channel: &mut SecureChannel,
        extensions: NegotiatedExportExtensions,
        request: &ExportRequest,
        jobs: &JobStore,
        partition_target_bytes: i64,
        timeout: Duration,
    ) -> Result<FileExportReceipt, ClientError> {
        let deadline = Instant::now() + timeout;
        let mut receiver = FileReceiver::new(self.layout.clone(), jobs.clone());
        receiver.configure_scoped_daily_notes(extensions.scoped_daily_note_version)?;
        let history_observation_version = extensions.history_observation_version;
        let mut accepted = None;
        let mut finalized: Option<FileExportReceipt> = None;
        let mut cancellation_sent = false;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(ClientError::TimedOut);
            }
            if jobs.cancellation_requested(request.job_id.0) && !cancellation_sent {
                channel
                    .send(&DirectMessage::Cancel(JobIdPayload {
                        job_id: request.job_id,
                    }))
                    .await?;
                cancellation_sent = true;
            }
            let payload = tokio::time::timeout(remaining, channel.receive())
                .await
                .map_err(|_| ClientError::TimedOut)??;
            let action = self
                .select_v1_terminal_action(&payload, request.job_id, finalized.is_some(), deadline)
                .await;
            match action {
                TerminalAction::UnexpectedMessage => return Err(ClientError::UnexpectedMessage),
                TerminalAction::Ignore => continue,
                _ => {}
            }
            match payload {
                SecurePayload::BinaryTransferFrame(frame) => {
                    let chunk = decode_binary_chunk(&frame)
                        .map_err(|error| ClientError::InvalidTransfer(error.to_string()))?;
                    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                    let acknowledgement = self
                        .qualify_v1_receiver(
                            |preview| preview.reports.progress,
                            deadline,
                            || receiver.receive_chunk(chunk),
                            v1_partition_progress_shadow::chunk_comparison,
                        )
                        .await;
                    #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                    let acknowledgement = receiver.receive_chunk(chunk);
                    #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                    v1_partition_progress_shadow::compare_chunk(&acknowledgement).await;
                    let acknowledgement = acknowledgement?;
                    channel
                        .send(&DirectMessage::TransferChunkAcknowledgement(
                            Unlabeled::from(acknowledgement),
                        ))
                        .await?;
                }
                SecurePayload::Message(message) => match *message {
                    DirectMessage::ExportAccepted(Unlabeled { value }) => {
                        let expected = PeerBinding {
                            source_installation_id: SwiftUuid(channel.peer_installation_id),
                            destination_installation_id: self.identity.installation_id,
                        };
                        validate_v1_export_acceptance(
                            request,
                            &value,
                            &expected,
                            history_observation_version,
                        )?;
                        let mut record = jobs.load(request.job_id.0)?;
                        record.state = JobState::Accepted;
                        record.updated_at = Utc::now();
                        record.peer_binding = Some(value.peer_binding.clone());
                        record.total_days = Some(
                            i64::try_from(value.resolved_date_identifiers.len()).map_err(|_| {
                                ClientError::InvalidTransfer("too many dates".into())
                            })?,
                        );
                        record.message = Some("iPhone accepted the direct file export.".into());
                        jobs.save(&record)?;
                        accepted = Some(value);
                    }
                    DirectMessage::TransferSession(Unlabeled { value }) => {
                        #[cfg(any(
                            all(unix, any(test, feature = "private-android-typescript")),
                            all(test, windows, target_arch = "x86_64")
                        ))]
                        self.qualify_v1_session(
                            v1_session_shadow::SessionBinding {
                                mode: v1_session_shadow::ReceiverMode::File,
                                request,
                                accepted: accepted.as_ref(),
                                session: &value,
                                peer: PeerBinding {
                                    source_installation_id: SwiftUuid(channel.peer_installation_id),
                                    destination_installation_id: self.identity.installation_id,
                                },
                                history_version: history_observation_version,
                                target: partition_target_bytes,
                            },
                            deadline,
                        )
                        .await?;
                        let accepted = v1_transfer_acceptance(
                            accepted.as_ref(),
                            &value,
                            partition_target_bytes,
                        )?;
                        receiver.prepare(request.clone(), accepted.clone(), value)?;
                    }
                    DirectMessage::FileManifest(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let admission = self
                            .qualify_v1_receiver(
                                |preview| preview.reports.manifest,
                                deadline,
                                || receiver.store_manifest(value),
                                v1_file_admission_shadow::comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let admission = receiver.store_manifest(value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_file_admission_shadow::compare(&admission).await;
                        admission?;
                    }
                    DirectMessage::RawDayManifest(_) => {
                        return Err(ClientError::UnexpectedMessage);
                    }
                    DirectMessage::ExportProgress(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let progress = self
                            .qualify_v1_receiver(
                                |preview| preview.reports.export_control,
                                deadline,
                                || record_ios_progress(jobs, request.job_id, &value),
                                v1_export_control_shadow::comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let progress = record_ios_progress(jobs, request.job_id, &value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_export_control_shadow::compare(&progress).await;
                        progress?;
                    }
                    DirectMessage::TransferOpen(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let disposition = self
                            .qualify_v1_receiver(
                                |preview| preview.reports.partition,
                                deadline,
                                || receiver.disposition(value),
                                v1_partition_shadow::comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let disposition = receiver.disposition(value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_partition_shadow::compare_disposition(&disposition).await;
                        let disposition = disposition?;
                        channel
                            .send(&DirectMessage::TransferDisposition(Unlabeled::from(
                                disposition,
                            )))
                            .await?;
                    }
                    DirectMessage::TransferPartitionComplete(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let acknowledgement = self
                            .qualify_v1_receiver(
                                |preview| preview.reports.progress,
                                deadline,
                                || receiver.commit_partition(value),
                                v1_partition_progress_shadow::completion_comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let acknowledgement = receiver.commit_partition(value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_partition_progress_shadow::compare_completion(&acknowledgement).await;
                        let acknowledgement = acknowledgement?;
                        channel
                            .send(&DirectMessage::TransferPartitionAcknowledgement(
                                Unlabeled::from(acknowledgement),
                            ))
                            .await?;
                    }
                    DirectMessage::TransferFinalize(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let receipt = self
                            .qualify_v1_finalization(
                                deadline,
                                || receiver.finalize(&value),
                                |frame, native| match native {
                                    Ok(result) => Some(v1_finalization_shadow::file(
                                        frame,
                                        result,
                                        &FileReceiver::final_acknowledgement(&value, result),
                                    )),
                                    Err(error) => v1_finalization_shadow::rejection(frame, error),
                                },
                                |artifact, result| {
                                    v1_file_receipt_shadow::comparison(artifact, result, &value)
                                },
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let receipt = receiver.finalize(&value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_corpus_shadow::compare_pending().await;
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        if let Err(error) = &receipt {
                            v1_file_receipt_shadow::compare_rejection(error).await;
                            v1_finalization_shadow::compare_rejection(error).await;
                        }
                        let receipt = receipt?;
                        let acknowledgement = FileReceiver::final_acknowledgement(&value, &receipt);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_finalization_shadow::compare_file(&receipt, &acknowledgement).await;
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_file_receipt_shadow::compare_file(&receipt, &acknowledgement).await;
                        channel
                            .send(&DirectMessage::TransferFinalAcknowledgement(
                                Unlabeled::from(acknowledgement),
                            ))
                            .await?;
                        finalized = Some(receipt);
                    }
                    DirectMessage::CompletionConfirmed(_) if action == TerminalAction::Complete => {
                        receiver.acknowledge_peer_completion(request.job_id.0)?;
                        return finalized.ok_or(ClientError::UnexpectedMessage);
                    }
                    DirectMessage::ExportRejected(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let rejection = self
                            .qualify_v1_receiver(
                                |preview| preview.reports.export_control,
                                deadline,
                                || record_ios_rejection(jobs, request.job_id, value),
                                v1_export_control_shadow::comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let rejection = record_ios_rejection(jobs, request.job_id, value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_export_control_shadow::compare(&rejection).await;
                        rejection?;
                        return Err(ClientError::InvalidTransfer(
                            "the iPhone rejected the direct export".into(),
                        ));
                    }
                    DirectMessage::Ping(Empty {}) => {
                        channel.send(&DirectMessage::Pong(Empty {})).await?;
                    }
                    DirectMessage::CancelAcknowledged(_) if action == TerminalAction::Cancel => {
                        let mut record = jobs.load(request.job_id.0)?;
                        record.state = JobState::Cancelled;
                        record.updated_at = Utc::now();
                        jobs.save(&record)?;
                        jobs.clear_cancellation_request(request.job_id.0);
                        return Err(ClientError::Cancelled);
                    }
                    _ => {}
                },
            }
        }
    }

    #[allow(clippy::too_many_lines)]
    async fn process_raw_export(
        &self,
        channel: &mut SecureChannel,
        history_observation_version: Option<i32>,
        request: &ExportRequest,
        jobs: &JobStore,
        partition_target_bytes: i64,
        timeout: Duration,
    ) -> Result<RawReceiveArtifact, ClientError> {
        let deadline = Instant::now() + timeout;
        let mut receiver = RawReceiver::new(self.layout.clone(), jobs.clone());
        let mut accepted = None;
        let mut finalized: Option<RawReceiveArtifact> = None;
        let mut cancellation_sent = false;

        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(ClientError::TimedOut);
            }
            if jobs.cancellation_requested(request.job_id.0) && !cancellation_sent {
                channel
                    .send(&DirectMessage::Cancel(JobIdPayload {
                        job_id: request.job_id,
                    }))
                    .await?;
                cancellation_sent = true;
            }
            let payload = tokio::time::timeout(remaining, channel.receive())
                .await
                .map_err(|_| ClientError::TimedOut)??;
            let action = self
                .select_v1_terminal_action(&payload, request.job_id, finalized.is_some(), deadline)
                .await;
            match action {
                TerminalAction::UnexpectedMessage => return Err(ClientError::UnexpectedMessage),
                TerminalAction::Ignore => continue,
                _ => {}
            }
            match payload {
                SecurePayload::BinaryTransferFrame(frame) => {
                    let chunk = decode_binary_chunk(&frame)
                        .map_err(|error| ClientError::InvalidTransfer(error.to_string()))?;
                    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                    let acknowledgement = self
                        .qualify_v1_receiver(
                            |preview| preview.reports.progress,
                            deadline,
                            || receiver.receive_chunk(chunk),
                            v1_partition_progress_shadow::chunk_comparison,
                        )
                        .await;
                    #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                    let acknowledgement = receiver.receive_chunk(chunk);
                    #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                    v1_partition_progress_shadow::compare_chunk(&acknowledgement).await;
                    let acknowledgement = acknowledgement?;
                    channel
                        .send(&DirectMessage::TransferChunkAcknowledgement(
                            Unlabeled::from(acknowledgement),
                        ))
                        .await?;
                }
                SecurePayload::Message(message) => match *message {
                    DirectMessage::ExportAccepted(Unlabeled { value }) => {
                        let expected_binding = PeerBinding {
                            source_installation_id: SwiftUuid(channel.peer_installation_id),
                            destination_installation_id: self.identity.installation_id,
                        };
                        validate_v1_export_acceptance(
                            request,
                            &value,
                            &expected_binding,
                            history_observation_version,
                        )?;
                        let mut record = jobs.load(request.job_id.0)?;
                        record.state = JobState::Accepted;
                        record.updated_at = Utc::now();
                        record.peer_binding = Some(value.peer_binding.clone());
                        record.total_days = Some(
                            i64::try_from(value.resolved_date_identifiers.len()).map_err(|_| {
                                ClientError::InvalidTransfer("too many dates".into())
                            })?,
                        );
                        record.message = Some("iPhone accepted the direct export.".into());
                        jobs.save(&record)?;
                        accepted = Some(value);
                    }
                    DirectMessage::TransferSession(Unlabeled { value }) => {
                        #[cfg(any(
                            all(unix, any(test, feature = "private-android-typescript")),
                            all(test, windows, target_arch = "x86_64")
                        ))]
                        self.qualify_v1_session(
                            v1_session_shadow::SessionBinding {
                                mode: v1_session_shadow::ReceiverMode::Raw,
                                request,
                                accepted: accepted.as_ref(),
                                session: &value,
                                peer: PeerBinding {
                                    source_installation_id: SwiftUuid(channel.peer_installation_id),
                                    destination_installation_id: self.identity.installation_id,
                                },
                                history_version: history_observation_version,
                                target: partition_target_bytes,
                            },
                            deadline,
                        )
                        .await?;
                        let accepted = v1_transfer_acceptance(
                            accepted.as_ref(),
                            &value,
                            partition_target_bytes,
                        )?;
                        receiver.prepare(request.clone(), accepted.clone(), value)?;
                    }
                    DirectMessage::RawDayManifest(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let admission = self
                            .qualify_v1_receiver(
                                |preview| preview.reports.manifest,
                                deadline,
                                || receiver.store_manifest(value),
                                v1_raw_admission_shadow::comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let admission = receiver.store_manifest(value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_raw_admission_shadow::compare(&admission).await;
                        admission?;
                    }
                    DirectMessage::FileManifest(_) => {
                        return Err(ClientError::UnexpectedMessage);
                    }
                    DirectMessage::ExportProgress(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let progress = self
                            .qualify_v1_receiver(
                                |preview| preview.reports.export_control,
                                deadline,
                                || record_ios_progress(jobs, request.job_id, &value),
                                v1_export_control_shadow::comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let progress = record_ios_progress(jobs, request.job_id, &value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_export_control_shadow::compare(&progress).await;
                        progress?;
                    }
                    DirectMessage::TransferOpen(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let disposition = self
                            .qualify_v1_receiver(
                                |preview| preview.reports.partition,
                                deadline,
                                || receiver.disposition(value),
                                v1_partition_shadow::comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let disposition = receiver.disposition(value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_partition_shadow::compare_disposition(&disposition).await;
                        let disposition = disposition?;
                        channel
                            .send(&DirectMessage::TransferDisposition(Unlabeled::from(
                                disposition,
                            )))
                            .await?;
                    }
                    DirectMessage::TransferPartitionComplete(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let acknowledgement = self
                            .qualify_v1_receiver(
                                |preview| preview.reports.progress,
                                deadline,
                                || receiver.commit_partition(value),
                                v1_partition_progress_shadow::completion_comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let acknowledgement = receiver.commit_partition(value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_partition_progress_shadow::compare_completion(&acknowledgement).await;
                        let acknowledgement = acknowledgement?;
                        channel
                            .send(&DirectMessage::TransferPartitionAcknowledgement(
                                Unlabeled::from(acknowledgement),
                            ))
                            .await?;
                    }
                    DirectMessage::TransferFinalize(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let artifact = self
                            .qualify_v1_finalization(
                                deadline,
                                || receiver.finalize(&value),
                                |frame, native| match native {
                                    Ok(result) => Some(v1_finalization_shadow::raw(
                                        frame,
                                        result,
                                        &RawReceiver::final_acknowledgement(&value, result),
                                    )),
                                    Err(error) => v1_finalization_shadow::rejection(frame, error),
                                },
                                v1_raw_response_shadow::comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let artifact = receiver.finalize(&value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_raw_response_shadow::compare(&artifact).await;
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_corpus_shadow::compare_pending().await;
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        if let Err(error) = &artifact {
                            v1_finalization_shadow::compare_rejection(error).await;
                        }
                        let artifact = artifact?;
                        let acknowledgement = RawReceiver::final_acknowledgement(&value, &artifact);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_finalization_shadow::compare_raw(&artifact, &acknowledgement).await;
                        channel
                            .send(&DirectMessage::TransferFinalAcknowledgement(
                                Unlabeled::from(acknowledgement),
                            ))
                            .await?;
                        finalized = Some(artifact);
                    }
                    DirectMessage::CompletionConfirmed(_) if action == TerminalAction::Complete => {
                        receiver.acknowledge_peer_completion(request.job_id.0)?;
                        return finalized.ok_or(ClientError::UnexpectedMessage);
                    }
                    DirectMessage::ExportRejected(Unlabeled { value }) => {
                        #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
                        let rejection = self
                            .qualify_v1_receiver(
                                |preview| preview.reports.export_control,
                                deadline,
                                || record_ios_rejection(jobs, request.job_id, value),
                                v1_export_control_shadow::comparison,
                            )
                            .await;
                        #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
                        let rejection = record_ios_rejection(jobs, request.job_id, value);
                        #[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
                        v1_export_control_shadow::compare(&rejection).await;
                        rejection?;
                        return Err(ClientError::InvalidTransfer(
                            "the iPhone rejected the direct export".into(),
                        ));
                    }
                    DirectMessage::Ping(Empty {}) => {
                        channel.send(&DirectMessage::Pong(Empty {})).await?;
                    }
                    DirectMessage::CancelAcknowledged(_) if action == TerminalAction::Cancel => {
                        receiver.cancel(request.job_id.0)?;
                        jobs.clear_cancellation_request(request.job_id.0);
                        return Err(ClientError::Cancelled);
                    }
                    _ => {}
                },
            }
        }
    }

    async fn process_android_export(
        &self,
        channel: &mut SecureChannel,
        request: &v2::ExportRequest,
        jobs: &V2JobStore,
        timeout: Duration,
        scoped_daily_note_version: Option<i32>,
    ) -> Result<V2ArtifactReceipt, ClientError> {
        let deadline = Instant::now() + timeout;
        let mut receiver = AndroidTransferReceiver::new(
            self.layout.clone(),
            jobs,
            request,
            self.identity.installation_id.0,
            deadline,
            scoped_daily_note_version,
        )?;
        loop {
            if let Some(cancel) = receiver.pending_cancellation() {
                channel.send_v2(&v2::Envelope::new(cancel)).await?;
                receiver.record_cancellation_sent();
            }
            let Some(payload) = poll_android_transfer_payload(channel, deadline).await? else {
                continue;
            };
            #[cfg(all(
                windows,
                target_arch = "x86_64",
                any(test, feature = "private-android-typescript")
            ))]
            if let Some((runner, observer)) = &self.windows_kotlin_raw_before_publication
                && let crate::secure_channel::V2SecurePayload::Message(envelope) = &payload
                && let v2::Message::TransferFinalize(finalize) = &envelope.message
            {
                runner
                    .compare_kotlin_raw_before_publication(
                        request, finalize, &receiver, deadline, observer,
                    )
                    .await;
            }
            #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
            let now = Instant::now();
            #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
            let action = if let Some((runner, report_match)) = &self.native_scoped_note_runner
                && let crate::secure_channel::V2SecurePayload::Message(envelope) = &payload
                && let v2::Message::TransferFinalize(finalize) = &envelope.message
                && receiver.has_scoped_note_manifest()
                && let Some(native_margin) = deadline.checked_sub(Duration::from_secs(2))
                && now < native_margin
            {
                // Include sealed runtime verification in the comparison budget.
                let comparison_deadline = native_margin.min(now + Duration::from_secs(15));
                let mut comparison = android_runner::NativeScopedNoteComparison {
                    runner,
                    deadline: comparison_deadline,
                    report_match: *report_match,
                };
                let (acknowledgement, _) = receiver
                    .finalize_with_generated_comparison(
                        finalize,
                        crate::v2_receiver::GeneratedComparisonMode::ObserveScoped {
                            deadline: comparison_deadline,
                        },
                        &mut comparison,
                    )
                    .await?;
                AndroidTransferAction::Reply(v2::Message::TransferFinalAcknowledgement(
                    acknowledgement,
                ))
            } else {
                receiver.apply(payload)?
            };
            #[cfg(not(all(unix, any(test, feature = "private-android-typescript"))))]
            let action = receiver.apply(payload)?;
            match action {
                AndroidTransferAction::Continue => {}
                AndroidTransferAction::Reply(message) => {
                    channel.send_v2(&v2::Envelope::new(message)).await?;
                }
                AndroidTransferAction::Finished(result) => return result,
            }
        }
    }

    async fn load_trust(&self) -> Result<TrustState, ClientError> {
        self.trust_store.load(self.identity.installation_id).await
    }

    /// The persisted RFC-0005 P2 wake credential for a paired device, if any. `None` means
    /// wait-only P1 behavior.
    ///
    /// # Errors
    ///
    /// Returns an error when native trust state cannot be read.
    pub async fn wake_credential(
        &self,
        device_id: Uuid,
    ) -> Result<Option<crate::trust::TrustedWakeCredential>, ClientError> {
        Ok(self
            .load_trust()
            .await?
            .client(device_id)
            .and_then(|client| client.wake.clone()))
    }

    /// The shared wake-window status object with enrollment reported truthfully per device.
    ///
    /// The selected device is resolved exactly as the wake wait resolves it, and a stored wake
    /// credential for that device reports [`WakeEnrollment::Enrolled`]. Without a resolvable
    /// selection or a stored credential — including nothing paired at all — the honest report is
    /// [`WakeEnrollment::WaitOnly`], matching what the wake wait would actually do.
    pub async fn wake_status_value(
        &self,
        requested: Option<Uuid>,
        window: WakeWindow,
    ) -> serde_json::Value {
        let enrolled = match self.selected_device_id(requested).await {
            Ok(device) => matches!(self.wake_credential(device).await, Ok(Some(_))),
            Err(_) => false,
        };
        window.status_value(if enrolled {
            WakeEnrollment::Enrolled
        } else {
            WakeEnrollment::WaitOnly
        })
    }

    /// Persist a wake enrollment from a paired phone under its existing trust binding. A later
    /// enrollment replaces the stored material (rotation); unpairing removes it with the trust
    /// entry.
    async fn store_wake_enrollment(
        &self,
        device_id: Uuid,
        enrollment: healthmd_protocol::wire::WakeEnrollment,
    ) -> Result<(), ClientError> {
        if !enrollment.is_valid() {
            return Err(ClientError::UnexpectedMessage);
        }
        let wake_key = crate::wake::decode_wake_key(&enrollment.wake_key)
            .ok_or(ClientError::UnexpectedMessage)?;
        let _lease = acquire_trust_lease(self.layout.clone()).await?;
        let mut state = self.load_trust().await?;
        let now = Utc::now();
        let client = state
            .trusted_clients
            .iter_mut()
            .find(|client| client.installation_id.0 == device_id)
            .ok_or(ClientError::DeviceNotPaired(device_id))?;
        client.wake = Some(crate::trust::TrustedWakeCredential {
            wake_id: enrollment.wake_id,
            wake_key,
            enrolled_at: now,
        });
        self.trust_store.save(&state).await
    }

    async fn remember_platform(
        &self,
        device_id: Uuid,
        platform: PeerPlatform,
    ) -> Result<(), ClientError> {
        let _lease = acquire_trust_lease(self.layout.clone()).await?;
        let mut state = self.load_trust().await?;
        if state.client(device_id).and_then(|client| client.platform) == Some(platform) {
            return Ok(());
        }
        if !state.set_client_platform(device_id, platform) {
            return Err(ClientError::DeviceNotPaired(device_id));
        }
        self.trust_store.save(&state).await
    }

    async fn selected_device_id(&self, requested: Option<Uuid>) -> Result<Uuid, ClientError> {
        let devices = self.paired_devices().await?;
        if let Some(id) = requested {
            return devices
                .iter()
                .any(|device| device.installation_id.0 == id)
                .then_some(id)
                .ok_or(ClientError::DeviceNotPaired(id));
        }
        match devices.as_slice() {
            [device] => Ok(device.installation_id.0),
            _ => Err(ClientError::DeviceSelectionRequired(
                devices
                    .iter()
                    .map(|device| device.installation_id.0)
                    .collect(),
            )),
        }
    }

    async fn accept_compatible(
        &self,
        listener: &TcpListener,
        pairing_codes: Option<(&str, &str)>,
        selected_device: Option<Uuid>,
        timeout: Duration,
    ) -> Result<AuthenticatedConnection, ClientError> {
        self.accept_compatible_with_policy(
            listener,
            pairing_codes,
            selected_device,
            timeout,
            NewPairingPolicy::AllowAny,
        )
        .await
    }

    async fn accept_compatible_with_policy(
        &self,
        listener: &TcpListener,
        pairing_codes: Option<(&str, &str)>,
        selected_device: Option<Uuid>,
        timeout: Duration,
        new_pairing_policy: NewPairingPolicy,
    ) -> Result<AuthenticatedConnection, ClientError> {
        let deadline = Instant::now() + timeout;
        let mut last_error = ClientError::TimedOut;
        for _ in 0..MAXIMUM_AUTHENTICATION_ATTEMPTS {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(ClientError::TimedOut);
            }
            let (stream, _) = tokio::time::timeout(remaining, listener.accept())
                .await
                .map_err(|_| ClientError::TimedOut)?
                .map_err(connection_error)?;
            let lease = acquire_trust_lease_until(self.layout.clone(), deadline).await?;
            let authentication_remaining = deadline.saturating_duration_since(Instant::now());
            if authentication_remaining.is_zero() {
                return Err(ClientError::TimedOut);
            }
            let attempt = authenticate_with_policy(
                PacketConnection::new(stream),
                self.identity.installation_id,
                &self.display_name,
                pairing_codes,
                &self.trust_store,
                authentication_remaining.min(Duration::from_secs(10)),
                new_pairing_policy,
            )
            .await;
            drop(lease);
            match attempt {
                Ok(connection)
                    if (selected_device.is_none()
                        || selected_device == Some(connection.channel.peer_installation_id))
                        && connection.device.platform.is_none_or(|platform| {
                            pairing_protocol_matches_platform(
                                connection.pairing_protocol_version,
                                platform,
                            )
                        }) =>
                {
                    return Ok(connection);
                }
                Ok(connection)
                    if connection.device.platform.is_some_and(|platform| {
                        !pairing_protocol_matches_platform(
                            connection.pairing_protocol_version,
                            platform,
                        )
                    }) =>
                {
                    last_error = ClientError::Authentication(
                        "the source platform does not match its pairing protocol".into(),
                    );
                }
                Ok(connection) => {
                    last_error = ClientError::Authentication(format!(
                        "a different paired source connected: {}",
                        connection.channel.peer_installation_id
                    ));
                }
                Err(ClientError::CredentialMutationOutcomeUnknown) => {
                    return Err(ClientError::CredentialMutationOutcomeUnknown);
                }
                Err(ClientError::PairingConflict) => return Err(ClientError::PairingConflict),
                Err(error) => last_error = error,
            }
        }
        Err(last_error)
    }
}

const fn source_status_is_active(status: &SourceStatus) -> bool {
    match status {
        SourceStatus::Ios(status) => status.app_active,
        SourceStatus::Android(status) => status.app_active,
    }
}

const fn wake_progress_message(platform: Option<PeerPlatform>, attempted: bool) -> &'static str {
    match platform {
        Some(PeerPlatform::Android) => "Waiting for Android; open Health.md.",
        _ if attempted => {
            "Waiting for iPhone; open Health.md or tap its wake notification if it arrives."
        }
        _ => "Waiting for iPhone; open Health.md.",
    }
}

async fn acquire_trust_lease(layout: StorageLayout) -> Result<TrustLease, ClientError> {
    acquire_trust_lease_until(layout, Instant::now() + Duration::from_secs(10)).await
}

async fn acquire_trust_lease_until(
    layout: StorageLayout,
    deadline: Instant,
) -> Result<TrustLease, ClientError> {
    let deadline = deadline.into_std();
    tokio::task::spawn_blocking(move || {
        use fs2::FileExt as _;

        const TRUST_LEASE_RETRY_DELAY: Duration = Duration::from_millis(25);

        layout.prepare()?;
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(layout.root.join("trust.lock"))
            .map_err(connection_error)?;
        loop {
            match file.try_lock_exclusive() {
                Ok(()) => return Ok(TrustLease { _file: file }),
                Err(error)
                    if error.kind() == io::ErrorKind::WouldBlock
                        && std::time::Instant::now() < deadline =>
                {
                    let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                    std::thread::sleep(TRUST_LEASE_RETRY_DELAY.min(remaining));
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    return Err(ClientError::TimedOut);
                }
                Err(error) => return Err(connection_error(error)),
            }
        }
    })
    .await
    .map_err(|_| ClientError::CredentialStore("the direct trust lease failed".into()))?
}

#[cfg(test)]
tokio::task_local! {
    static SYNTHETIC_RESUME_LISTENER: std::cell::RefCell<Option<TcpListener>>;
}

async fn bind_listener(port: u16) -> Result<TcpListener, ClientError> {
    #[cfg(test)]
    if let Ok(listener) = SYNTHETIC_RESUME_LISTENER.try_with(|slot| {
        let listener = slot.borrow_mut().take().ok_or_else(|| {
            ClientError::Connection("synthetic resume listener already consumed".into())
        })?;
        let address = listener.local_addr().map_err(connection_error)?;
        if address != std::net::SocketAddr::from(([127, 0, 0, 1], port)) || port == 0 {
            return Err(ClientError::Connection(
                "synthetic resume listener address mismatch".into(),
            ));
        }
        Ok(listener)
    }) {
        return listener;
    }

    TcpListener::bind(("0.0.0.0", port))
        .await
        .map_err(connection_error)
}

#[derive(Clone, Copy, Default)]
pub(crate) struct NegotiatedExportExtensions {
    history_observation_version: Option<i32>,
    scoped_daily_note_version: Option<i32>,
}

async fn exchange_hello(
    channel: &mut SecureChannel,
    installation_id: SwiftUuid,
    source_platform: Option<PeerPlatform>,
) -> Result<
    (
        PeerCapabilities,
        Option<healthmd_protocol::wire::WakeEnrollment>,
        NegotiatedExportExtensions,
    ),
    ClientError,
> {
    let DirectMessage::Hello(Unlabeled { value: peer }) =
        receive_message(channel, Duration::from_secs(10)).await?
    else {
        return Err(ClientError::UnexpectedMessage);
    };
    // Both mobile implementations send their hello immediately. Read it first so a legacy
    // strict Android decoder never receives an extension field it cannot understand.
    let mut local = PeerCapabilities::portable_cli_for_source(installation_id, source_platform);
    if peer
        .scoped_daily_note_versions
        .as_ref()
        .is_some_and(|versions| versions.contains(&1))
    {
        local.scoped_daily_note_versions = Some(vec![1]);
    }
    channel
        .send(&DirectMessage::Hello(Unlabeled::from(local.clone())))
        .await?;
    // RFC-0005 P2: a phone that advertised wake support sends exactly one enrollment as the very
    // next message; a phone that did not advertise must never send one, so any stray enrollment
    // later in a stream fails closed as an unexpected message.
    let enrollment =
        if peer.wake == Some(healthmd_protocol::wire::WakeCapabilities { supported: true }) {
            match receive_message(channel, Duration::from_secs(10)).await? {
                DirectMessage::WakeEnrollment(Unlabeled { value }) => Some(value),
                _ => return Err(ClientError::UnexpectedMessage),
            }
        } else {
            None
        };
    let extensions = NegotiatedExportExtensions {
        history_observation_version: local.negotiated_export_history_observation_version(&peer),
        scoped_daily_note_version: local.negotiated_scoped_daily_note_version(&peer),
    };
    #[cfg(all(
        any(unix, all(windows, target_arch = "x86_64")),
        any(test, feature = "private-android-typescript")
    ))]
    v3_query_shadow::compare_hello(
        &local,
        &peer,
        source_platform,
        extensions,
        enrollment.is_some(),
    )
    .await;
    Ok((peer, enrollment, extensions))
}

pub(crate) async fn negotiate_android_export_peer(
    channel: &mut SecureChannel,
    local_installation_id: SwiftUuid,
    trusted_platform: Option<PeerPlatform>,
) -> Result<NegotiatedExportExtensions, ClientError> {
    let (peer, _, extensions) =
        exchange_hello(channel, local_installation_id, trusted_platform).await?;
    if validate_source_peer(channel, &peer)?
        != (SourceKind::Android, ANDROID_APPLICATION_PROTOCOL_VERSION)
    {
        return Err(ClientError::Authentication(
            "the selected source is not a compatible Health.md Android app".into(),
        ));
    }
    Ok(extensions)
}

pub(crate) async fn admit_android_export_request(
    channel: &mut SecureChannel,
    selected: Uuid,
    request: &v2::ExportRequest,
) -> Result<(), ClientError> {
    let capabilities = receive_android_source_hello(channel, selected).await?;
    let requested_product = request.product.product_id();
    let capability = capabilities
        .products
        .iter()
        .find(|product| product.product_id == requested_product)
        .ok_or_else(|| {
            ClientError::InvalidTransfer(
                "the Android app does not advertise the requested export product".into(),
            )
        })?;
    if let v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
        provider_id,
        format,
        ..
    } = &request.product
    {
        let artifact_format = match format {
            v2::RawSnapshotFormat::Json => v2::ArtifactFormat::Json,
            v2::RawSnapshotFormat::Ndjson => v2::ArtifactFormat::Ndjson,
        };
        if !capability.providers.contains(provider_id)
            || !capability.formats.contains(&artifact_format)
        {
            return Err(ClientError::InvalidTransfer(
                "the Android app does not advertise the requested provider or raw format".into(),
            ));
        }
    }
    Ok(())
}

async fn receive_message(
    channel: &mut SecureChannel,
    timeout: Duration,
) -> Result<DirectMessage, ClientError> {
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(ClientError::TimedOut);
        }
        match tokio::time::timeout(remaining, channel.receive())
            .await
            .map_err(|_| ClientError::TimedOut)??
        {
            SecurePayload::Message(message) => match *message {
                DirectMessage::Ping(Empty {}) => {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        return Err(ClientError::TimedOut);
                    }
                    tokio::time::timeout(remaining, channel.send(&DirectMessage::Pong(Empty {})))
                        .await
                        .map_err(|_| ClientError::TimedOut)??;
                }
                message => return Ok(message),
            },
            SecurePayload::BinaryTransferFrame(_) => {
                return Err(ClientError::UnexpectedMessage);
            }
        }
    }
}

async fn receive_v2_message(
    channel: &mut SecureChannel,
    timeout: Duration,
) -> Result<v2::Envelope, ClientError> {
    tokio::time::timeout(timeout, channel.receive_v2())
        .await
        .map_err(|_| ClientError::TimedOut)?
}

async fn receive_android_source_hello(
    channel: &mut SecureChannel,
    expected_installation_id: Uuid,
) -> Result<v2::SourceHello, ClientError> {
    let envelope = receive_v2_message(channel, Duration::from_secs(10)).await?;
    let v2::Message::SourceHello(hello) = envelope.message else {
        return Err(ClientError::UnexpectedMessage);
    };
    if hello.source.platform != v2::SourcePlatform::Android
        || hello.source.installation_id != expected_installation_id
        || !is_safe_peer_metadata(&hello.source.display_name, 128)
        || !is_safe_peer_metadata(&hello.source.app_version, 64)
        || hello.products.is_empty()
        || hello.products.len() > 32
        || !hello.products.iter().all(|product| {
            product.supports_resume
                && is_safe_peer_metadata(&product.artifact_schema.id, 128)
                && product.formats.len() <= 16
                && product.providers.len() <= 64
                && product
                    .providers
                    .iter()
                    .all(|provider| is_safe_peer_code(provider))
                && product.settings_policies.len() <= 16
        })
        || hello.limits.maximum_control_bytes == 0
        || hello.limits.maximum_control_bytes as usize > healthmd_protocol::MAXIMUM_PACKET_BYTES
        || hello.limits.maximum_chunk_bytes == 0
        || hello.limits.maximum_chunk_bytes as usize > healthmd_protocol::TRANSFER_FRAME_BYTES
    {
        return Err(ClientError::Authentication(
            "the connected Android source advertised invalid capabilities".into(),
        ));
    }
    Ok(hello)
}

const fn pairing_protocol_matches_platform(version: i32, platform: PeerPlatform) -> bool {
    matches!(
        (version, platform),
        (1, PeerPlatform::Ios)
            | (2, PeerPlatform::Android)
            | (3, PeerPlatform::Ios | PeerPlatform::Android)
    )
}

const fn pairing_protocol_matches_source(version: i32, source: SourceKind) -> bool {
    matches!(
        (version, source),
        (1, SourceKind::Ios)
            | (2, SourceKind::Android)
            | (3, SourceKind::Ios | SourceKind::Android)
    )
}

fn admit_query_page(
    request: &mut DirectQueryRequest,
    peer: &PeerCapabilities,
) -> Result<(usize, usize), ClientError> {
    if !peer
        .protocol_versions
        .contains(&IOS_QUERY_APPLICATION_PROTOCOL_VERSION)
    {
        return Err(ClientError::QueryUnsupported);
    }
    let capabilities = peer.query.as_ref().ok_or(ClientError::QueryUnsupported)?;
    if !capabilities.schema_versions.contains(&1)
        || !capabilities.detail_levels.contains(&request.detail_level)
        || capabilities.maximum_page_items <= 0
        || capabilities.maximum_page_bytes <= 0
    {
        return Err(ClientError::QueryUnsupported);
    }
    let operation = request
        .query
        .pointer("/operation/type")
        .and_then(serde_json::Value::as_str)
        .ok_or(ClientError::QueryUnsupported)?;
    if !capabilities
        .operations
        .iter()
        .any(|value| value == operation)
        || (operation == "source_record_listing"
            && (request.detail_level != DirectQueryDetailLevel::Lossless
                || !capabilities.supports_evidence_values))
    {
        return Err(ClientError::QueryUnsupported);
    }
    clamp_query_page(&mut request.query, capabilities)
}

fn clamp_query_page(
    query: &mut serde_json::Value,
    peer: &DirectQueryCapabilities,
) -> Result<(usize, usize), ClientError> {
    let requested_items = query
        .pointer("/page/max_items")
        .and_then(serde_json::Value::as_u64)
        .ok_or(ClientError::QueryUnsupported)?;
    let requested_bytes = query
        .pointer("/page/max_bytes")
        .and_then(serde_json::Value::as_u64)
        .ok_or(ClientError::QueryUnsupported)?;
    if requested_items == 0 || requested_bytes == 0 {
        return Err(ClientError::QueryUnsupported);
    }
    let local = DirectQueryCapabilities::current();
    let peer_items =
        u64::try_from(peer.maximum_page_items).map_err(|_| ClientError::QueryUnsupported)?;
    let peer_bytes =
        u64::try_from(peer.maximum_page_bytes).map_err(|_| ClientError::QueryUnsupported)?;
    let local_items =
        u64::try_from(local.maximum_page_items).map_err(|_| ClientError::QueryUnsupported)?;
    let local_bytes =
        u64::try_from(local.maximum_page_bytes).map_err(|_| ClientError::QueryUnsupported)?;
    let effective_items = requested_items.min(peer_items).min(local_items);
    let effective_bytes = requested_bytes.min(peer_bytes).min(local_bytes);
    if effective_items == 0 || effective_bytes == 0 {
        return Err(ClientError::QueryUnsupported);
    }
    let page = query
        .pointer_mut("/page")
        .and_then(serde_json::Value::as_object_mut)
        .ok_or(ClientError::QueryUnsupported)?;
    page.insert("max_items".into(), serde_json::json!(effective_items));
    page.insert("max_bytes".into(), serde_json::json!(effective_bytes));
    Ok((
        usize::try_from(effective_items).map_err(|_| ClientError::QueryUnsupported)?,
        usize::try_from(effective_bytes).map_err(|_| ClientError::QueryUnsupported)?,
    ))
}

fn validate_query_page(
    value: &healthmd_protocol::wire::DirectQueryResponse,
    request_id: SwiftUuid,
    maximum_items: usize,
    maximum_bytes: usize,
) -> Result<usize, ClientError> {
    if value.request_id != request_id {
        return Err(ClientError::MalformedPacket);
    }
    let bytes = serde_json::to_vec(&value.response)
        .map_err(|_| ClientError::MalformedPacket)?
        .len();
    if bytes > maximum_bytes
        || !query_response_is_well_formed_and_bounded(&value.response, maximum_items)
    {
        return Err(ClientError::MalformedPacket);
    }
    Ok(bytes)
}

fn validate_query_rejection(
    value: &healthmd_protocol::wire::DirectQueryFailure,
    request_id: SwiftUuid,
) -> Result<(), ClientError> {
    if value.request_id != request_id
        || !is_safe_peer_code(&value.code)
        || value.message.is_empty()
        || value.message.len() > 512
    {
        return Err(ClientError::MalformedPacket);
    }
    Ok(())
}

fn query_response_is_well_formed_and_bounded(response: &serde_json::Value, maximum: usize) -> bool {
    let Some(object) = response.as_object() else {
        return false;
    };
    let allowed = [
        "schema",
        "schema_version",
        "items",
        "packet",
        "coverage",
        "sources",
        "evidence",
        "next_cursor",
        "limitations",
        "metadata",
    ];
    if object.keys().any(|key| !allowed.contains(&key.as_str()))
        || object.get("schema").and_then(serde_json::Value::as_str)
            != Some("healthmd.query_response")
        || object
            .get("schema_version")
            .and_then(serde_json::Value::as_i64)
            != Some(1)
    {
        return false;
    }
    let Some(items) = object.get("items").and_then(serde_json::Value::as_array) else {
        return false;
    };
    if !items.iter().all(query_item_is_well_formed)
        || !query_coverage_is_well_formed(object.get("coverage"))
        || !query_array_is_well_formed(object.get("sources"), Some(64), query_source_is_well_formed)
        || !query_array_is_well_formed(
            object.get("evidence"),
            None,
            query_evidence_reference_is_well_formed,
        )
        || !query_array_is_well_formed(
            object.get("limitations"),
            Some(64),
            query_limitation_is_well_formed,
        )
        || object
            .get("next_cursor")
            .is_some_and(|value| !value.is_null() && !value.is_string())
        || object
            .get("metadata")
            .is_some_and(|value| !value.is_null() && !value.is_object())
    {
        return false;
    }
    let packet_facts = match object.get("packet") {
        None | Some(serde_json::Value::Null) => 0,
        Some(packet) => {
            let Some(count) = query_packet_fact_count(packet, items.is_empty()) else {
                return false;
            };
            count
        }
    };
    items
        .len()
        .checked_add(packet_facts)
        .is_some_and(|count| count <= maximum)
}

fn query_packet_fact_count(packet: &serde_json::Value, items_are_empty: bool) -> Option<usize> {
    let packet = packet.as_object()?;
    let allowed = [
        "schema",
        "schema_version",
        "packet_id",
        "kind",
        "range",
        "facts",
        "coverage",
        "sources",
        "limitations",
        "metadata",
    ];
    if !items_are_empty
        || packet.keys().any(|key| !allowed.contains(&key.as_str()))
        || packet.get("schema").and_then(serde_json::Value::as_str)
            != Some("healthmd.evidence_packet")
        || packet
            .get("schema_version")
            .and_then(serde_json::Value::as_i64)
            != Some(1)
        || packet
            .get("packet_id")
            .and_then(serde_json::Value::as_str)
            .is_none_or(str::is_empty)
        || packet
            .get("kind")
            .and_then(serde_json::Value::as_str)
            .is_none_or(|value| !matches!(value, "daily_wellness" | "training" | "doctor_visit"))
        || packet
            .get("range")
            .is_some_and(|value| !value.is_null() && !query_date_range_is_well_formed(value))
        || !query_coverage_is_well_formed(packet.get("coverage"))
        || !query_array_is_well_formed(packet.get("sources"), Some(64), query_source_is_well_formed)
        || !query_array_is_well_formed(
            packet.get("limitations"),
            Some(64),
            query_limitation_is_well_formed,
        )
        || !packet
            .get("metadata")
            .is_some_and(query_packet_metadata_is_well_formed)
    {
        return None;
    }
    let facts = packet.get("facts").and_then(serde_json::Value::as_array)?;
    facts
        .iter()
        .all(query_packet_fact_is_well_formed)
        .then_some(facts.len())
}

fn query_array_is_well_formed(
    value: Option<&serde_json::Value>,
    maximum: Option<usize>,
    validator: fn(&serde_json::Value) -> bool,
) -> bool {
    let Some(values) = value.and_then(serde_json::Value::as_array) else {
        return false;
    };
    maximum.is_none_or(|maximum| values.len() <= maximum) && values.iter().all(validator)
}

fn query_object_with_keys<'a>(
    value: &'a serde_json::Value,
    allowed: &[&str],
    required: &[&str],
) -> Option<&'a serde_json::Map<String, serde_json::Value>> {
    let object = value.as_object()?;
    (object.keys().all(|key| allowed.contains(&key.as_str()))
        && required.iter().all(|key| object.contains_key(*key)))
    .then_some(object)
}

fn query_nonempty_string(object: &serde_json::Map<String, serde_json::Value>, key: &str) -> bool {
    object
        .get(key)
        .and_then(serde_json::Value::as_str)
        .is_some_and(|value| !value.is_empty())
}

fn query_string_array(value: Option<&serde_json::Value>) -> bool {
    value
        .and_then(serde_json::Value::as_array)
        .is_some_and(|values| {
            values
                .iter()
                .all(|value| value.as_str().is_some_and(|value| !value.is_empty()))
        })
}

fn query_status_is_well_formed(value: Option<&serde_json::Value>) -> bool {
    value
        .and_then(serde_json::Value::as_str)
        .is_some_and(|value| {
            matches!(
                value,
                "available"
                    | "complete_empty"
                    | "partial"
                    | "failed"
                    | "unsupported"
                    | "skipped"
                    | "cancelled"
                    | "not_requested"
                    | "legacy_unavailable"
                    | "redacted"
                    | "not_synchronized"
            )
        })
}

fn query_date_range_is_well_formed(value: &serde_json::Value) -> bool {
    query_object_with_keys(
        value,
        &["start_date", "end_date"],
        &["start_date", "end_date"],
    )
    .is_some_and(|object| {
        query_nonempty_string(object, "start_date") && query_nonempty_string(object, "end_date")
    })
}

fn query_source_is_well_formed(value: &serde_json::Value) -> bool {
    query_object_with_keys(
        value,
        &["schema", "schema_version", "digest"],
        &["schema", "schema_version", "digest"],
    )
    .is_some_and(|object| {
        query_nonempty_string(object, "schema")
            && object
                .get("schema_version")
                .and_then(serde_json::Value::as_u64)
                .is_some()
            && object
                .get("digest")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|digest| {
                    digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit())
                })
    })
}

fn query_limitation_is_well_formed(value: &serde_json::Value) -> bool {
    query_object_with_keys(value, &["code", "message"], &["code", "message"]).is_some_and(
        |object| {
            query_nonempty_string(object, "code")
                && query_nonempty_string(object, "message")
                && object["code"]
                    .as_str()
                    .is_some_and(|value| value.len() <= 128)
                && object["message"]
                    .as_str()
                    .is_some_and(|value| value.len() <= 512)
        },
    )
}

fn query_evidence_locator_is_well_formed(value: &serde_json::Value) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    let Some(kind) = object.get("type").and_then(serde_json::Value::as_str) else {
        return false;
    };
    let detail = match kind {
        "summary_key" => "key",
        "canonical_uuid" => "uuid",
        "external_identity" | "query_manifest" | "partial_failure" => "identifier",
        "warning" => "code",
        _ => return false,
    };
    let allowed = ["type", "owner_date", detail];
    object.keys().all(|key| allowed.contains(&key.as_str()))
        && query_nonempty_string(object, "owner_date")
        && query_nonempty_string(object, detail)
}

fn query_evidence_reference_is_well_formed(value: &serde_json::Value) -> bool {
    let Some(object) = query_object_with_keys(
        value,
        &[
            "evidence_id",
            "locator",
            "source",
            "source_id",
            "provider_id",
        ],
        &["evidence_id", "locator", "source", "source_id"],
    ) else {
        return false;
    };
    query_nonempty_string(object, "evidence_id")
        && query_nonempty_string(object, "source_id")
        && object
            .get("provider_id")
            .is_none_or(|value| value.as_str().is_some_and(|value| !value.is_empty()))
        && object
            .get("locator")
            .is_some_and(query_evidence_locator_is_well_formed)
        && object
            .get("source")
            .is_some_and(query_source_is_well_formed)
}

fn query_missing_interval_is_well_formed(value: &serde_json::Value) -> bool {
    let Some(object) =
        query_object_with_keys(value, &["range", "status", "reason"], &["range", "status"])
    else {
        return false;
    };
    object
        .get("range")
        .is_some_and(query_date_range_is_well_formed)
        && query_status_is_well_formed(object.get("status"))
        && object
            .get("reason")
            .is_none_or(|value| value.as_str().is_some())
}

fn query_coverage_is_well_formed(value: Option<&serde_json::Value>) -> bool {
    let Some(value) = value else { return false };
    let allowed = [
        "requested_range",
        "available_range",
        "status",
        "days_considered",
        "days_with_values",
        "missing",
        "missing_interval_count",
        "missing_truncated",
    ];
    let Some(coverage) = query_object_with_keys(
        value,
        &allowed,
        &["status", "days_considered", "days_with_values", "missing"],
    ) else {
        return false;
    };
    let Some(days_considered) = coverage
        .get("days_considered")
        .and_then(serde_json::Value::as_u64)
    else {
        return false;
    };
    let Some(days_with_values) = coverage
        .get("days_with_values")
        .and_then(serde_json::Value::as_u64)
    else {
        return false;
    };
    query_status_is_well_formed(coverage.get("status"))
        && days_with_values <= days_considered
        && query_array_is_well_formed(
            coverage.get("missing"),
            Some(64),
            query_missing_interval_is_well_formed,
        )
        && coverage
            .get("requested_range")
            .is_none_or(|value| value.is_null() || query_date_range_is_well_formed(value))
        && coverage
            .get("available_range")
            .is_none_or(|value| value.is_null() || query_date_range_is_well_formed(value))
        && coverage
            .get("missing_interval_count")
            .is_none_or(|value| value.as_u64().is_some())
        && coverage
            .get("missing_truncated")
            .is_none_or(serde_json::Value::is_boolean)
}

fn query_value_is_well_formed(value: &serde_json::Value) -> bool {
    query_value_is_well_formed_at_depth(value, 0)
}

fn query_value_is_well_formed_at_depth(value: &serde_json::Value, depth: usize) -> bool {
    if depth > 64 {
        return false;
    }
    let Some(object) = value.as_object() else {
        return false;
    };
    let Some(kind) = object.get("type").and_then(serde_json::Value::as_str) else {
        return false;
    };
    let valid = match kind {
        "quantity" => {
            object
                .get("value")
                .and_then(serde_json::Value::as_f64)
                .is_some()
                && query_nonempty_string(object, "unit")
        }
        "duration" => object
            .get("seconds")
            .and_then(serde_json::Value::as_f64)
            .is_some(),
        "count" => object
            .get("value")
            .and_then(serde_json::Value::as_i64)
            .is_some(),
        "string" | "timestamp" | "date" => object
            .get("value")
            .and_then(serde_json::Value::as_str)
            .is_some(),
        "boolean" => object
            .get("value")
            .and_then(serde_json::Value::as_bool)
            .is_some(),
        "category" => {
            query_nonempty_string(object, "identifier")
                && object
                    .get("display")
                    .is_none_or(|value| value.as_str().is_some())
                && object
                    .get("raw_value")
                    .is_none_or(|value| value.as_i64().is_some())
        }
        "array" => object
            .get("value")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|values| {
                values
                    .iter()
                    .all(|value| query_value_is_well_formed_at_depth(value, depth + 1))
            }),
        _ => !kind.is_empty(),
    };
    if !valid {
        return false;
    }
    let allowed: &[&str] = match kind {
        "quantity" => &["type", "value", "unit"],
        "duration" => &["type", "seconds"],
        "category" => &["type", "identifier", "display", "raw_value"],
        _ => &["type", "value"],
    };
    object.keys().all(|key| allowed.contains(&key.as_str()))
}

fn query_metric_item_is_well_formed(value: &serde_json::Value) -> bool {
    let allowed = [
        "metric_id",
        "display_name",
        "owner_date",
        "value",
        "status",
        "evidence",
        "limitations",
    ];
    let required = [
        "metric_id",
        "display_name",
        "owner_date",
        "status",
        "evidence",
        "limitations",
    ];
    let Some(object) = query_object_with_keys(value, &allowed, &required) else {
        return false;
    };
    query_nonempty_string(object, "metric_id")
        && query_nonempty_string(object, "display_name")
        && query_nonempty_string(object, "owner_date")
        && query_status_is_well_formed(object.get("status"))
        && object
            .get("value")
            .is_none_or(|value| value.is_null() || query_value_is_well_formed(value))
        && query_array_is_well_formed(
            object.get("evidence"),
            None,
            query_evidence_reference_is_well_formed,
        )
        && query_array_is_well_formed(
            object.get("limitations"),
            Some(64),
            query_limitation_is_well_formed,
        )
}

fn query_aggregation_is_well_formed(value: &serde_json::Value) -> bool {
    query_object_with_keys(
        value,
        &["metric_id", "kind", "expected_unit"],
        &["metric_id", "kind"],
    )
    .is_some_and(|object| {
        query_nonempty_string(object, "metric_id")
            && object
                .get("kind")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|kind| {
                    matches!(
                        kind,
                        "sum"
                            | "average"
                            | "minimum"
                            | "maximum"
                            | "latest"
                            | "count"
                            | "duration_sum"
                    )
                })
            && object
                .get("expected_unit")
                .is_none_or(|value| value.as_str().is_some())
    })
}

fn query_comparison_item_is_well_formed(value: &serde_json::Value) -> bool {
    let allowed = [
        "metric_id",
        "aggregation",
        "first_range",
        "second_range",
        "first_value",
        "second_value",
        "absolute_change",
        "percent_change",
        "direction",
        "coverage",
        "evidence",
        "limitations",
    ];
    let required = [
        "metric_id",
        "aggregation",
        "first_range",
        "second_range",
        "direction",
        "coverage",
        "evidence",
        "limitations",
    ];
    let Some(object) = query_object_with_keys(value, &allowed, &required) else {
        return false;
    };
    query_nonempty_string(object, "metric_id")
        && object
            .get("aggregation")
            .is_some_and(query_aggregation_is_well_formed)
        && object
            .get("first_range")
            .is_some_and(query_date_range_is_well_formed)
        && object
            .get("second_range")
            .is_some_and(query_date_range_is_well_formed)
        && object
            .get("direction")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|value| {
                matches!(
                    value,
                    "increased" | "decreased" | "unchanged" | "not_comparable"
                )
            })
        && query_coverage_is_well_formed(object.get("coverage"))
        && ["first_value", "second_value", "absolute_change"]
            .iter()
            .all(|key| {
                object
                    .get(*key)
                    .is_none_or(|value| value.is_null() || query_value_is_well_formed(value))
            })
        && object
            .get("percent_change")
            .is_none_or(|value| value.is_null() || value.as_f64().is_some())
        && query_array_is_well_formed(
            object.get("evidence"),
            None,
            query_evidence_reference_is_well_formed,
        )
        && query_array_is_well_formed(
            object.get("limitations"),
            Some(64),
            query_limitation_is_well_formed,
        )
}

fn query_workout_is_well_formed(value: &serde_json::Value) -> bool {
    let allowed = [
        "workout_id",
        "activity",
        "start",
        "end",
        "details",
        "evidence_ids",
    ];
    let Some(object) = query_object_with_keys(value, &allowed, &allowed) else {
        return false;
    };
    query_nonempty_string(object, "workout_id")
        && query_nonempty_string(object, "activity")
        && query_nonempty_string(object, "start")
        && query_nonempty_string(object, "end")
        && object
            .get("details")
            .and_then(serde_json::Value::as_object)
            .is_some_and(|details| details.values().all(query_value_is_well_formed))
        && query_string_array(object.get("evidence_ids"))
}

fn query_sleep_physiology_is_well_formed(value: &serde_json::Value) -> bool {
    let allowed = [
        "metric_id",
        "status",
        "sample_count",
        "first_sample_at",
        "last_sample_at",
        "observed_owner_dates",
        "evidence",
    ];
    let required = [
        "metric_id",
        "status",
        "sample_count",
        "observed_owner_dates",
        "evidence",
    ];
    let Some(object) = query_object_with_keys(value, &allowed, &required) else {
        return false;
    };
    query_nonempty_string(object, "metric_id")
        && query_status_is_well_formed(object.get("status"))
        && object
            .get("sample_count")
            .and_then(serde_json::Value::as_u64)
            .is_some()
        && ["first_sample_at", "last_sample_at"].iter().all(|key| {
            object
                .get(*key)
                .is_none_or(|value| value.is_null() || value.is_string())
        })
        && query_string_array(object.get("observed_owner_dates"))
        && query_array_is_well_formed(
            object.get("evidence"),
            None,
            query_evidence_reference_is_well_formed,
        )
}

fn query_sleep_window_is_well_formed(value: &serde_json::Value) -> bool {
    query_object_with_keys(
        value,
        &["start_offset_seconds", "duration_seconds"],
        &["duration_seconds"],
    )
    .is_some_and(|window| {
        window
            .get("start_offset_seconds")
            .is_none_or(|value| value.as_f64().is_some())
            && window
                .get("duration_seconds")
                .and_then(serde_json::Value::as_f64)
                .is_some()
    })
}

#[allow(clippy::too_many_lines)]
fn query_sleep_session_is_well_formed(value: &serde_json::Value) -> bool {
    let allowed = [
        "session_id",
        "owner_date",
        "calendar_dates",
        "classification",
        "completeness",
        "start",
        "end",
        "local_start",
        "local_end",
        "calendar_timezone",
        "analysis_start",
        "analysis_end",
        "requested_window",
        "elapsed_duration_seconds",
        "observed_duration_seconds",
        "untracked_duration_seconds",
        "asleep_duration_seconds",
        "awake_duration_seconds",
        "stage_durations_seconds",
        "physiology",
        "evidence",
        "limitations",
    ];
    let required: Vec<&str> = allowed
        .iter()
        .copied()
        .filter(|key| *key != "requested_window")
        .collect();
    let Some(object) = query_object_with_keys(value, &allowed, &required) else {
        return false;
    };
    let required_strings = [
        "session_id",
        "owner_date",
        "start",
        "end",
        "local_start",
        "local_end",
        "calendar_timezone",
        "analysis_start",
        "analysis_end",
    ];
    required_strings
        .iter()
        .all(|key| query_nonempty_string(object, key))
        && object
            .get("classification")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|value| matches!(value, "overnight" | "nap" | "sleep"))
        && object
            .get("completeness")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|value| {
                matches!(
                    value,
                    "complete"
                        | "partial"
                        | "truncated_at_start"
                        | "truncated_at_end"
                        | "truncated_at_both"
                        | "aggregated"
                        | "outside_session"
                )
            })
        && query_string_array(object.get("calendar_dates"))
        && [
            "elapsed_duration_seconds",
            "observed_duration_seconds",
            "untracked_duration_seconds",
            "asleep_duration_seconds",
            "awake_duration_seconds",
        ]
        .iter()
        .all(|key| {
            object
                .get(*key)
                .and_then(serde_json::Value::as_f64)
                .is_some()
        })
        && object
            .get("stage_durations_seconds")
            .and_then(serde_json::Value::as_object)
            .is_some_and(|durations| durations.values().all(|value| value.as_f64().is_some()))
        && object
            .get("requested_window")
            .is_none_or(|window| window.is_null() || query_sleep_window_is_well_formed(window))
        && query_array_is_well_formed(
            object.get("physiology"),
            None,
            query_sleep_physiology_is_well_formed,
        )
        && query_array_is_well_formed(
            object.get("evidence"),
            None,
            query_evidence_reference_is_well_formed,
        )
        && query_array_is_well_formed(
            object.get("limitations"),
            Some(64),
            query_limitation_is_well_formed,
        )
}

fn query_alignment_item_is_well_formed(value: &serde_json::Value) -> bool {
    let allowed = [
        "alignment_id",
        "workout",
        "preceding_sleep",
        "following_sleep",
        "seconds_from_preceding_sleep",
        "seconds_until_following_sleep",
        "physiology_sample_count",
        "status",
        "evidence",
        "limitations",
    ];
    let required = [
        "alignment_id",
        "workout",
        "physiology_sample_count",
        "status",
        "evidence",
        "limitations",
    ];
    let Some(object) = query_object_with_keys(value, &allowed, &required) else {
        return false;
    };
    query_nonempty_string(object, "alignment_id")
        && object
            .get("workout")
            .is_some_and(query_workout_is_well_formed)
        && object
            .get("physiology_sample_count")
            .and_then(serde_json::Value::as_u64)
            .is_some()
        && object
            .get("status")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|value| matches!(value, "complete" | "partial" | "unavailable"))
        && ["preceding_sleep", "following_sleep"].iter().all(|key| {
            object
                .get(*key)
                .is_none_or(|value| value.is_null() || query_sleep_session_is_well_formed(value))
        })
        && [
            "seconds_from_preceding_sleep",
            "seconds_until_following_sleep",
        ]
        .iter()
        .all(|key| {
            object
                .get(*key)
                .is_none_or(|value| value.is_null() || value.as_f64().is_some())
        })
        && query_array_is_well_formed(
            object.get("evidence"),
            None,
            query_evidence_reference_is_well_formed,
        )
        && query_array_is_well_formed(
            object.get("limitations"),
            Some(64),
            query_limitation_is_well_formed,
        )
}

fn query_context_evidence_is_well_formed(value: &serde_json::Value) -> bool {
    let Some(object) = query_object_with_keys(
        value,
        &["reference", "value", "note", "metric_ids"],
        &["reference", "metric_ids"],
    ) else {
        return false;
    };
    object
        .get("reference")
        .is_some_and(query_evidence_reference_is_well_formed)
        && query_string_array(object.get("metric_ids"))
        && object
            .get("value")
            .is_none_or(|value| value.is_null() || query_value_is_well_formed(value))
        && object
            .get("note")
            .is_none_or(|value| value.as_str().is_some())
}

fn query_item_is_well_formed(value: &serde_json::Value) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    let Some(kind) = object.get("type").and_then(serde_json::Value::as_str) else {
        return false;
    };
    let (payload, validator): (&str, fn(&serde_json::Value) -> bool) = match kind {
        "metric" => ("metric", query_metric_item_is_well_formed),
        "comparison" => ("comparison", query_comparison_item_is_well_formed),
        "workout" => ("workout", query_workout_is_well_formed),
        "sleep_session" => ("sleep_session", query_sleep_session_is_well_formed),
        "workout_sleep_alignment" => (
            "workout_sleep_alignment",
            query_alignment_item_is_well_formed,
        ),
        "evidence" => ("evidence", query_context_evidence_is_well_formed),
        _ => return false,
    };
    object.len() == 2 && object.get(payload).is_some_and(validator)
}

fn query_packet_metadata_is_well_formed(value: &serde_json::Value) -> bool {
    query_object_with_keys(
        value,
        &["generated_at", "producer"],
        &["generated_at", "producer"],
    )
    .is_some_and(|object| {
        query_nonempty_string(object, "generated_at") && query_nonempty_string(object, "producer")
    })
}

fn query_packet_fact_is_well_formed(value: &serde_json::Value) -> bool {
    let Some(object) = query_object_with_keys(
        value,
        &["fact_id", "label", "owner_date", "value", "evidence"],
        &["fact_id", "label", "value", "evidence"],
    ) else {
        return false;
    };
    query_nonempty_string(object, "fact_id")
        && query_nonempty_string(object, "label")
        && object
            .get("owner_date")
            .is_none_or(|value| value.as_str().is_some())
        && object.get("value").is_some_and(query_value_is_well_formed)
        && query_array_is_well_formed(
            object.get("evidence"),
            None,
            query_evidence_reference_is_well_formed,
        )
}

fn validate_source_peer(
    channel: &SecureChannel,
    peer: &PeerCapabilities,
) -> Result<(SourceKind, i32), ClientError> {
    if peer.installation_id.0 != channel.peer_installation_id {
        return Err(ClientError::Authentication(
            "the connected source identity changed during negotiation".into(),
        ));
    }
    match peer.platform {
        PeerPlatform::Ios
            if peer
                .protocol_versions
                .contains(&IOS_APPLICATION_PROTOCOL_VERSION) =>
        {
            Ok((SourceKind::Ios, IOS_APPLICATION_PROTOCOL_VERSION))
        }
        PeerPlatform::Android
            if peer
                .protocol_versions
                .contains(&ANDROID_APPLICATION_PROTOCOL_VERSION) =>
        {
            Ok((SourceKind::Android, ANDROID_APPLICATION_PROTOCOL_VERSION))
        }
        PeerPlatform::Ios | PeerPlatform::Android => Err(ClientError::Authentication(
            "the connected Health.md source has no compatible application protocol".into(),
        )),
        PeerPlatform::Cli => Err(ClientError::Authentication(
            "another CLI cannot act as a Health.md export source".into(),
        )),
    }
}

fn parse_android_acceptance_dates(
    range: &v2::ResolvedRange,
) -> (Option<NaiveDate>, Option<NaiveDate>) {
    (
        NaiveDate::parse_from_str(&range.start_date, "%Y-%m-%d").ok(),
        NaiveDate::parse_from_str(&range.end_date, "%Y-%m-%d").ok(),
    )
}

fn android_acceptance_matches(request: &v2::ExportRequest, accepted: &v2::ExportAccepted) -> bool {
    let dates_match = match &request.date_selection {
        v2::DateSelection::Exact {
            start_date,
            end_date,
        } => {
            accepted.resolved_range.start_date == *start_date
                && accepted.resolved_range.end_date == *end_date
        }
        v2::DateSelection::AllAvailable => {
            let (start, end) = parse_android_acceptance_dates(&accepted.resolved_range);
            matches!((start, end), (Some(start), Some(end)) if start <= end)
        }
    };
    let product_metadata_matches = match &request.product {
        v2::ExportProduct::AndroidProviderNativeSnapshotV1 { provider_id, .. } => {
            accepted.provider_id.as_deref() == Some(provider_id)
                && accepted.settings_snapshot_sha256.is_none()
        }
        v2::ExportProduct::GeneratedFilesV1 { .. } => {
            accepted.provider_id.is_none()
                && accepted
                    .settings_snapshot_sha256
                    .as_deref()
                    .is_some_and(healthmd_protocol::transfer::is_sha256)
        }
        v2::ExportProduct::AndroidDailyRecordsV1 { .. } => false,
    };
    dates_match
        && product_metadata_matches
        && accepted.resolved_range.time_zone_id.len() <= 64
        && accepted
            .resolved_range
            .time_zone_id
            .parse::<chrono_tz::Tz>()
            .is_ok()
}

fn validate_iphone_peer(
    channel: &SecureChannel,
    peer: &PeerCapabilities,
) -> Result<(), ClientError> {
    if validate_source_peer(channel, peer)? != (SourceKind::Ios, IOS_APPLICATION_PROTOCOL_VERSION) {
        return Err(ClientError::Authentication(
            "the selected source is not a compatible Health.md iPhone".into(),
        ));
    }
    Ok(())
}

fn validate_v2_job_time(
    created_at: chrono::DateTime<Utc>,
    expires_at: chrono::DateTime<Utc>,
) -> Result<(), ClientError> {
    let now = Utc::now();
    if created_at.checked_add_signed(chrono::Duration::seconds(JOB_LIFETIME_SECONDS))
        != Some(expires_at)
        || created_at > now + MAXIMUM_REQUEST_CLOCK_SKEW
    {
        return Err(ClientError::InvalidTransfer(
            "Android direct job lifetime is invalid".into(),
        ));
    }
    if expires_at <= now {
        return Err(ClientError::JobExpired);
    }
    Ok(())
}

fn validate_v1_job_time(created_at: chrono::DateTime<Utc>) -> Result<(), ClientError> {
    let now = Utc::now();
    if created_at > now + MAXIMUM_REQUEST_CLOCK_SKEW {
        return Err(ClientError::InvalidTransfer(
            "direct job creation time is invalid".into(),
        ));
    }
    let expires_at = created_at
        .checked_add_signed(chrono::Duration::seconds(JOB_LIFETIME_SECONDS))
        .ok_or_else(|| ClientError::InvalidTransfer("direct job lifetime is invalid".into()))?;
    if expires_at <= now {
        return Err(ClientError::JobExpired);
    }
    Ok(())
}

fn v1_job_admission(
    operation: JobOperation,
    record: &JobRecord,
    requested_device: Option<Uuid>,
    jobs: &JobStore,
) -> JobAdmission {
    JobAdmission {
        operation,
        state: record.state,
        cancellation_requested: operation == JobOperation::Resume
            && jobs.cancellation_requested(record.request.job_id.0),
        pinned_device: record
            .peer_binding
            .as_ref()
            .map(|binding| binding.source_installation_id),
        requested_device: requested_device.map(SwiftUuid),
    }
}

fn ensure_job_execution_window(record: &JobRecord, timeout: Duration) -> Result<(), ClientError> {
    let timeout = chrono::Duration::from_std(timeout).map_err(|_| ClientError::JobExpired)?;
    let deadline = Utc::now()
        .checked_add_signed(timeout)
        .ok_or(ClientError::JobExpired)?;
    if record.expires_at <= deadline {
        return Err(ClientError::JobExpired);
    }
    Ok(())
}

fn validate_v1_export_acceptance(
    request: &ExportRequest,
    accepted: &healthmd_protocol::models::ExportAccepted,
    expected: &PeerBinding,
    history_version: Option<i32>,
) -> Result<(), ClientError> {
    if accepted.job_id != request.job_id
        || accepted.peer_binding != *expected
        || accepted.resolved_date_identifiers.is_empty()
        || !accepted_dates_match(request, &accepted.resolved_date_identifiers)
        || (accepted.history_observation.is_some() && history_version != Some(1))
    {
        return Err(ClientError::UnexpectedMessage);
    }
    Ok(())
}

fn v1_transfer_acceptance<'a>(
    accepted: Option<&'a healthmd_protocol::models::ExportAccepted>,
    session: &healthmd_protocol::models::TransferSession,
    partition_target_bytes: i64,
) -> Result<&'a healthmd_protocol::models::ExportAccepted, ClientError> {
    if session.partition_target_bytes != partition_target_bytes {
        return Err(ClientError::UnexpectedMessage);
    }
    accepted.ok_or(ClientError::UnexpectedMessage)
}

fn accepted_dates_match(request: &ExportRequest, accepted: &[String]) -> bool {
    let DateSelection::Exact(exact) = &request.date_selection else {
        return true;
    };
    let Ok(mut current) = NaiveDate::parse_from_str(&exact.start, "%Y-%m-%d") else {
        return false;
    };
    let Ok(end) = NaiveDate::parse_from_str(&exact.end, "%Y-%m-%d") else {
        return false;
    };
    if current > end {
        return false;
    }
    for identifier in accepted {
        if current > end || identifier != &current.format("%Y-%m-%d").to_string() {
            return false;
        }
        let Some(next) = current.succ_opt() else {
            return false;
        };
        current = next;
    }
    current > end
}

fn check_ios_progress(
    job_id: SwiftUuid,
    value: &healthmd_protocol::models::ExportProgress,
) -> Result<(), ClientError> {
    if value.job_id != job_id || !valid_ios_progress(value) {
        return Err(ClientError::UnexpectedMessage);
    }
    Ok(())
}

fn record_ios_progress(
    jobs: &JobStore,
    job_id: SwiftUuid,
    value: &healthmd_protocol::models::ExportProgress,
) -> Result<(), ClientError> {
    #[cfg(any(
        all(unix, any(test, feature = "private-android-typescript")),
        all(test, windows, target_arch = "x86_64")
    ))]
    v1_export_control_shadow::begin(job_id, || v1_export_control_projection::progress(value));
    check_ios_progress(job_id, value)?;
    let mut record = jobs.load(job_id.0)?;
    #[cfg(any(
        all(unix, any(test, feature = "private-android-typescript")),
        all(test, windows, target_arch = "x86_64")
    ))]
    v1_export_control_shadow::record(&record);
    apply_ios_progress(&mut record, value)?;
    #[cfg(any(
        all(unix, any(test, feature = "private-android-typescript")),
        all(test, windows, target_arch = "x86_64")
    ))]
    v1_export_control_shadow::transition(|| {
        v1_export_control_projection::updated_progress(&record)
    });
    jobs.save(&record)
}

fn check_ios_rejection(job_id: SwiftUuid, failure: &ExportFailure) -> Result<(), ClientError> {
    if failure.job_id.is_some_and(|reported| reported != job_id)
        || !is_safe_peer_message(&failure.message)
    {
        return Err(ClientError::UnexpectedMessage);
    }
    Ok(())
}

fn record_ios_rejection(
    jobs: &JobStore,
    job_id: SwiftUuid,
    failure: ExportFailure,
) -> Result<(), ClientError> {
    #[cfg(any(
        all(unix, any(test, feature = "private-android-typescript")),
        all(test, windows, target_arch = "x86_64")
    ))]
    v1_export_control_shadow::begin(job_id, || v1_export_control_projection::rejection(&failure));
    check_ios_rejection(job_id, &failure)?;
    let mut record = jobs.load(job_id.0)?;
    apply_ios_rejection(&mut record, failure);
    #[cfg(any(
        all(unix, any(test, feature = "private-android-typescript")),
        all(test, windows, target_arch = "x86_64")
    ))]
    v1_export_control_shadow::transition(|| v1_export_control_projection::rejected(&record));
    jobs.save(&record)
}

fn apply_ios_rejection(record: &mut JobRecord, failure: ExportFailure) {
    record.state = if failure.reason == ExportFailureReason::Cancelled {
        JobState::Cancelled
    } else {
        JobState::Failed
    };
    record.updated_at = Utc::now();
    let message = "The iPhone rejected the direct export.";
    record.failure = Some(ExportFailure {
        job_id: failure.job_id,
        reason: failure.reason,
        message: message.into(),
    });
    record.message = Some(message.into());
}

fn apply_ios_progress(
    record: &mut JobRecord,
    value: &healthmd_protocol::models::ExportProgress,
) -> Result<(), ClientError> {
    if record
        .total_days
        .is_some_and(|total_days| total_days != value.total_days)
    {
        return Err(ClientError::UnexpectedMessage);
    }
    record.state = if record.committed_partitions > 0 || value.committed_partitions > 0 {
        JobState::Transferring
    } else {
        JobState::Preparing
    };
    record.updated_at = Utc::now();
    record.processed_days = record.processed_days.max(value.processed_days);
    record.total_days = Some(value.total_days);
    // The receiver updates committed counters only after local durable partition commit. Peer
    // progress may lag on resume or lead local persistence and must never redefine that frontier.
    record.message = Some("iPhone direct export is progressing.".into());
    Ok(())
}

fn valid_ios_progress(value: &healthmd_protocol::models::ExportProgress) -> bool {
    value.processed_days >= 0
        && value.processed_days <= value.total_days
        && usize::try_from(value.total_days).is_ok_and(|days| days <= MAXIMUM_DATES_PER_JOB)
        && value.committed_partitions >= 0
        && u64::try_from(value.committed_partitions)
            .is_ok_and(|partitions| partitions <= MAXIMUM_PARTITIONS_PER_JOB)
        && value.committed_bytes >= 0
        && u64::try_from(value.committed_bytes).is_ok_and(|bytes| bytes <= MAXIMUM_JOB_BYTES)
        && is_safe_peer_message(&value.message)
}

fn record_android_acceptance(
    jobs: &V2JobStore,
    request: &v2::ExportRequest,
    destination_installation_id: Uuid,
    accepted: Option<&v2::ExportAccepted>,
    value: &v2::ExportAccepted,
) -> Result<(), ClientError> {
    if value.job_id != request.job_id
        || value.product_id != request.product.product_id()
        || !android_acceptance_matches(request, value)
        || value.peer_binding.source_installation_id != request.source_installation_id
        || value.peer_binding.destination_installation_id != destination_installation_id
        || value.request_fingerprint
            != v2::request_fingerprint(request).map_err(|_| {
                ClientError::InvalidTransfer("Android request fingerprint failed".into())
            })?
        || accepted.is_some_and(|saved| saved != value)
    {
        return Err(ClientError::InvalidTransfer(
            "Android export acceptance changed".into(),
        ));
    }
    let mut record = jobs.load(request.job_id)?;
    if record.state != JobState::AwaitingPeerAcknowledgement {
        record.state = JobState::Accepted;
        record.updated_at = Utc::now();
        record.message = Some("Android accepted the direct export.".into());
        jobs.save(&record)?;
    }
    Ok(())
}

// State, durable partition count and displayed byte count.
type AndroidControlFrontier = (JobState, u64, u64);

fn android_control_frontier(record: &V2JobRecord) -> AndroidControlFrontier {
    (
        record.state,
        record.committed_partitions,
        record.committed_bytes,
    )
}

#[cfg(test)]
pub(crate) fn record_android_rejection(
    jobs: &V2JobStore,
    job_id: Uuid,
    value: &v2::ExportFailure,
) -> Result<(), ClientError> {
    record_android_rejection_observing(jobs, job_id, value, |_, _| {})
}

fn record_android_rejection_observing(
    jobs: &V2JobStore,
    job_id: Uuid,
    value: &v2::ExportFailure,
    observe: impl FnOnce(AndroidControlFrontier, &V2JobRecord),
) -> Result<(), ClientError> {
    if value.job_id.is_some_and(|rejected| rejected != job_id) {
        return Err(ClientError::UnexpectedMessage);
    }
    if !is_safe_peer_message(&value.public_message)
        || value.details.len() > 64
        || value.details.values().any(|values| values.len() > 64)
    {
        return Err(ClientError::InvalidTransfer(
            "the mobile export rejection is malformed".into(),
        ));
    }
    let mut record = jobs.load(job_id)?;
    if matches!(
        record.state,
        JobState::AwaitingPeerAcknowledgement | JobState::Completed
    ) {
        return Err(ClientError::UnexpectedMessage);
    }
    let before = android_control_frontier(&record);
    record.state = if value.code == v2::ErrorCode::Cancelled {
        JobState::Cancelled
    } else {
        JobState::Failed
    };
    record.updated_at = Utc::now();
    record.message = Some("Android rejected the direct export.".into());
    record.failure = Some(v2::ExportFailure {
        job_id: value.job_id,
        code: value.code,
        phase: value.phase,
        retryable: value.retryable,
        public_message: "Android rejected the direct export.".into(),
        details: std::collections::BTreeMap::new(),
    });
    jobs.save(&record)?;
    observe(before, &record);
    Ok(())
}

fn record_android_progress(
    jobs: &V2JobStore,
    job_id: Uuid,
    value: &v2::ExportProgress,
    observe: impl FnOnce(AndroidControlFrontier, &V2JobRecord),
) -> Result<(), ClientError> {
    if value.job_id != job_id || !valid_android_progress(value) {
        return Err(ClientError::UnexpectedMessage);
    }
    let mut record = jobs.load(job_id)?;
    let before = android_control_frontier(&record);
    record.updated_at = Utc::now();
    record.message = Some("Android direct export is progressing.".into());
    record.committed_bytes = record.committed_bytes.max(value.committed_bytes);
    jobs.save(&record)?;
    observe(before, &record);
    Ok(())
}

fn valid_android_progress(value: &v2::ExportProgress) -> bool {
    const MAXIMUM_PROGRESS_UNITS: u64 = 1_000_000;

    value.completed_units <= value.total_units
        && value.total_units <= MAXIMUM_PROGRESS_UNITS
        && value.committed_bytes <= MAXIMUM_JOB_BYTES
        && is_safe_peer_message(&value.message)
}

fn is_safe_peer_metadata(value: &str, maximum_bytes: usize) -> bool {
    !value.trim().is_empty() && value.len() <= maximum_bytes && !value.chars().any(char::is_control)
}

fn is_safe_peer_message(value: &str) -> bool {
    !value.is_empty() && value.len() <= 512 && !value.chars().any(char::is_control)
}

fn is_safe_peer_code(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'-')
        })
}

fn local_display_name() -> String {
    env::var("HOSTNAME")
        .or_else(|_| env::var("COMPUTERNAME"))
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "healthmd CLI".into())
}

#[allow(clippy::needless_pass_by_value)]
fn connection_error(error: std::io::Error) -> ClientError {
    ClientError::Connection(error.to_string())
}

#[cfg(test)]
#[path = "direct_fake_peer_tests.rs"]
pub(crate) mod fake_peer_tests;

#[cfg(test)]
#[path = "direct_v1_partition_tests.rs"]
mod v1_partition_tests;

#[cfg(test)]
#[path = "direct_v1_session_binding_tests.rs"]
mod v1_session_binding_tests;

#[cfg(test)]
mod tests {
    #[path = "direct_v1_export_control_oracle.rs"]
    mod export_control_oracle;
    use super::*;

    #[test]
    #[ignore = "compares an explicit synthetic Direct v3 reply corpus"]
    fn synthetic_direct_v3_query_reply_oracle() {
        use std::io::Write as _;

        use serde_json::{Value, json};

        let input = std::env::var_os("HEALTHMD_TEST_DIRECT_V3_REPLY_CASES").unwrap();
        let data: Vec<Value> = serde_json::from_slice(&fs::read(input).unwrap()).unwrap();
        let mut decisions = Vec::with_capacity(data.len());
        for row in data {
            let uuid = SwiftUuid(Uuid::parse_str(row["requestId"].as_str().unwrap()).unwrap());
            let items = usize::try_from(row["maximumItems"].as_u64().unwrap()).unwrap();
            let bytes = usize::try_from(row["maximumBytes"].as_u64().unwrap()).unwrap();
            let verdict = match serde_json::from_str(row["wire"].as_str().unwrap()) {
                Ok(DirectMessage::QueryResponse(Unlabeled { value })) => validate_query_page(
                    &value, uuid, items, bytes,
                )
                .ok()
                .map(|response_bytes| {
                    let response = &value.response;
                    let count = response["items"].as_array().unwrap().len()
                        + response["packet"]["facts"].as_array().map_or(0, Vec::len);
                    json!({"status":"bounded_page","items":count,"responseBytes":response_bytes})
                }),
                Ok(DirectMessage::QueryRejected(Unlabeled { value })) => validate_query_rejection(
                    &value, uuid,
                )
                .ok()
                .map(
                    |()| json!({"status":"rejected","code":value.code,"retryable":value.retryable}),
                ),
                _ => None,
            };
            decisions.push(json!({
                "name":row["name"],"verdict":verdict.unwrap_or_else(|| json!({"status":"malformed"})),
            }));
        }
        let path = std::env::var_os("HEALTHMD_TEST_DIRECT_V3_REPLY_ORACLE").unwrap();
        let mut output = fs::File::create_new(path).unwrap();
        serde_json::to_writer(&mut output, &decisions).unwrap();
        output.write_all(b"\n").unwrap();
    }

    #[test]
    #[ignore = "writes a synthetic wire oracle to an explicitly supplied new path"]
    fn synthetic_direct_v3_query_request_wire_oracle() {
        use std::io::Write as _;

        use healthmd_protocol::encoding::canonical_json;
        use serde_json::{Value, json};

        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../packages/contracts/direct-protocol/v3/fixtures/swift-reference.json"
        ))
        .unwrap();
        let reference = fixture["query_request"]["queryRequest"]["_0"].clone();
        let reference_hello = fixture["hello"]["hello"]["_0"].clone();
        let mut rows = Vec::new();
        for case in [
            "swift",
            "local_caps_and_wide_counts",
            "peer_caps_with_cursor",
            "cap_boundary",
            "metric_series",
            "derive_packet",
            "period_comparison",
            "sleep_session_listing",
            "workout_listing",
            "workout_sleep_alignment",
            "source_records_lossless",
            "source_records_summary",
            "source_records_no_evidence",
            "not_v3",
            "no_query_capability",
            "schema_unsupported",
            "detail_unsupported",
            "operation_unsupported",
            "zero_peer_cap",
            "negative_peer_cap",
            "zero_requested_items",
            "missing_requested_bytes",
            "float_requested_bytes",
        ] {
            let mut input = reference.clone();
            let mut hello = reference_hello.clone();
            match case {
                "swift" => {}
                "local_caps_and_wide_counts" => {
                    input["query"]["page"]["max_items"] = json!(u64::MAX);
                    input["query"]["page"]["max_bytes"] = json!(9_007_199_254_740_993_u64);
                    hello["query"]["maximumPageItems"] = json!(i32::MAX);
                    hello["query"]["maximumPageBytes"] = json!(i32::MAX);
                }
                "peer_caps_with_cursor" => {
                    input["requestID"] = json!("00000000-0000-4000-8000-abcdef123456");
                    input["query"]["page"]["cursor"] = json!("opaque/é\n");
                    hello["query"]["maximumPageItems"] = json!(17);
                    hello["query"]["maximumPageBytes"] = json!(5_000);
                }
                "cap_boundary" => {
                    hello["query"]["maximumPageItems"] = json!(250);
                    hello["query"]["maximumPageBytes"] = json!(262_144);
                }
                "source_records_lossless"
                | "source_records_summary"
                | "source_records_no_evidence" => {
                    input["query"]["operation"]["type"] = json!("source_record_listing");
                    if case != "source_records_summary" {
                        input["detailLevel"] = json!("lossless");
                    }
                    if case == "source_records_no_evidence" {
                        hello["query"]["supportsEvidenceValues"] = json!(false);
                    }
                }
                "not_v3" => hello["protocolVersions"] = json!([1]),
                "no_query_capability" => hello["query"] = Value::Null,
                "schema_unsupported" => hello["query"]["schemaVersions"] = json!([2]),
                "detail_unsupported" => hello["query"]["detailLevels"] = json!(["lossless"]),
                "operation_unsupported" => hello["query"]["operations"] = json!(["future"]),
                "zero_peer_cap" => hello["query"]["maximumPageBytes"] = json!(0),
                "negative_peer_cap" => hello["query"]["maximumPageItems"] = json!(-1),
                "zero_requested_items" => input["query"]["page"]["max_items"] = json!(0),
                "missing_requested_bytes" => {
                    input["query"]["page"]
                        .as_object_mut()
                        .unwrap()
                        .remove("max_bytes");
                }
                "float_requested_bytes" => input["query"]["page"]["max_bytes"] = json!(1.0),
                operation => input["query"]["operation"]["type"] = json!(operation),
            }
            let mut request: DirectQueryRequest = serde_json::from_value(input.clone()).unwrap();
            let peer: PeerCapabilities = serde_json::from_value(hello.clone()).unwrap();
            let expected = match admit_query_page(&mut request, &peer) {
                Ok((maximum_items, maximum_bytes)) => {
                    let wire =
                        canonical_json(&DirectMessage::QueryRequest(Unlabeled::from(request)))
                            .unwrap();
                    if case == "swift" {
                        assert_eq!(wire, canonical_json(&fixture["query_request"]).unwrap());
                    }
                    json!({"maximumItems": maximum_items, "maximumBytes": maximum_bytes,
                           "wire": String::from_utf8(wire).unwrap()})
                }
                Err(ClientError::QueryUnsupported) => Value::Null,
                Err(error) => panic!("unexpected synthetic query admission: {error}"),
            };
            rows.push(json!({
                "name": case, "requestId": input["requestID"], "createdAt": input["createdAt"],
                "detailLevel": input["detailLevel"], "query": input["query"].to_string(),
                "peer": hello, "expected": expected,
            }));
        }
        let path = std::env::var_os("HEALTHMD_TEST_DIRECT_V3_REQUEST_ORACLE").unwrap();
        let mut output = std::fs::File::create_new(path).unwrap();
        serde_json::to_writer(&mut output, &rows).unwrap();
        output.write_all(b"\n").unwrap();
    }

    fn progress_test_record() -> JobRecord {
        JobRecord::new(ExportRequest {
            protocol_version: IOS_APPLICATION_PROTOCOL_VERSION,
            job_id: SwiftUuid(Uuid::new_v4()),
            created_at: Utc::now(),
            date_selection: DateSelection::Exact(healthmd_protocol::models::ExactDateSelection {
                start: "2026-07-01".into(),
                end: "2026-07-02".into(),
            }),
            settings_policy: healthmd_protocol::models::SettingsPolicy::RequestedDatesOnly,
            profile_reference: None,
            response_mode: ResponseMode::RawJson,
            raw_profile: Some(healthmd_protocol::wire::RawProfile::HealthDataProjection),
            canonical_selection: None,
            destination: None,
        })
    }

    fn query_test_coverage() -> serde_json::Value {
        serde_json::json!({
            "status": "available",
            "days_considered": 1,
            "days_with_values": 1,
            "missing": []
        })
    }

    fn query_test_reference() -> serde_json::Value {
        serde_json::json!({
            "evidence_id": "evidence",
            "locator": {
                "type": "summary_key",
                "owner_date": "2026-01-01",
                "key": "steps"
            },
            "source": {
                "schema": "healthmd.health_data",
                "schema_version": 7,
                "digest": "0".repeat(64)
            },
            "source_id": "healthmd_summary"
        })
    }

    fn query_test_workout() -> serde_json::Value {
        serde_json::json!({
            "workout_id": "workout",
            "activity": "walking",
            "start": "2026-01-01T00:00:00Z",
            "end": "2026-01-01T00:30:00Z",
            "details": {},
            "evidence_ids": []
        })
    }

    fn query_test_sleep() -> serde_json::Value {
        serde_json::json!({
            "session_id": "sleep",
            "owner_date": "2026-01-01",
            "calendar_dates": ["2026-01-01"],
            "classification": "sleep",
            "completeness": "complete",
            "start": "2026-01-01T00:00:00Z",
            "end": "2026-01-01T08:00:00Z",
            "local_start": "2026-01-01T00:00:00",
            "local_end": "2026-01-01T08:00:00",
            "calendar_timezone": "UTC",
            "analysis_start": "2026-01-01T00:00:00Z",
            "analysis_end": "2026-01-01T08:00:00Z",
            "elapsed_duration_seconds": 28_800,
            "observed_duration_seconds": 28_800,
            "untracked_duration_seconds": 0,
            "asleep_duration_seconds": 28_800,
            "awake_duration_seconds": 0,
            "stage_durations_seconds": {},
            "physiology": [],
            "evidence": [],
            "limitations": []
        })
    }

    #[test]
    fn pairing_protocols_preserve_legacy_platform_binding_and_share_v3() {
        assert!(pairing_protocol_matches_source(1, SourceKind::Ios));
        assert!(pairing_protocol_matches_source(2, SourceKind::Android));
        assert!(pairing_protocol_matches_source(3, SourceKind::Ios));
        assert!(pairing_protocol_matches_source(3, SourceKind::Android));
        assert!(pairing_protocol_matches_platform(3, PeerPlatform::Ios));
        assert!(pairing_protocol_matches_platform(3, PeerPlatform::Android));
        assert!(!pairing_protocol_matches_source(1, SourceKind::Android));
        assert!(!pairing_protocol_matches_source(2, SourceKind::Ios));
        assert!(!pairing_protocol_matches_platform(1, PeerPlatform::Android));
    }

    #[tokio::test]
    async fn receive_message_answers_heartbeat_before_returning_control_message() {
        use tokio::net::{TcpListener, TcpStream};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let client = tokio::spawn(TcpStream::connect(address));
        let (server, _) = listener.accept().await.unwrap();
        let client = client.await.unwrap().unwrap();
        let peer_id = Uuid::new_v4();
        let mut source = SecureChannel::new(
            PacketConnection::new(client),
            [9; 32],
            peer_id,
            "source".into(),
        );
        let mut destination = SecureChannel::new(
            PacketConnection::new(server),
            [9; 32],
            peer_id,
            "destination".into(),
        );
        let expected = DirectMessage::Hello(Unlabeled::from(
            PeerCapabilities::portable_cli_all_versions(SwiftUuid(peer_id)),
        ));
        let source_expected = expected.clone();
        let source_task = tokio::spawn(async move {
            source.send(&DirectMessage::Ping(Empty {})).await.unwrap();
            source.send(&source_expected).await.unwrap();
            assert_eq!(
                source.receive().await.unwrap(),
                SecurePayload::Message(Box::new(DirectMessage::Pong(Empty {})))
            );
        });

        assert_eq!(
            receive_message(&mut destination, Duration::from_secs(1))
                .await
                .unwrap(),
            expected
        );
        source_task.await.unwrap();
    }

    #[tokio::test]
    async fn repeated_heartbeats_do_not_extend_receive_deadline() {
        use tokio::net::{TcpListener, TcpStream};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let client = tokio::spawn(TcpStream::connect(address));
        let (server, _) = listener.accept().await.unwrap();
        let client = client.await.unwrap().unwrap();
        let peer_id = Uuid::new_v4();
        let mut source = SecureChannel::new(
            PacketConnection::new(client),
            [11; 32],
            peer_id,
            "source".into(),
        );
        let mut destination = SecureChannel::new(
            PacketConnection::new(server),
            [11; 32],
            peer_id,
            "destination".into(),
        );
        let source_task = tokio::spawn(async move {
            loop {
                source.send(&DirectMessage::Ping(Empty {})).await.unwrap();
                assert_eq!(
                    source.receive().await.unwrap(),
                    SecurePayload::Message(Box::new(DirectMessage::Pong(Empty {})))
                );
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        });

        assert!(matches!(
            receive_message(&mut destination, Duration::from_millis(25)).await,
            Err(ClientError::TimedOut)
        ));
        source_task.abort();
        let _ = source_task.await;
    }

    #[test]
    fn durable_job_times_are_exact_and_not_future_dated() {
        let now = Utc::now();
        assert!(validate_v1_job_time(now).is_ok());
        assert!(
            validate_v1_job_time(now + MAXIMUM_REQUEST_CLOCK_SKEW + chrono::Duration::seconds(1))
                .is_err()
        );
        assert!(
            validate_v2_job_time(now, now + chrono::Duration::seconds(JOB_LIFETIME_SECONDS))
                .is_ok()
        );
        assert!(
            validate_v2_job_time(
                now,
                now + chrono::Duration::seconds(JOB_LIFETIME_SECONDS + 1)
            )
            .is_err()
        );
        assert!(
            validate_v2_job_time(
                now + MAXIMUM_REQUEST_CLOCK_SKEW + chrono::Duration::seconds(1),
                now + MAXIMUM_REQUEST_CLOCK_SKEW
                    + chrono::Duration::seconds(JOB_LIFETIME_SECONDS + 1)
            )
            .is_err()
        );
    }

    #[test]
    fn ios_peer_progress_never_redefines_the_local_durable_frontier() {
        let mut record = progress_test_record();
        record.committed_partitions = 4;
        record.committed_bytes = 4_096;
        record.processed_days = 2;
        record.total_days = Some(2);
        let progress = healthmd_protocol::models::ExportProgress {
            job_id: record.request.job_id,
            processed_days: 1,
            total_days: 2,
            current_date: Some("2026-07-01".into()),
            committed_partitions: 9,
            committed_bytes: 9_999,
            message: "Peer progress".into(),
        };
        apply_ios_progress(&mut record, &progress).unwrap();
        assert_eq!(record.committed_partitions, 4);
        assert_eq!(record.committed_bytes, 4_096);
        assert_eq!(record.processed_days, 2);
        assert_eq!(record.state, JobState::Transferring);

        let mut empty_local = progress_test_record();
        let mut peer_ahead_of_empty_local = progress.clone();
        peer_ahead_of_empty_local.job_id = empty_local.request.job_id;
        peer_ahead_of_empty_local.processed_days = 1;
        apply_ios_progress(&mut empty_local, &peer_ahead_of_empty_local).unwrap();
        assert_eq!(empty_local.committed_partitions, 0);
        assert_eq!(empty_local.committed_bytes, 0);
        assert_eq!(empty_local.processed_days, 1);
        assert_eq!(empty_local.state, JobState::Transferring);

        let mut mismatched = progress;
        mismatched.total_days = 3;
        assert!(apply_ios_progress(&mut record, &mismatched).is_err());
        assert_eq!(record.total_days, Some(2));
        assert_eq!(record.committed_partitions, 4);
        assert_eq!(record.committed_bytes, 4_096);
        assert_eq!(record.processed_days, 2);
    }

    #[test]
    fn unchanged_old_query_decoder_accepts_history_only_inside_response_metadata() {
        let response = crate::history_tests::response();
        // This decoder body is unchanged from the pre-receipt implementation.
        assert!(query_response_is_well_formed_and_bounded(&response, 1));
        let mut top_level = response.clone();
        top_level["history_assessment"] = response["metadata"]["history_assessment"].clone();
        assert!(!query_response_is_well_formed_and_bounded(&top_level, 1));
        let mut packet_metadata = serde_json::json!({
            "generated_at": "2026-01-01T00:00:00Z", "producer": "Health.md"
        });
        assert!(query_packet_metadata_is_well_formed(&packet_metadata));
        packet_metadata["history_assessment"] = response["metadata"]["history_assessment"].clone();
        assert!(!query_packet_metadata_is_well_formed(&packet_metadata));
    }

    #[test]
    fn query_page_controls_and_complete_response_shapes_are_bounded() {
        let mut query = serde_json::json!({
            "page": {"max_items": 1_000, "max_bytes": 1_048_576, "cursor": null}
        });
        let mut peer = DirectQueryCapabilities::current();
        peer.maximum_page_items = 10;
        peer.maximum_page_bytes = 32_768;
        assert_eq!(clamp_query_page(&mut query, &peer).unwrap(), (10, 32_768));
        assert_eq!(query["page"]["max_items"], 10);
        assert_eq!(query["page"]["max_bytes"], 32_768);

        let coverage = serde_json::json!({
            "status": "available",
            "days_considered": 1,
            "days_with_values": 1,
            "missing": []
        });
        let metric_item = serde_json::json!({
            "type": "metric",
            "metric": {
                "metric_id": "steps",
                "display_name": "Steps",
                "owner_date": "2026-01-01",
                "status": "available",
                "evidence": [],
                "limitations": []
            }
        });
        let bounded = serde_json::json!({
            "schema": "healthmd.query_response",
            "schema_version": 1,
            "items": [metric_item.clone(), metric_item.clone(), metric_item],
            "coverage": coverage.clone(),
            "sources": [],
            "evidence": [],
            "limitations": []
        });
        assert!(query_response_is_well_formed_and_bounded(&bounded, 3));

        let fact = serde_json::json!({
            "fact_id": "fact",
            "label": "Fact",
            "value": {"type": "count", "value": 1},
            "evidence": []
        });
        let mut packet = serde_json::json!({
            "schema": "healthmd.evidence_packet",
            "schema_version": 1,
            "packet_id": "packet",
            "kind": "training",
            "facts": [fact.clone(), fact.clone(), fact.clone()],
            "coverage": coverage.clone(),
            "sources": [],
            "limitations": [],
            "metadata": {"generated_at": "2026-01-01T00:00:00Z", "producer": "Health.md"}
        });
        let packet_response = serde_json::json!({
            "schema": "healthmd.query_response",
            "schema_version": 1,
            "items": [],
            "packet": packet.clone(),
            "coverage": coverage.clone(),
            "sources": [],
            "evidence": [],
            "limitations": []
        });
        assert!(query_response_is_well_formed_and_bounded(
            &packet_response,
            3
        ));
        packet["facts"] = serde_json::json!([fact.clone(), fact.clone(), fact.clone(), fact]);
        let oversized = serde_json::json!({
            "schema": "healthmd.query_response",
            "schema_version": 1,
            "items": [],
            "packet": packet,
            "coverage": coverage,
            "sources": [],
            "evidence": [],
            "limitations": []
        });
        assert!(!query_response_is_well_formed_and_bounded(&oversized, 3));

        let mut incomplete = bounded.clone();
        incomplete.as_object_mut().unwrap().remove("sources");
        assert!(!query_response_is_well_formed_and_bounded(&incomplete, 3));
        let mut unknown = bounded.clone();
        unknown["unexpected"] = serde_json::json!(true);
        assert!(!query_response_is_well_formed_and_bounded(&unknown, 3));
        let mut mixed = bounded;
        mixed["packet"] = packet_response["packet"].clone();
        assert!(!query_response_is_well_formed_and_bounded(&mixed, 3));
    }

    #[test]
    fn every_query_item_variant_has_a_strict_nested_shape() {
        let reference = query_test_reference();
        let workout = query_test_workout();
        let sleep = query_test_sleep();
        let items = [
            serde_json::json!({
                "type": "metric",
                "metric": {
                    "metric_id": "steps", "display_name": "Steps",
                    "owner_date": "2026-01-01", "status": "available",
                    "value": {"type": "count", "value": 1},
                    "evidence": [reference.clone()], "limitations": []
                }
            }),
            serde_json::json!({
                "type": "comparison",
                "comparison": {
                    "metric_id": "steps",
                    "aggregation": {"metric_id": "steps", "kind": "sum"},
                    "first_range": {"start_date": "2026-01-01", "end_date": "2026-01-02"},
                    "second_range": {"start_date": "2026-01-03", "end_date": "2026-01-04"},
                    "direction": "increased", "coverage": query_test_coverage(),
                    "evidence": [], "limitations": []
                }
            }),
            serde_json::json!({"type": "workout", "workout": workout.clone()}),
            serde_json::json!({"type": "sleep_session", "sleep_session": sleep.clone()}),
            serde_json::json!({
                "type": "workout_sleep_alignment",
                "workout_sleep_alignment": {
                    "alignment_id": "alignment", "workout": workout,
                    "preceding_sleep": sleep, "physiology_sample_count": 0,
                    "status": "complete", "evidence": [], "limitations": []
                }
            }),
            serde_json::json!({
                "type": "evidence",
                "evidence": {"reference": reference, "metric_ids": ["steps"]}
            }),
        ];
        assert!(items.iter().all(query_item_is_well_formed));

        let mut malformed_category = items[0].clone();
        malformed_category["metric"]["value"] = serde_json::json!({
            "type": "category", "identifier": "value", "raw_value": "not-an-integer"
        });
        assert!(!query_item_is_well_formed(&malformed_category));
        let mut outside_session = items[3].clone();
        outside_session["sleep_session"]["completeness"] = serde_json::json!("outside_session");
        assert!(query_item_is_well_formed(&outside_session));
        let mut malformed_sleep = items[3].clone();
        malformed_sleep["sleep_session"]["classification"] = serde_json::json!("future_case");
        assert!(!query_item_is_well_formed(&malformed_sleep));
        let mut unknown_nested = items[2].clone();
        unknown_nested["workout"]["private"] = serde_json::json!(true);
        assert!(!query_item_is_well_formed(&unknown_nested));
    }

    #[test]
    fn peer_diagnostics_are_bounded_and_machine_shaped() {
        assert!(is_safe_peer_code("permission_required"));
        assert!(!is_safe_peer_code("permission required"));
        assert!(!is_safe_peer_code("HEALTH_VALUE"));
        assert!(is_safe_peer_metadata("Pixel 7", 128));
        assert!(!is_safe_peer_metadata("private\nvalue", 128));
        assert!(is_safe_peer_message("Preparing export"));
        assert!(!is_safe_peer_message("line one\nline two"));
        assert!(!is_safe_peer_message(&"x".repeat(513)));
    }
}
