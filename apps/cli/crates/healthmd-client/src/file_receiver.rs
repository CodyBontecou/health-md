use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{self, Read as _, Write as _},
    path::{Component, Path, PathBuf},
};

use cap_fs_ext::{DirExt as _, FollowSymlinks, OpenOptionsFollowExt as _};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use chrono::{NaiveDate, Utc};
use healthmd_protocol::{
    TRANSFER_FRAME_BYTES,
    encoding::{SwiftUuid, canonical_json},
    history::{ExportHistoryFileArtifact, ExportHistoryFileReceipt},
    models::{
        ExportAccepted, ExportOutcome, ExportRequest, FileManifest, FileWriteMode, ResponseMode,
        TransferChunk, TransferChunkAcknowledgement, TransferDisposition, TransferDispositionKind,
        TransferFinalAcknowledgement, TransferFinalize, TransferOpen, TransferPartition,
        TransferPartitionAcknowledgement, TransferPartitionComplete, TransferSession,
    },
    notes::ScopedDailyNotePolicy,
    transfer::{is_sha256, request_fingerprint, sha256_hex},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest as _, Sha256};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[cfg(any(target_os = "linux", target_os = "macos"))]
use rustix::fs::{Mode, OFlags, RenameFlags, openat, renameat_with};

use crate::{
    ClientError,
    generated_path::{generated_paths_conflict, validate_generated_relative_path},
    job::{JobState, JobStore, ResponseArtifact},
    limits::{
        MAXIMUM_DATES_PER_JOB, MAXIMUM_DURABLE_JSON_BYTES, MAXIMUM_GENERATED_FILES_PER_JOB,
        MAXIMUM_PARTITIONS_PER_JOB, StorageReservation, ensure_available_space, ensure_job_bytes,
        prepare_private_directory, read_bounded, reserve_materialization_storage,
        reserve_output_capacity, reserve_partition_capacity, reserve_private_storage,
    },
    markdown,
    storage::StorageLayout,
};

const LEGACY_JOURNAL_VERSION: u16 = 2;
const HISTORY_JOURNAL_VERSION: u16 = 3;
const SCOPED_NOTE_JOURNAL_VERSION: u16 = 4;
const SCOPED_NOTE_HISTORY_JOURNAL_VERSION: u16 = 5;

fn journal_version(accepted: &ExportAccepted) -> u16 {
    if accepted.history_observation.is_some() {
        SCOPED_NOTE_HISTORY_JOURNAL_VERSION
    } else {
        SCOPED_NOTE_JOURNAL_VERSION
    }
}

// Older receivers reject these new journal versions rather than replaying note
// stages with the pre-scoped merger. Legacy stages for other write modes retain
// their original meaning and may be upgraded without rendering them again.
fn validate_journal_version(journal: &FileJournal) -> Result<(), ClientError> {
    if !matches!(journal.scoped_daily_note_version, None | Some(1))
        || (journal.scoped_daily_note_version.is_none() && !journal.skipped_notes.is_empty())
    {
        return Err(invalid("durable scoped note version is unsupported"));
    }
    let current = journal_version(&journal.accepted)
        + if journal.scoped_daily_note_version.is_some() {
            2
        } else {
            0
        };
    if journal.version == current {
        return Ok(());
    }
    let legacy = if journal.accepted.history_observation.is_some() {
        HISTORY_JOURNAL_VERSION
    } else {
        LEGACY_JOURNAL_VERSION
    };
    if journal.scoped_daily_note_version.is_some()
        || journal.version != legacy
        || journal.commit_plans.keys().any(|file_id| {
            journal.manifests.get(file_id).is_some_and(|manifest| {
                manifest.write_mode == FileWriteMode::MergeMarkdownPreservingPreamble
            })
        })
    {
        return Err(invalid("durable file merger version is unsupported"));
    }
    Ok(())
}
const HISTORY_SIDECAR_DIRECTORY: &str = ".healthmd/history-observations";
const MAXIMUM_MERGE_BYTES: i64 = 64 * 1_024 * 1_024;
pub(crate) const MAXIMUM_SCOPED_NOTE_BYTES: u64 = 8 * 1_024 * 1_024;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct DestinationIdentity {
    canonical_path: String,
    #[cfg(unix)]
    device: u64,
    #[cfg(unix)]
    inode: u64,
    #[cfg(windows)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    volume_serial_number: Option<u32>,
    #[cfg(windows)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    file_index: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct CommitPlan {
    #[serde(rename = "fileID")]
    file_id: SwiftUuid,
    #[serde(rename = "destinationRelativePath")]
    destination_relative_path: String,
    #[serde(rename = "beforeSHA256", skip_serializing_if = "Option::is_none")]
    before_sha256: Option<String>,
    #[serde(rename = "afterSHA256")]
    after_sha256: String,
    #[serde(rename = "stagedRelativePath")]
    staged_relative_path: String,
    committed: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct FileJournal {
    version: u16,
    #[serde(
        rename = "scopedDailyNoteVersion",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    scoped_daily_note_version: Option<i32>,
    #[serde(
        rename = "skippedNotes",
        default,
        skip_serializing_if = "BTreeSet::is_empty"
    )]
    skipped_notes: BTreeSet<SwiftUuid>,
    request: ExportRequest,
    accepted: ExportAccepted,
    session: TransferSession,
    #[serde(rename = "destinationIdentity")]
    destination_identity: DestinationIdentity,
    manifests: BTreeMap<SwiftUuid, FileManifest>,
    #[serde(rename = "committedPartitions")]
    committed_partitions: Vec<TransferPartition>,
    #[serde(rename = "commitPlans")]
    commit_plans: BTreeMap<SwiftUuid, CommitPlan>,
    #[serde(skip_serializing_if = "Option::is_none")]
    outcome: Option<ExportOutcome>,
    #[serde(rename = "updatedAt", with = "healthmd_protocol::time")]
    updated_at: chrono::DateTime<Utc>,
}

struct PendingPartition {
    descriptor: TransferPartition,
    path: PathBuf,
    next_sequence: i64,
    received_bytes: i64,
    _storage_reservation: StorageReservation,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct FileReceiptPayload {
    #[serde(rename = "job_id")]
    pub job_id: SwiftUuid,
    pub status: String,
    #[serde(rename = "destination_path")]
    pub destination_path: String,
    #[serde(rename = "files_written")]
    pub files_written: i64,
    #[serde(rename = "total_bytes")]
    pub total_bytes: i64,
    #[serde(rename = "relative_paths")]
    pub relative_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skipped_relative_paths: Vec<String>,
    #[serde(rename = "success_count")]
    pub success_count: i64,
    #[serde(rename = "total_count")]
    pub total_count: i64,
    #[serde(rename = "failed_date_identifiers")]
    pub failed_date_identifiers: Vec<String>,
    /// Frozen admission evidence; capture completion never certifies full history.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history_observation: Option<healthmd_protocol::history::ExportHistoryObservation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history_sidecar: Option<HistoryFileSidecar>,
}

/// Digest-pinned operation metadata, additional to the generated health files.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryFileSidecar {
    pub relative_path: String,
    pub byte_count: i64,
    pub sha256: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FileExportReceipt {
    pub payload: FileReceiptPayload,
    pub response_path: PathBuf,
    pub response_byte_count: i64,
    pub response_sha256: String,
}

/// Source-neutral capability wrapper around the hardened generated-file commit engine.
pub struct GeneratedDestination {
    root: PathBuf,
    identity: DestinationIdentity,
    private_storage_root: Option<PathBuf>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GeneratedStage {
    pub before_sha256: Option<String>,
    pub after_sha256: String,
}

#[cfg(all(test, unix))]
pub(crate) struct SyntheticAndroidStage {
    pub existing: Option<Vec<u8>>,
    pub source: Vec<u8>,
    pub bytes: i64,
    pub sha256: String,
}

#[cfg(all(test, unix))]
tokio::task_local! {
    pub(crate) static SYNTHETIC_ANDROID_STAGE:
        (PathBuf, std::cell::RefCell<Option<SyntheticAndroidStage>>);
    pub(crate) static SYNTHETIC_SCOPED_NOTE_PLAN:
        (PathBuf, std::cell::RefCell<Option<serde_json::Value>>);
}

/// A missing existing-only note is a real disposition, never an empty staged file.
/// Callers must freeze this decision in their durable job before continuing.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GeneratedNoteStage {
    SkippedMissing,
    Ready(GeneratedStage),
}

impl GeneratedDestination {
    /// Open and bind an existing absolute non-symlink destination directory.
    ///
    /// # Errors
    ///
    /// Returns an error when the destination is unsafe or inaccessible.
    pub fn open(path: &Path) -> Result<Self, ClientError> {
        let path_text = path
            .to_str()
            .ok_or_else(|| invalid("destination must be valid UTF-8"))?;
        let root = validated_root(path_text)?;
        let identity = destination_identity(&root)?;
        Ok(Self {
            root,
            identity,
            private_storage_root: None,
        })
    }

    #[must_use]
    pub(crate) fn with_private_storage_root(mut self, root: &Path) -> Self {
        self.private_storage_root = Some(root.to_owned());
        self
    }

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Opaque digest suitable for binding a mobile request to this destination.
    ///
    /// # Errors
    ///
    /// Returns an error only if the internal identity cannot be serialized.
    pub fn binding_sha256(&self) -> Result<String, ClientError> {
        canonical_json(&self.identity)
            .map(|bytes| sha256_hex(&bytes))
            .map_err(|_| invalid("destination identity encoding failed"))
    }

    #[cfg(test)]
    pub(crate) fn binding_identity_facts(&self) -> serde_json::Value {
        let identity = &self.identity;
        #[cfg(unix)]
        return serde_json::json!({
            "platform":"unix","canonicalPath":identity.canonical_path,
            "device":identity.device.to_string(),"inode":identity.inode.to_string(),
        });
        #[cfg(windows)]
        return serde_json::json!({
            "platform":"windows","canonicalPath":identity.canonical_path,
            "volumeSerialNumber":identity.volume_serial_number.map(|value| value.to_string()),
            "fileIndex":identity.file_index.map(|value| value.to_string()),
        });
    }

    /// Build the exact destination output in a private stage without mutating the destination.
    ///
    /// # Errors
    ///
    /// Returns an error for unsafe paths, changed destination identity, invalid Markdown, or I/O.
    pub fn prepare_stage(
        &self,
        relative_path: &str,
        source: &Path,
        stage: &Path,
        mode: healthmd_protocol::v2::FileWriteMode,
    ) -> Result<GeneratedStage, ClientError> {
        self.ensure_identity()?;
        #[cfg(all(test, unix))]
        migration_stage_root_race::after_identity_check();
        let relative = validate_generated_relative_path(relative_path)?;
        let root = Dir::open_ambient_dir(&self.root, ambient_authority()).map_err(storage_error)?;
        #[cfg(unix)]
        self.validate_open_root_identity(&root)?;
        #[cfg(all(test, unix))]
        migration_stage_root_race::after_open_root();
        let parent = open_existing_safe_parent(root, &relative)?;
        let (existing, before_sha256) = staged_preimage(parent.as_ref())?;
        build_stage(
            existing,
            source,
            stage,
            v2_write_mode(mode),
            b"\n\n",
            self.private_storage_root.as_deref(),
            None,
        )?;
        let (_, after_sha256) = inspect_file(stage)?;
        Ok(GeneratedStage {
            before_sha256,
            after_sha256,
        })
    }

    /// Build a private Android-parity stage using the single-newline append separator.
    /// A missing destination parent is left for installation.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::prepare_stage`].
    pub fn prepare_android_stage(
        &self,
        relative_path: &str,
        source: &Path,
        stage: &Path,
        mode: healthmd_protocol::v2::FileWriteMode,
    ) -> Result<GeneratedStage, ClientError> {
        self.ensure_identity()?;
        #[cfg(all(test, unix))]
        migration_stage_root_race::after_identity_check();
        let relative = validate_generated_relative_path(relative_path)?;
        let root = Dir::open_ambient_dir(&self.root, ambient_authority()).map_err(storage_error)?;
        #[cfg(unix)]
        self.validate_open_root_identity(&root)?;
        #[cfg(all(test, unix))]
        migration_stage_root_race::after_open_root();
        let parent = open_existing_safe_parent(root, &relative)?;
        let (existing, before_sha256) = staged_preimage(parent.as_ref())?;
        build_stage(
            existing,
            source,
            stage,
            v2_write_mode(mode),
            b"\n",
            self.private_storage_root.as_deref(),
            None,
        )?;
        let stage_digest = inspect_file(stage)?;
        #[cfg(all(test, unix))]
        let _ = SYNTHETIC_ANDROID_STAGE.try_with(|(expected_stage, observation)| {
            if stage != expected_stage {
                return;
            }
            const MAX_FIXTURE_BYTES: u64 = 128 * 1024;
            let existing = existing
                .filter(|_| mode != healthmd_protocol::v2::FileWriteMode::Overwrite)
                .map(|(parent, name)| {
                    let mut bytes = Vec::new();
                    open_regular_cap_file(parent, name)
                        .unwrap()
                        .take(MAX_FIXTURE_BYTES + 1)
                        .read_to_end(&mut bytes)
                        .unwrap();
                    assert!(u64::try_from(bytes.len()).unwrap() <= MAX_FIXTURE_BYTES);
                    assert_eq!(Some(sha256_hex(&bytes)), before_sha256);
                    bytes
                });
            let source = read_bounded(
                source,
                MAX_FIXTURE_BYTES,
                "synthetic stage source too large",
            )
            .unwrap();
            let previous = observation.replace(Some(SyntheticAndroidStage {
                existing,
                source,
                bytes: stage_digest.0,
                sha256: stage_digest.1.clone(),
            }));
            assert!(previous.is_none(), "native stage was built twice");
        });
        Ok(GeneratedStage {
            before_sha256,
            after_sha256: stage_digest.1,
        })
    }

    /// Prepare a policy-bound note or skip a missing existing-only destination.
    /// Preparation preserves missing destination parents even for a creatable note.
    /// No destination directory or private stage is created for a skipped note.
    /// The owning receiver must validate the negotiated version and accepted job
    /// authority, then persist this disposition before installing any ready stage.
    ///
    /// # Errors
    /// Rejects unsafe paths, invalid capture/policy authority, changed roots,
    /// complete-export destinations, oversized notes and IO failures.
    pub fn prepare_scoped_note_stage(
        &self,
        relative_path: &str,
        source: &Path,
        stage: &Path,
        policy: &ScopedDailyNotePolicy,
    ) -> Result<GeneratedNoteStage, ClientError> {
        self.ensure_identity()?;
        let relative = validate_generated_relative_path(relative_path)?;
        let patch = String::from_utf8(read_bounded(
            source,
            MAXIMUM_SCOPED_NOTE_BYTES,
            "scoped note exceeds the merge limit",
        )?)
        .map_err(|_| invalid("scoped note is not UTF-8"))?;
        markdown::merge_personal_note_for_policy("", &patch, policy).map_err(invalid)?;
        #[cfg(all(test, unix))]
        migration_scoped_note_root_binding::before_first_open();
        let root = Dir::open_ambient_dir(&self.root, ambient_authority()).map_err(storage_error)?;
        #[cfg(unix)]
        self.validate_open_root_identity(&root)?;
        #[cfg(all(test, unix))]
        migration_scoped_note_root_binding::after_first_open();
        let mut parent = open_existing_safe_parent(root, &relative)?;
        if parent.is_none() {
            if !policy.create_if_missing {
                return Ok(GeneratedNoteStage::SkippedMissing);
            }
            #[cfg(all(test, unix))]
            migration_scoped_note_root_binding::before_second_open();
            let root =
                Dir::open_ambient_dir(&self.root, ambient_authority()).map_err(storage_error)?;
            #[cfg(unix)]
            self.validate_open_root_identity(&root)?;
            #[cfg(all(test, unix))]
            migration_scoped_note_root_binding::after_second_open();
            parent = open_existing_safe_parent(root, &relative)?;
        }
        let (existing, before_sha256) = staged_preimage(parent.as_ref())?;
        if existing.is_none() && !policy.create_if_missing {
            return Ok(GeneratedNoteStage::SkippedMissing);
        }
        build_stage(
            existing,
            source,
            stage,
            FileWriteMode::MergeMarkdownPreservingPreamble,
            b"\n\n",
            self.private_storage_root.as_deref(),
            Some(policy),
        )?;
        let (_, after_sha256) = inspect_file(stage)?;
        Ok(GeneratedNoteStage::Ready(GeneratedStage {
            before_sha256,
            after_sha256,
        }))
    }

    /// Install a prepared stage iff the destination still has the expected digest.
    ///
    /// # Errors
    ///
    /// Returns an error when the destination identity/content changed or atomic install fails.
    pub fn install_stage(
        &self,
        relative_path: &str,
        stage: &Path,
        expected_before: Option<&str>,
        expected_after: &str,
    ) -> Result<(), ClientError> {
        self.ensure_identity()?;
        #[cfg(all(test, unix))]
        migration_root_write_race::after_identity_check();
        let relative = validate_generated_relative_path(relative_path)?;
        let root = Dir::open_ambient_dir(&self.root, ambient_authority()).map_err(storage_error)?;
        #[cfg(unix)]
        self.validate_open_root_identity(&root)?;
        #[cfg(all(test, unix))]
        migration_root_write_race::after_open_root();
        let (parent, name) = open_safe_parent(root, &relative)?;
        if digest_cap_file(&parent, &name)?.as_deref() == Some(expected_after) {
            return Ok(());
        }
        install_stage(
            &parent,
            &name,
            stage,
            expected_before,
            expected_after,
            &self.root.join(&relative),
            self.private_storage_root.as_deref(),
        )?;
        if digest_cap_file(&parent, &name)?.as_deref() != Some(expected_after) {
            return Err(invalid("destination digest failed after commit"));
        }
        Ok(())
    }

    /// Validate destination-dependent stage amplification before accepting transfer partitions.
    ///
    /// Append and Markdown merge are admitted only when the existing destination is no larger than
    /// the incoming artifact, keeping all private input, assembly, and stage copies inside the
    /// four-copy lifecycle reservation.
    ///
    /// # Errors
    ///
    /// Returns an error for an unsafe path, changed destination, or excessive stage amplification.
    pub(crate) fn validate_stage_admission(
        &self,
        relative_path: &str,
        source_bytes: u64,
        mode: FileWriteMode,
        append_separator_bytes: u64,
    ) -> Result<(), ClientError> {
        let existing = (|| {
            self.ensure_identity()?;
            ensure_job_bytes(source_bytes)?;
            let relative = validate_generated_relative_path(relative_path)?;
            let root =
                Dir::open_ambient_dir(&self.root, ambient_authority()).map_err(storage_error)?;
            let Some((parent, name)) = open_existing_safe_parent(root, &relative)? else {
                return Ok(None);
            };
            Ok(Some(existing_cap_file_size(&parent, &name)?.unwrap_or(0)))
        })();
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_file_admission_shadow::observe_stage(&existing);
        let Some(existing_bytes) = existing? else {
            return Ok(());
        };
        validate_fresh_stage_bytes(source_bytes, existing_bytes, mode, append_separator_bytes)
    }

    /// Read the current exact digest for idempotent commit recovery.
    ///
    /// # Errors
    ///
    /// Returns an error for changed identity, unsafe paths, or non-regular files.
    pub fn current_digest(&self, relative_path: &str) -> Result<Option<String>, ClientError> {
        self.ensure_identity()?;
        #[cfg(all(test, unix))]
        migration_root_race::after_identity_check();
        let relative = validate_generated_relative_path(relative_path)?;
        let root = Dir::open_ambient_dir(&self.root, ambient_authority()).map_err(storage_error)?;
        #[cfg(unix)]
        self.validate_open_root_identity(&root)?;
        let Some((parent, name)) = open_existing_safe_parent(root, &relative)? else {
            return Ok(None);
        };
        digest_cap_file(&parent, &name)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn scoped_note_stage_comparison(
        &self,
        relative_path: &str,
        patch: &str,
        policy: &ScopedDailyNotePolicy,
        before_sha256: Option<&str>,
    ) -> Result<(String, serde_json::Value), ClientError> {
        let existing = if let Some(expected) = before_sha256 {
            self.ensure_identity()?;
            let relative = validate_generated_relative_path(relative_path)?;
            let root =
                Dir::open_ambient_dir(&self.root, ambient_authority()).map_err(storage_error)?;
            #[cfg(unix)]
            self.validate_open_root_identity(&root)?;
            let (parent, name) = open_existing_safe_parent(root, &relative)?
                .ok_or_else(|| invalid("generated destination changed before commit"))?;
            let mut bytes = Vec::new();
            open_regular_cap_file(&parent, &name)?
                .take(MAXIMUM_SCOPED_NOTE_BYTES + 1)
                .read_to_end(&mut bytes)
                .map_err(storage_error)?;
            if u64::try_from(bytes.len()).unwrap_or(u64::MAX) > MAXIMUM_SCOPED_NOTE_BYTES {
                return Err(invalid("scoped note exceeds the merge limit"));
            }
            if sha256_hex(&bytes) != expected {
                return Err(invalid("generated destination changed before commit"));
            }
            String::from_utf8(bytes).map_err(|_| invalid("existing Markdown is not UTF-8"))?
        } else {
            String::new()
        };
        markdown::merge_personal_note_with_conformance_plan(&existing, patch, policy)
            .map_err(invalid)
    }

    // Identity must describe the exact open capability used below, not an earlier path lookup.
    #[cfg(unix)]
    fn validate_open_root_identity(&self, root: &Dir) -> Result<(), ClientError> {
        use std::os::unix::fs::MetadataExt as _;

        let metadata = root
            .try_clone()
            .map_err(storage_error)?
            .into_std_file()
            .metadata()
            .map_err(storage_error)?;
        if !metadata.is_dir()
            || metadata.dev() != self.identity.device
            || metadata.ino() != self.identity.inode
        {
            return Err(invalid("destination identity changed"));
        }
        Ok(())
    }

    fn ensure_identity(&self) -> Result<(), ClientError> {
        if destination_identity(&validated_root(
            self.root
                .to_str()
                .ok_or_else(|| invalid("destination must be valid UTF-8"))?,
        )?)? != self.identity
        {
            return Err(invalid("destination identity changed"));
        }
        Ok(())
    }
}

pub(crate) const fn v2_write_mode(mode: healthmd_protocol::v2::FileWriteMode) -> FileWriteMode {
    match mode {
        healthmd_protocol::v2::FileWriteMode::Overwrite => FileWriteMode::Overwrite,
        healthmd_protocol::v2::FileWriteMode::Append => FileWriteMode::Append,
        healthmd_protocol::v2::FileWriteMode::MergeMarkdown => FileWriteMode::MergeMarkdown,
        healthmd_protocol::v2::FileWriteMode::MergeMarkdownPreservingPreamble => {
            FileWriteMode::MergeMarkdownPreservingPreamble
        }
    }
}

pub struct FileReceiver {
    scoped_daily_note_version: Option<i32>,
    layout: StorageLayout,
    jobs: JobStore,
    journal: Option<FileJournal>,
    pending: Option<PendingPartition>,
}

impl FileReceiver {
    #[must_use]
    pub const fn new(layout: StorageLayout, jobs: JobStore) -> Self {
        Self {
            scoped_daily_note_version: None,
            layout,
            jobs,
            journal: None,
            pending: None,
        }
    }

    /// Configure bilateral note support from the authenticated connection.
    /// New jobs freeze this version; existing jobs retain their original semantics.
    ///
    /// # Errors
    /// Rejects unknown versions and changes after preparing a job.
    pub fn configure_scoped_daily_notes(
        &mut self,
        version: Option<i32>,
    ) -> Result<(), ClientError> {
        if !matches!(version, None | Some(1)) || self.journal.is_some() {
            return Err(invalid(
                "scoped note negotiation is unsupported or already frozen",
            ));
        }
        self.scoped_daily_note_version = version;
        Ok(())
    }

    /// Create or reopen an immutable direct generated-file transfer.
    ///
    /// # Errors
    ///
    /// Returns an error for changed request/session/destination or inaccessible storage.
    pub fn prepare(
        &mut self,
        request: ExportRequest,
        accepted: ExportAccepted,
        session: TransferSession,
    ) -> Result<(), ClientError> {
        let destination = request
            .destination
            .as_ref()
            .ok_or_else(|| invalid("file request has no destination"))?;
        validate_file_session(&request, &accepted, &session)?;
        let root = validated_root(&destination.root_path)?;
        let identity = destination_identity(&root)?;
        let directory = self.session_directory(request.job_id.0)?;
        let path = directory.join("file-journal.json");
        let expected_version = journal_version(&accepted)
            + if self.scoped_daily_note_version.is_some() {
                2
            } else {
                0
            };
        let journal = if path.exists() {
            let mut persisted = load_journal(&path)?;
            if (persisted.scoped_daily_note_version.is_some()
                && persisted.scoped_daily_note_version != self.scoped_daily_note_version)
                || persisted.request != request
                || persisted.session != session
                || persisted.destination_identity != identity
                || persisted.accepted.peer_binding != accepted.peer_binding
                || persisted.accepted.history_observation != accepted.history_observation
                || persisted.accepted.resolved_date_identifiers
                    != accepted.resolved_date_identifiers
                || persisted.accepted.source_device_name != accepted.source_device_name
                || persisted.accepted.source_time_zone_identifier
                    != accepted.source_time_zone_identifier
                || persisted.accepted.resolved_canonical_selection
                    != accepted.resolved_canonical_selection
            {
                return Err(invalid("durable file session changed"));
            }
            validate_persisted_limits(&persisted)?;
            let expected_version = journal_version(&accepted)
                + if persisted.scoped_daily_note_version.is_some() {
                    2
                } else {
                    0
                };
            if persisted.version != expected_version {
                persisted.version = expected_version;
                save_journal(&self.layout, &persisted)?;
            }
            persisted
        } else {
            let journal = FileJournal {
                version: expected_version,
                scoped_daily_note_version: self.scoped_daily_note_version,
                skipped_notes: BTreeSet::new(),
                request,
                accepted,
                session,
                destination_identity: identity,
                manifests: BTreeMap::new(),
                committed_partitions: Vec::new(),
                commit_plans: BTreeMap::new(),
                outcome: None,
                updated_at: Utc::now(),
            };
            save_journal(&self.layout, &journal)?;
            journal
        };
        validate_persisted_limits(&journal)?;
        let _ = fs::remove_file(directory.join("file-pending.partition"));
        self.pending = None;
        self.journal = Some(journal.clone());
        let mut record = self.jobs.load(journal.request.job_id.0)?;
        record.state = JobState::Preparing;
        record.updated_at = Utc::now();
        record.peer_binding = Some(journal.session.peer_binding.clone());
        record.session_id = Some(journal.session.session_id);
        record.request_fingerprint = Some(journal.session.request_fingerprint.clone());
        record.total_days = Some(
            i64::try_from(journal.accepted.resolved_date_identifiers.len())
                .map_err(|_| invalid("too many dates"))?,
        );
        record.message = Some("iPhone accepted the direct file export.".into());
        self.jobs.save(&record)
    }

    /// Durably store an immutable safe file manifest.
    ///
    /// # Errors
    ///
    /// Returns an error for unsafe paths, bad digest/count, changed manifest, or storage failure.
    pub fn store_manifest(&mut self, manifest: FileManifest) -> Result<(), ClientError> {
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_file_admission_shadow::begin(
            || file_manifest_projection(&manifest),
            || {
                self.journal
                    .as_ref()
                    .map(|saved| file_admission_journal_projection(saved, manifest.file_id))
            },
        );
        validate_generated_relative_path(&manifest.relative_path)?;
        if manifest.byte_count < 0 || !is_sha256(&manifest.sha256) {
            return Err(invalid("file manifest is invalid"));
        }
        let journal = self
            .journal
            .as_mut()
            .ok_or_else(|| invalid("file receiver is not prepared"))?;
        validate_note_manifest(&manifest, journal)?;
        if (journal.accepted.history_observation.is_some()
            && generated_paths_conflict(&manifest.relative_path, HISTORY_SIDECAR_DIRECTORY))
            || manifest.job_id != journal.request.job_id
            || journal
                .manifests
                .get(&manifest.file_id)
                .is_some_and(|saved| saved != &manifest)
            || journal.manifests.values().any(|saved| {
                saved.file_id != manifest.file_id
                    && generated_paths_conflict(&saved.relative_path, &manifest.relative_path)
            })
            || (!journal.manifests.contains_key(&manifest.file_id)
                && journal.manifests.len() >= MAXIMUM_GENERATED_FILES_PER_JOB)
        {
            return Err(invalid("file manifest changed or exceeds receiver limits"));
        }
        let other_bytes = journal
            .manifests
            .iter()
            .filter(|(file_id, _)| **file_id != manifest.file_id)
            .try_fold(0_u64, |total, (_, saved)| {
                total
                    .checked_add(
                        u64::try_from(saved.byte_count)
                            .map_err(|_| invalid("file manifest byte count is invalid"))?,
                    )
                    .ok_or_else(|| invalid("file manifest byte total overflow"))
            })?;
        let manifest_bytes = u64::try_from(manifest.byte_count)
            .map_err(|_| invalid("file manifest byte count is invalid"))?;
        ensure_job_bytes(
            other_bytes
                .checked_add(manifest_bytes)
                .ok_or_else(|| invalid("file manifest byte total overflow"))?,
        )?;
        let binding = journal
            .request
            .destination
            .as_ref()
            .ok_or_else(|| invalid("generated-file destination binding is missing"))?;
        let destination = GeneratedDestination::open(Path::new(&binding.root_path));
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_file_admission_shadow::observe_root(
            &destination
                .as_ref()
                .map(|candidate| candidate.identity == journal.destination_identity),
        );
        let destination = destination?.with_private_storage_root(&self.layout.root);
        if journal.commit_plans.contains_key(&manifest.file_id)
            || journal.skipped_notes.contains(&manifest.file_id)
        {
            if destination.identity != journal.destination_identity {
                return Err(invalid("destination root identity changed"));
            }
            // Finalization validates a retained stage against its original and installed digests.
            #[cfg(any(
                all(unix, any(test, feature = "private-android-typescript")),
                all(test, windows, target_arch = "x86_64")
            ))]
            crate::direct::v1_file_admission_shadow::decision("replay");
            return Ok(());
        }
        destination.validate_stage_admission(
            &manifest.relative_path,
            manifest_bytes,
            manifest.write_mode,
            2,
        )?;
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_file_admission_shadow::decision("store");
        journal.manifests.insert(manifest.file_id, manifest);
        journal.updated_at = Utc::now();
        save_journal(&self.layout, journal)
    }

    /// Decide whether an exact file partition is needed or already committed.
    ///
    /// # Errors
    ///
    /// Returns an error for changed/out-of-order/invalid descriptors or storage failure.
    pub fn disposition(&mut self, open: TransferOpen) -> Result<TransferDisposition, ClientError> {
        let layout = self.layout.clone();
        let journal = self
            .journal
            .as_mut()
            .ok_or_else(|| invalid("file receiver is not prepared"))?;
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        if crate::direct::v1_partition_shadow::active() {
            let manifest = open.partition.item_segment.as_ref().and_then(|segment| {
                Uuid::parse_str(&segment.item_id).ok().and_then(|id| {
                    journal
                        .manifests
                        .get(&SwiftUuid(id))
                        .map(|manifest| (id.to_string(), manifest.byte_count, true))
                })
            });
            crate::direct::v1_partition_shadow::observe_open(
                "file",
                &open,
                &journal.session,
                &journal.committed_partitions,
                manifest,
            );
        }
        validate_open(&open, journal)?;
        let descriptor = open.partition;
        let index =
            usize::try_from(descriptor.index).map_err(|_| invalid("negative partition index"))?;
        if index < journal.committed_partitions.len() {
            if journal.committed_partitions[index] != descriptor {
                return Err(invalid("committed file partition changed"));
            }
            let durable = partition_matches(
                &partition_path(&self.layout, open.session.job_id.0, descriptor.index)?,
                &descriptor,
            );
            #[cfg(any(
                all(unix, any(test, feature = "private-android-typescript")),
                all(test, windows, target_arch = "x86_64")
            ))]
            crate::direct::v1_partition_shadow::observe_integrity(&durable);
            if durable? {
                return Ok(TransferDisposition {
                    session_id: open.session.session_id,
                    job_id: open.session.job_id,
                    partition_index: descriptor.index,
                    partition_sha256: descriptor.sha256,
                    disposition: TransferDispositionKind::AlreadyCommitted,
                    message: Some(
                        "Partition already committed by the durable CLI receiver.".into(),
                    ),
                });
            }
            let stale: Vec<_> = journal.committed_partitions.drain(index..).collect();
            for partition in stale {
                remove_if_present(&partition_path(
                    &self.layout,
                    open.session.job_id.0,
                    partition.index,
                )?)?;
            }
            journal.updated_at = Utc::now();
            save_journal(&self.layout, journal)?;
            #[cfg(any(
                all(unix, any(test, feature = "private-android-typescript")),
                all(test, windows, target_arch = "x86_64")
            ))]
            crate::direct::v1_partition_shadow::observe_rewind(index);
        }
        if index != journal.committed_partitions.len() {
            return Err(invalid("file partition arrived out of order"));
        }
        let directory = session_directory(&layout, open.session.job_id.0)?;
        let committed_bytes =
            journal
                .committed_partitions
                .iter()
                .try_fold(0_u64, |total, partition| {
                    total
                        .checked_add(
                            u64::try_from(partition.byte_count)
                                .map_err(|_| invalid("partition byte count is invalid"))?,
                        )
                        .ok_or_else(|| invalid("partition byte total overflow"))
                })?;
        let storage_reservation = reserve_partition_capacity(
            &layout.root,
            &directory,
            committed_bytes,
            u64::try_from(descriptor.byte_count)
                .map_err(|_| invalid("partition byte count is invalid"))?,
        )?;
        let path = directory.join("file-pending.partition");
        let file = private_file(&path)?;
        file.set_len(0).map_err(storage_error)?;
        file.sync_all().map_err(storage_error)?;
        self.pending = Some(PendingPartition {
            descriptor: descriptor.clone(),
            path,
            next_sequence: 1,
            received_bytes: 0,
            _storage_reservation: storage_reservation,
        });
        Ok(TransferDisposition {
            session_id: open.session.session_id,
            job_id: open.session.job_id,
            partition_index: descriptor.index,
            partition_sha256: descriptor.sha256,
            disposition: TransferDispositionKind::Needed,
            message: None,
        })
    }

    #[cfg(any(
        all(unix, any(test, feature = "private-android-typescript")),
        all(test, windows, target_arch = "x86_64")
    ))]
    fn progress_snapshot(&self) -> Option<serde_json::Value> {
        let journal = self.journal.as_ref()?;
        let pending = self.pending.as_ref()?;
        Some(crate::direct::v1_partition_progress_shadow::pending(
            &journal.session,
            &pending.descriptor,
            pending.next_sequence,
            pending.received_bytes,
        ))
    }

    /// Append and fsync one authenticated binary file chunk.
    ///
    /// # Errors
    ///
    /// Returns an error for sequence/ID/digest/size mismatch or storage failure.
    pub fn receive_chunk(
        &mut self,
        chunk: TransferChunk,
    ) -> Result<TransferChunkAcknowledgement, ClientError> {
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_partition_progress_shadow::observe_chunk(
            "file",
            || self.progress_snapshot(),
            &chunk,
        );
        let pending = self
            .pending
            .as_mut()
            .ok_or_else(|| invalid("no file partition is open"))?;
        let count = i64::try_from(chunk.data.len()).map_err(|_| invalid("chunk too large"))?;
        if chunk.transfer_id != pending.descriptor.transfer_id
            || chunk.sequence != pending.next_sequence
            || chunk.data.len() > TRANSFER_FRAME_BYTES
            || sha256_hex(&chunk.data) != chunk.sha256
            || pending.received_bytes + count > pending.descriptor.byte_count
        {
            return Err(invalid("file chunk failed validation"));
        }
        let mut output = fs::OpenOptions::new()
            .append(true)
            .open(&pending.path)
            .map_err(storage_error)?;
        output.write_all(&chunk.data).map_err(storage_error)?;
        output.sync_data().map_err(storage_error)?;
        pending.next_sequence += 1;
        pending.received_bytes += count;
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_partition_progress_shadow::observe_append(
            pending.next_sequence,
            pending.received_bytes,
            &chunk.data,
        );
        Ok(TransferChunkAcknowledgement {
            transfer_id: chunk.transfer_id,
            sequence: chunk.sequence,
            accepted: true,
            sha256: chunk.sha256,
            message: None,
        })
    }

    /// Verify and commit one complete file partition to the durable spool.
    ///
    /// # Errors
    ///
    /// Returns an error for completion/count/digest mismatch or storage failure.
    pub fn commit_partition(
        &mut self,
        complete: TransferPartitionComplete,
    ) -> Result<TransferPartitionAcknowledgement, ClientError> {
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_partition_progress_shadow::observe_complete(
            "file",
            || self.progress_snapshot(),
            &complete,
        );
        let mut journal = self
            .journal
            .take()
            .ok_or_else(|| invalid("file receiver is not prepared"))?;
        let pending = self
            .pending
            .take()
            .ok_or_else(|| invalid("no file partition is open"))?;
        if complete.session_id != journal.session.session_id
            || complete.job_id != journal.request.job_id
            || complete.partition_index != pending.descriptor.index
            || complete.transfer_id != pending.descriptor.transfer_id
            || complete.partition_sha256 != pending.descriptor.sha256
            || pending.next_sequence - 1 != pending.descriptor.chunk_count
            || pending.received_bytes != pending.descriptor.byte_count
        {
            self.journal = Some(journal);
            self.pending = Some(pending);
            return Err(invalid("file partition completion mismatch"));
        }
        let inspected = inspect_file(&pending.path);
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_partition_progress_shadow::observe_spool(&inspected);
        let (bytes, digest) = inspected?;
        if bytes != pending.descriptor.byte_count || digest != pending.descriptor.sha256 {
            self.journal = Some(journal);
            self.pending = Some(pending);
            return Err(invalid("file partition digest mismatch"));
        }
        let destination = partition_path(
            &self.layout,
            journal.request.job_id.0,
            pending.descriptor.index,
        )?;
        let _ = fs::remove_file(&destination);
        fs::rename(&pending.path, &destination).map_err(storage_error)?;
        journal
            .committed_partitions
            .push(pending.descriptor.clone());
        journal.updated_at = Utc::now();
        save_journal(&self.layout, &journal)?;
        let mut record = self.jobs.load(journal.request.job_id.0)?;
        record.state = JobState::Transferring;
        record.updated_at = Utc::now();
        record.committed_partitions = i64::try_from(journal.committed_partitions.len())
            .map_err(|_| invalid("too many partitions"))?;
        record.committed_bytes = checked_byte_total(
            journal
                .committed_partitions
                .iter()
                .map(|part| part.byte_count),
        )?;
        record.message = Some(format!(
            "Committed direct file partition {}.",
            pending.descriptor.index + 1
        ));
        self.jobs.save(&record)?;
        self.journal = Some(journal);
        Ok(TransferPartitionAcknowledgement {
            session_id: complete.session_id,
            job_id: complete.job_id,
            partition_index: complete.partition_index,
            transfer_id: complete.transfer_id,
            partition_sha256: complete.partition_sha256,
            accepted: true,
            message: None,
        })
    }

    /// Validate, transactionally commit generated files, and persist a receipt.
    ///
    /// # Errors
    ///
    /// Returns an error for incomplete corpus/finalization, destination mutation, unsafe paths,
    /// merge bounds, or storage failure.
    #[allow(clippy::too_many_lines)]
    pub fn finalize(
        &mut self,
        finalize: &TransferFinalize,
    ) -> Result<FileExportReceipt, ClientError> {
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_finalization_shadow::observe(finalize, || {
            self.journal.as_ref().map(|journal| {
                crate::direct::v1_finalization_shadow::journal(
                    &journal.session,
                    &journal.committed_partitions,
                    Some(&journal.accepted.resolved_date_identifiers),
                )
            })
        });
        let mut journal = self
            .journal
            .take()
            .ok_or_else(|| invalid("file receiver is not prepared"))?;
        let total_bytes = checked_byte_total(
            journal
                .committed_partitions
                .iter()
                .map(|part| part.byte_count),
        )?;
        ensure_job_bytes(
            u64::try_from(total_bytes)
                .map_err(|_| invalid("final transfer byte count is invalid"))?,
        )?;
        if finalize.session_id != journal.session.session_id
            || finalize.job_id != journal.request.job_id
            || finalize.request_fingerprint != journal.session.request_fingerprint
            || finalize.total_partitions
                != i64::try_from(journal.committed_partitions.len())
                    .map_err(|_| invalid("too many partitions"))?
            || finalize.total_bytes != total_bytes
            || finalize.final_partition_sha256
                != journal
                    .committed_partitions
                    .last()
                    .map(|part| part.sha256.clone())
        {
            self.journal = Some(journal);
            return Err(invalid("file finalization mismatch"));
        }
        if journal.accepted.history_observation.is_some()
            && journal
                .manifests
                .values()
                .any(|m| generated_paths_conflict(&m.relative_path, HISTORY_SIDECAR_DIRECTORY))
        {
            #[cfg(any(
                all(unix, any(test, feature = "private-android-typescript")),
                all(test, windows, target_arch = "x86_64")
            ))]
            crate::direct::v1_finalization_shadow::observe_history_conflict();
            return Err(invalid(
                "generated files conflict with operation history metadata",
            ));
        }
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_corpus_shadow::begin(|| {
            crate::direct::v1_corpus_shadow::corpus(
                "file",
                journal.manifests.iter().map(|(id, manifest)| {
                    (
                        id.0.to_string().to_uppercase(),
                        manifest.byte_count,
                        Some(manifest.sha256.clone()),
                    )
                }),
                &journal.committed_partitions,
            )
        });
        let inspected = validate_complete_corpus(&self.layout, &journal);
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_corpus_shadow::finish(&inspected, |_| Vec::new());
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_finalization_shadow::observe_inspection(&inspected);
        inspected?;
        let resolved_count = i64::try_from(journal.accepted.resolved_date_identifiers.len())
            .map_err(|_| invalid("too many accepted dates"))?;
        let outcome = finalize.outcome.clone().unwrap_or(ExportOutcome {
            status: "success".into(),
            success_count: resolved_count,
            total_count: resolved_count,
            failed_date_identifiers: Vec::new(),
        });
        let unique_failures: std::collections::BTreeSet<_> =
            outcome.failed_date_identifiers.iter().collect();
        if !matches!(outcome.status.as_str(), "success" | "partial_success")
            || outcome.success_count < 0
            || outcome.total_count != resolved_count
            || outcome.total_count < outcome.success_count
            || i64::try_from(outcome.failed_date_identifiers.len()).ok()
                != Some(outcome.total_count - outcome.success_count)
            || (outcome.status == "success"
                && (outcome.success_count != outcome.total_count
                    || !outcome.failed_date_identifiers.is_empty()))
            || (outcome.status == "partial_success" && outcome.success_count == outcome.total_count)
            || outcome.failed_date_identifiers.len() > MAXIMUM_DATES_PER_JOB
            || unique_failures.len() != outcome.failed_date_identifiers.len()
            || outcome
                .failed_date_identifiers
                .iter()
                .any(|date| !journal.accepted.resolved_date_identifiers.contains(date))
        {
            self.journal = Some(journal);
            return Err(invalid("file outcome is invalid"));
        }
        journal.outcome = Some(outcome.clone());
        let mut manifests: Vec<_> = journal.manifests.values().cloned().collect();
        manifests.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
        for manifest in &manifests {
            commit_file(&self.layout, manifest, &mut journal)?;
        }
        save_journal(&self.layout, &journal)?;
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_file_receipt_shadow::observe(|| file_receipt_projection(&journal));
        let receipt = make_receipt(&self.layout, &journal)?;
        let mut record = self.jobs.load(journal.request.job_id.0)?;
        record.state = JobState::AwaitingPeerAcknowledgement;
        record.updated_at = Utc::now();
        record.committed_partitions = finalize.total_partitions;
        record.committed_bytes = finalize.total_bytes;
        record.processed_days = outcome.success_count;
        record.total_days = Some(outcome.total_count);
        record.message =
            Some("Direct file receipt committed; awaiting iPhone acknowledgement.".into());
        record.response_artifact = Some(ResponseArtifact {
            relative_path: receipt
                .response_path
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or_else(|| invalid("receipt path is invalid"))?
                .into(),
            byte_count: receipt.response_byte_count,
            sha256: receipt.response_sha256.clone(),
            date_range_start: journal
                .accepted
                .resolved_date_identifiers
                .first()
                .cloned()
                .unwrap_or_default(),
            date_range_end: journal
                .accepted
                .resolved_date_identifiers
                .last()
                .cloned()
                .unwrap_or_default(),
            total_days: record.total_days.unwrap_or_default(),
            history_observation_sha256: history_observation_digest(&journal.accepted)?,
        });
        self.jobs.save(&record)?;
        self.journal = Some(journal);
        Ok(receipt)
    }

    /// Mark the committed file job complete after iPhone confirms the final acknowledgement.
    ///
    /// # Errors
    ///
    /// Returns an error when the job is not awaiting confirmation or cannot be saved.
    pub fn acknowledge_peer_completion(&self, job_id: Uuid) -> Result<(), ClientError> {
        let mut record = self.jobs.load(job_id)?;
        if record.state != JobState::AwaitingPeerAcknowledgement
            || record.response_artifact.is_none()
        {
            return Err(invalid("file job is not awaiting peer confirmation"));
        }
        record.state = JobState::Completed;
        record.updated_at = Utc::now();
        record.message = Some("Direct file export completed and acknowledged by iPhone.".into());
        self.jobs.save(&record)
    }

    /// Reopen and digest-validate a durable generated-file receipt.
    ///
    /// # Errors
    ///
    /// Returns an error when the job/receipt is absent, malformed, changed, or inaccessible.
    pub fn receipt(&self, job_id: Uuid) -> Result<FileExportReceipt, ClientError> {
        let record = self.jobs.load(job_id)?;
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_retained_result_shadow::begin("file", &record);
        let artifact = record
            .response_artifact
            .as_ref()
            .ok_or_else(|| invalid("file receipt is missing"))?;
        let path = self
            .layout
            .response_spools_dir()
            .join(job_id.to_string().to_lowercase())
            .join(&artifact.relative_path);
        let inspected = inspect_file(&path);
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_retained_result_shadow::observe(
            "inspectArtifact",
            &inspected,
            crate::direct::v1_retained_result_shadow::integrity,
        );
        let (bytes, digest) = inspected?;
        if bytes != artifact.byte_count || digest != artifact.sha256 {
            return Err(invalid("file receipt digest changed"));
        }
        let decoded = read_bounded(
            &path,
            MAXIMUM_DURABLE_JSON_BYTES,
            "file receipt exceeds the durable metadata limit",
        )
        .and_then(|data| {
            serde_json::from_slice(&data).map_err(|_| invalid("file receipt is malformed"))
        });
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_retained_result_shadow::observe(
            "readReceipt",
            &decoded,
            retained_receipt_facts,
        );
        let payload: FileReceiptPayload = decoded?;
        let loaded = (|| {
            let journal = load_journal(&self.session_directory(job_id)?.join("file-journal.json"))?;
            validate_persisted_limits(&journal)?;
            Ok(journal)
        })();
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_retained_result_shadow::observe(
            "readJournal",
            &loaded,
            retained_journal_facts,
        );
        let journal = loaded?;
        if journal.request != record.request
            || journal.request.job_id.0 != job_id
            || artifact.history_observation_sha256 != history_observation_digest(&journal.accepted)?
            || payload.job_id != journal.request.job_id
            || payload.skipped_relative_paths != skipped_note_paths(&journal)
            || payload.history_observation != journal.accepted.history_observation
            || payload.history_sidecar != expected_history_sidecar(&journal)?
        {
            return Err(invalid(
                "saved file observation does not match the immutable job receipt",
            ));
        }
        if let Some(sidecar) = &payload.history_sidecar {
            let private = path
                .parent()
                .ok_or_else(|| invalid("receipt directory is missing"))?
                .join("file-history-receipt.json");
            let inspected = inspect_file(&private);
            #[cfg(any(
                all(unix, any(test, feature = "private-android-typescript")),
                all(test, windows, target_arch = "x86_64")
            ))]
            crate::direct::v1_retained_result_shadow::observe(
                "inspectSidecar",
                &inspected,
                crate::direct::v1_retained_result_shadow::integrity,
            );
            let (sidecar_bytes, sidecar_hash) = inspected?;
            if sidecar_bytes != sidecar.byte_count || sidecar_hash != sidecar.sha256 {
                return Err(invalid("saved history sidecar changed"));
            }
        }
        Ok(FileExportReceipt {
            payload,
            response_path: path,
            response_byte_count: bytes,
            response_sha256: digest,
        })
    }

    #[must_use]
    pub fn final_acknowledgement(
        finalize: &TransferFinalize,
        receipt: &FileExportReceipt,
    ) -> TransferFinalAcknowledgement {
        TransferFinalAcknowledgement {
            session_id: finalize.session_id,
            job_id: finalize.job_id,
            accepted: true,
            total_partitions: finalize.total_partitions,
            total_bytes: finalize.total_bytes,
            final_partition_sha256: finalize.final_partition_sha256.clone(),
            response_byte_count: Some(receipt.response_byte_count),
            response_sha256: Some(receipt.response_sha256.clone()),
            message: Some(
                if receipt.payload.skipped_relative_paths.is_empty() {
                    "CLI committed generated files to the explicit destination."
                } else {
                    "CLI processed the export with skipped notes."
                }
                .into(),
            ),
        }
    }

    fn session_directory(&self, job_id: Uuid) -> Result<PathBuf, ClientError> {
        session_directory(&self.layout, job_id)
    }
}

pub(crate) fn validate_file_session(
    request: &ExportRequest,
    accepted: &ExportAccepted,
    session: &TransferSession,
) -> Result<(), ClientError> {
    let accepted_dates = &accepted.resolved_date_identifiers;
    if request.response_mode != ResponseMode::WriteFiles
        || request.raw_profile.is_some()
        || request.job_id != accepted.job_id
        || request.job_id != session.job_id
        || session.peer_binding != accepted.peer_binding
        || accepted
            .history_observation
            .as_ref()
            .is_some_and(|observation| !observation.matches(request, accepted, session))
        || accepted_dates.is_empty()
        || accepted_dates.len() > MAXIMUM_DATES_PER_JOB
        || accepted_dates.windows(2).any(|pair| pair[0] >= pair[1])
        || accepted_dates.iter().any(|date| !is_source_date(date))
        || !safe_peer_metadata(&accepted.source_device_name, 128)
        || !valid_time_zone(&accepted.source_time_zone_identifier)
        || request_fingerprint(request).map_err(|_| invalid("fingerprint failed"))?
            != session.request_fingerprint
    {
        return Err(invalid(
            "file request, acceptance, and session do not agree",
        ));
    }
    Ok(())
}

fn safe_peer_metadata(value: &str, maximum_bytes: usize) -> bool {
    !value.trim().is_empty() && value.len() <= maximum_bytes && !value.chars().any(char::is_control)
}

fn valid_time_zone(value: &str) -> bool {
    value.len() <= 64 && value.parse::<chrono_tz::Tz>().is_ok()
}

fn validate_note_manifest(
    manifest: &FileManifest,
    journal: &FileJournal,
) -> Result<(), ClientError> {
    let Some(policy) = &manifest.scoped_note_policy else {
        return if journal.scoped_daily_note_version.is_some()
            && manifest.write_mode == FileWriteMode::MergeMarkdownPreservingPreamble
        {
            Err(invalid("negotiated note manifest has no policy"))
        } else {
            Ok(())
        };
    };
    if journal.scoped_daily_note_version != Some(1)
        || !policy.is_valid()
        || !u64::try_from(manifest.byte_count)
            .is_ok_and(|bytes| bytes > 0 && bytes <= MAXIMUM_SCOPED_NOTE_BYTES)
        || manifest.write_mode != FileWriteMode::MergeMarkdownPreservingPreamble
        || !matches!(policy.record_profile.as_str(), "apple-v8" | "apple-v11")
        || !journal
            .accepted
            .resolved_date_identifiers
            .contains(&policy.owner_date)
        || policy.calendar_timezone != journal.accepted.source_time_zone_identifier
        || !manifest.relative_path.to_ascii_lowercase().ends_with(".md")
    {
        return Err(invalid(
            "scoped note policy does not match accepted authority",
        ));
    }
    if let healthmd_protocol::models::DateSelection::Exact(range) = &journal.request.date_selection
    {
        if !is_source_date(&range.start)
            || !is_source_date(&range.end)
            || policy.owner_date < range.start
            || policy.owner_date > range.end
        {
            return Err(invalid("scoped note owner date does not match request"));
        }
    }
    Ok(())
}

fn skipped_note_paths(journal: &FileJournal) -> Vec<String> {
    let mut paths: Vec<_> = journal
        .skipped_notes
        .iter()
        .filter_map(|id| journal.manifests.get(id).map(|m| m.relative_path.clone()))
        .collect();
    paths.sort();
    paths
}

fn validate_persisted_limits(journal: &FileJournal) -> Result<(), ClientError> {
    validate_journal_version(journal)?;
    if journal.manifests.len() > MAXIMUM_GENERATED_FILES_PER_JOB
        || journal.commit_plans.len() > journal.manifests.len()
        || u64::try_from(journal.committed_partitions.len()).unwrap_or(u64::MAX)
            > MAXIMUM_PARTITIONS_PER_JOB
    {
        return Err(invalid("durable file journal exceeds receiver limits"));
    }
    let manifests: Vec<_> = journal.manifests.iter().collect();
    for (index, (file_id, manifest)) in manifests.iter().enumerate() {
        if **file_id != manifest.file_id
            || manifest.job_id != journal.request.job_id
            || manifest.byte_count < 0
            || !is_sha256(&manifest.sha256)
        {
            return Err(invalid("durable file manifest is invalid"));
        }
        validate_note_manifest(manifest, journal)?;
        validate_generated_relative_path(&manifest.relative_path)?;
        if manifests.iter().skip(index + 1).any(|(_, other)| {
            generated_paths_conflict(&manifest.relative_path, &other.relative_path)
        }) {
            return Err(invalid("durable generated destinations collide"));
        }
    }
    for file_id in &journal.skipped_notes {
        let manifest = journal
            .manifests
            .get(file_id)
            .ok_or_else(|| invalid("skipped note has no manifest"))?;
        if journal.commit_plans.contains_key(file_id)
            || manifest
                .scoped_note_policy
                .as_ref()
                .is_none_or(|policy| policy.create_if_missing)
        {
            return Err(invalid("skipped note disposition is incompatible"));
        }
    }
    for (file_id, plan) in &journal.commit_plans {
        let manifest = journal
            .manifests
            .get(file_id)
            .ok_or_else(|| invalid("durable file commit plan has no manifest"))?;
        let expected_stage = format!("file-output-{}.stage", file_id.0.to_string().to_lowercase());
        if *file_id != plan.file_id
            || plan.destination_relative_path != manifest.relative_path
            || plan.staged_relative_path != expected_stage
            || plan
                .before_sha256
                .as_ref()
                .is_some_and(|digest| !is_sha256(digest))
            || !is_sha256(&plan.after_sha256)
        {
            return Err(invalid("durable file commit plan is invalid"));
        }
    }
    let manifest_bytes = journal
        .manifests
        .values()
        .try_fold(0_u64, |total, manifest| {
            total
                .checked_add(
                    u64::try_from(manifest.byte_count)
                        .map_err(|_| invalid("durable manifest byte count is invalid"))?,
                )
                .ok_or_else(|| invalid("durable manifest byte total overflow"))
        })?;
    let partition_bytes =
        journal
            .committed_partitions
            .iter()
            .try_fold(0_u64, |total, partition| {
                total
                    .checked_add(
                        u64::try_from(partition.byte_count)
                            .map_err(|_| invalid("durable partition byte count is invalid"))?,
                    )
                    .ok_or_else(|| invalid("durable partition byte total overflow"))
            })?;
    ensure_job_bytes(manifest_bytes)?;
    ensure_job_bytes(partition_bytes)
}

fn validate_open(open: &TransferOpen, journal: &FileJournal) -> Result<(), ClientError> {
    let descriptor = &open.partition;
    if descriptor.index < 0
        || u64::try_from(descriptor.index).unwrap_or(u64::MAX) >= MAXIMUM_PARTITIONS_PER_JOB
        || descriptor.byte_count < 0
        || descriptor.byte_count > 64 * 1_024 * 1_024
    {
        return Err(invalid("file partition descriptor exceeds receiver limits"));
    }
    let segment = descriptor
        .item_segment
        .as_ref()
        .ok_or_else(|| invalid("file partition has no segment"))?;
    let file_id =
        Uuid::parse_str(&segment.item_id).map_err(|_| invalid("file segment ID is invalid"))?;
    let manifest = journal
        .manifests
        .get(&SwiftUuid(file_id))
        .ok_or_else(|| invalid("file manifest is missing"))?;
    let expected_chunks = if descriptor.byte_count == 0 {
        0
    } else {
        (descriptor.byte_count + i64::try_from(TRANSFER_FRAME_BYTES).unwrap() - 1)
            / i64::try_from(TRANSFER_FRAME_BYTES).unwrap()
    };
    let expected_previous = journal
        .committed_partitions
        .last()
        .map(|part| part.sha256.as_str());
    let segment_end = segment.offset.checked_add(descriptor.byte_count);
    let valid = open.session == journal.session
        && descriptor.chunk_count == expected_chunks
        && is_sha256(&descriptor.sha256)
        && descriptor.source_dates == [segment.item_id.clone()]
        && manifest.byte_count == segment.item_byte_count
        && segment.offset >= 0
        && segment_end.is_some_and(|end| end <= segment.item_byte_count)
        && segment.is_final_segment == (segment_end == Some(segment.item_byte_count))
        && (usize::try_from(descriptor.index).ok() != Some(journal.committed_partitions.len())
            || descriptor.previous_sha256.as_deref() == expected_previous);
    if !valid {
        return Err(invalid("file partition descriptor is invalid"));
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn validate_synthetic_corpus(
    layout: &StorageLayout,
    journal: serde_json::Value,
) -> Result<BTreeMap<String, i64>, ClientError> {
    let journal = serde_json::from_value::<FileJournal>(journal).unwrap();
    validate_complete_corpus(layout, &journal).map(|()| BTreeMap::new())
}

fn validate_complete_corpus(
    layout: &StorageLayout,
    journal: &FileJournal,
) -> Result<(), ClientError> {
    let mut grouped: BTreeMap<SwiftUuid, Vec<&TransferPartition>> = BTreeMap::new();
    for descriptor in &journal.committed_partitions {
        let id = descriptor
            .item_segment
            .as_ref()
            .and_then(|segment| Uuid::parse_str(&segment.item_id).ok())
            .map(SwiftUuid)
            .ok_or_else(|| invalid("file partition item ID is invalid"))?;
        if !journal.manifests.contains_key(&id) {
            return Err(invalid("file partition has no manifest"));
        }
        grouped.entry(id).or_default().push(descriptor);
    }
    for manifest in journal.manifests.values() {
        let descriptors = grouped.get(&manifest.file_id).cloned().unwrap_or_default();
        if manifest.byte_count == 0 {
            if !descriptors.is_empty() || manifest.sha256 != sha256_hex(&[]) {
                return Err(invalid("empty file has invalid partitions"));
            }
            continue;
        }
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        if crate::direct::v1_corpus_shadow::active() {
            crate::direct::v1_corpus_shadow::open(
                &manifest.file_id.0.to_string().to_uppercase(),
                &Ok(()),
            );
        }
        let mut offset = 0_i64;
        let mut hasher = Sha256::new();
        for descriptor in &descriptors {
            let segment = descriptor.item_segment.as_ref().unwrap();
            if segment.offset != offset || segment.item_byte_count != manifest.byte_count {
                return Err(invalid("file segments are discontinuous"));
            }
            let appended = (|| {
                let mut input = File::open(partition_path(
                    layout,
                    journal.request.job_id.0,
                    descriptor.index,
                )?)
                .map_err(storage_error)?;
                io::copy(&mut input, &mut HashWriter(&mut hasher)).map_err(storage_error)
            })();
            #[cfg(any(
                all(unix, any(test, feature = "private-android-typescript")),
                all(test, windows, target_arch = "x86_64")
            ))]
            if descriptor.index >= 0 {
                crate::direct::v1_corpus_shadow::append(descriptor.index, &appended);
            }
            appended?;
            offset += descriptor.byte_count;
        }
        if offset != manifest.byte_count
            || descriptors
                .last()
                .and_then(|part| part.item_segment.as_ref())
                .is_none_or(|segment| !segment.is_final_segment)
        {
            return Err(invalid("file corpus digest is incomplete"));
        }
        let digest = hex(&hasher.finalize());
        #[cfg(any(
            all(unix, any(test, feature = "private-android-typescript")),
            all(test, windows, target_arch = "x86_64")
        ))]
        crate::direct::v1_corpus_shadow::digest(&Ok(&digest), |value| (*value).clone());
        if digest != manifest.sha256 {
            return Err(invalid("file corpus digest is incomplete"));
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RetainedCommitAction {
    AlreadyCommitted,
    RecordInstalled,
    InstallStage,
}

fn retained_commit_action(
    plan: &CommitPlan,
    current: Option<&str>,
    staged: Result<(i64, String), ClientError>,
) -> Result<RetainedCommitAction, ClientError> {
    let (staged_bytes, staged_digest) = staged?;
    ensure_job_bytes(
        u64::try_from(staged_bytes).map_err(|_| invalid("staged file byte count is invalid"))?,
    )?;
    if staged_digest != plan.after_sha256 {
        return Err(invalid("durable file commit stage digest changed"));
    }
    if current == Some(&plan.after_sha256) {
        return Ok(if plan.committed {
            RetainedCommitAction::AlreadyCommitted
        } else {
            RetainedCommitAction::RecordInstalled
        });
    }
    if current != plan.before_sha256.as_deref() {
        return Err(invalid("destination changed during file commit"));
    }
    Ok(RetainedCommitAction::InstallStage)
}

#[cfg(test)]
tokio::task_local! {
    pub(crate) static RETAINED_COMMIT_OBSERVATION: std::cell::RefCell<Option<serde_json::Value>>;
    pub(crate) static SYNTHETIC_V1_FILE_COMMIT_CUT: Uuid;
}

#[cfg(test)]
fn observe_retained_commit(project: impl FnOnce() -> serde_json::Value) {
    let _ = RETAINED_COMMIT_OBSERVATION.try_with(|observation| {
        assert!(observation.replace(Some(project())).is_none());
    });
}

#[allow(clippy::too_many_lines)]
fn commit_file(
    layout: &StorageLayout,
    manifest: &FileManifest,
    journal: &mut FileJournal,
) -> Result<(), ClientError> {
    let root_path = &journal
        .request
        .destination
        .as_ref()
        .ok_or_else(|| invalid("destination missing"))?
        .root_path;
    let root = validated_root(root_path)?;
    if destination_identity(&root)? != journal.destination_identity {
        return Err(invalid("destination root identity changed"));
    }
    if journal.skipped_notes.contains(&manifest.file_id) {
        #[cfg(test)]
        observe_retained_commit(|| json!({"disposition":"frozen_skip"}));
        return Ok(());
    }
    if let Some(policy) = &manifest.scoped_note_policy {
        if !journal.commit_plans.contains_key(&manifest.file_id) {
            let source = assemble_source(layout, journal, manifest)?;
            let stage_name = format!(
                "file-output-{}.stage",
                manifest.file_id.0.to_string().to_lowercase()
            );
            let stage = session_directory(layout, journal.request.job_id.0)?.join(&stage_name);
            let destination =
                GeneratedDestination::open(&root)?.with_private_storage_root(&layout.root);
            match destination.prepare_scoped_note_stage(
                &manifest.relative_path,
                &source,
                &stage,
                policy,
            )? {
                GeneratedNoteStage::SkippedMissing => {
                    journal.skipped_notes.insert(manifest.file_id);
                }
                GeneratedNoteStage::Ready(prepared) => {
                    journal.commit_plans.insert(
                        manifest.file_id,
                        CommitPlan {
                            file_id: manifest.file_id,
                            destination_relative_path: manifest.relative_path.clone(),
                            before_sha256: prepared.before_sha256,
                            after_sha256: prepared.after_sha256,
                            staged_relative_path: stage_name,
                            committed: false,
                        },
                    );
                }
            }
            journal.updated_at = Utc::now();
            save_journal(layout, journal)?;
            if journal.skipped_notes.contains(&manifest.file_id) {
                return Ok(());
            }
        }
    }
    let relative = validate_generated_relative_path(&manifest.relative_path)?;
    let capability = Dir::open_ambient_dir(&root, ambient_authority()).map_err(storage_error)?;
    let (parent, name) = if manifest
        .scoped_note_policy
        .as_ref()
        .is_some_and(|policy| !policy.create_if_missing)
    {
        open_existing_safe_parent(capability, &relative)?
            .ok_or_else(|| invalid("existing-only note destination changed before commit"))?
    } else {
        open_safe_parent(capability, &relative)?
    };
    let current = digest_cap_file(&parent, &name)?;
    if let Some(plan) = journal.commit_plans.get(&manifest.file_id).cloned() {
        let staged = session_directory(layout, journal.request.job_id.0)?.join(format!(
            "file-output-{}.stage",
            manifest.file_id.0.to_string().to_lowercase()
        ));
        let stage = inspect_file(&staged);
        #[cfg(test)]
        observe_retained_commit(|| {
            let stage = match &stage {
                Ok((bytes, digest)) => {
                    json!({"status":"verified","byteCount":bytes.to_string(),"sha256":digest})
                }
                Err(ClientError::Storage(_)) => json!({"status":"storage_error"}),
                Err(_) => json!({"status":"invalid_transfer"}),
            };
            json!({
                "disposition":"retained","beforeSha256":plan.before_sha256,
                "afterSha256":plan.after_sha256,"currentSha256":current,
                "committed":plan.committed,"stage":stage,
            })
        });
        match retained_commit_action(&plan, current.as_deref(), stage)? {
            RetainedCommitAction::AlreadyCommitted => return Ok(()),
            RetainedCommitAction::RecordInstalled => {
                let mut committed = plan;
                committed.committed = true;
                journal.commit_plans.insert(manifest.file_id, committed);
                save_journal(layout, journal)?;
                return Ok(());
            }
            RetainedCommitAction::InstallStage => {}
        }
        install_stage(
            &parent,
            &name,
            &staged,
            current.as_deref(),
            &plan.after_sha256,
            &root.join(&relative),
            Some(&layout.root),
        )?;
        if digest_cap_file(&parent, &name)?.as_deref() != Some(&plan.after_sha256) {
            return Err(invalid("destination digest failed after commit"));
        }
        let mut committed = plan;
        committed.committed = true;
        journal.commit_plans.insert(manifest.file_id, committed);
        save_journal(layout, journal)?;
        return Ok(());
    }

    let source = assemble_source(layout, journal, manifest)?;
    let stage_name = format!(
        "file-output-{}.stage",
        manifest.file_id.0.to_string().to_lowercase()
    );
    let stage = session_directory(layout, journal.request.job_id.0)?.join(&stage_name);
    build_stage(
        current.as_ref().map(|_| (&parent, name.as_path())),
        &source,
        &stage,
        manifest.write_mode,
        b"\n\n",
        Some(&layout.root),
        None,
    )?;
    let (_, after) = inspect_file(&stage)?;
    let plan = CommitPlan {
        file_id: manifest.file_id,
        destination_relative_path: manifest.relative_path.clone(),
        before_sha256: current.clone(),
        after_sha256: after.clone(),
        staged_relative_path: stage_name,
        committed: false,
    };
    journal.commit_plans.insert(manifest.file_id, plan.clone());
    journal.updated_at = Utc::now();
    save_journal(layout, journal)?;
    install_stage(
        &parent,
        &name,
        &stage,
        current.as_deref(),
        &after,
        &root.join(&relative),
        Some(&layout.root),
    )?;
    if digest_cap_file(&parent, &name)?.as_deref() != Some(&after) {
        return Err(invalid("destination digest failed after commit"));
    }
    #[cfg(test)]
    if SYNTHETIC_V1_FILE_COMMIT_CUT
        .try_with(|job| *job == journal.request.job_id.0)
        .unwrap_or(false)
    {
        return Err(ClientError::Connection(
            "synthetic interruption after generated file installation".into(),
        ));
    }
    let mut committed = plan;
    committed.committed = true;
    journal.commit_plans.insert(manifest.file_id, committed);
    journal.updated_at = Utc::now();
    save_journal(layout, journal)
}

fn staged_preimage(
    parent: Option<&(Dir, PathBuf)>,
) -> Result<(Option<(&Dir, &Path)>, Option<String>), ClientError> {
    let Some((parent, name)) = parent else {
        return Ok((None, None));
    };
    let digest = digest_cap_file(parent, name)?;
    Ok((digest.as_ref().map(|_| (parent, name.as_path())), digest))
}

#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn build_stage(
    existing: Option<(&Dir, &Path)>,
    source: &Path,
    stage: &Path,
    mode: FileWriteMode,
    append_separator: &[u8],
    private_storage_root: Option<&Path>,
    note_policy: Option<&ScopedDailyNotePolicy>,
) -> Result<(), ClientError> {
    if note_policy.is_some() && mode != FileWriteMode::MergeMarkdownPreservingPreamble {
        return Err(invalid("scoped note policy requires personal-note mode"));
    }
    let source_bytes = fs::metadata(source).map_err(storage_error)?.len();
    let existing_bytes =
        if let Some((parent, name)) = existing.filter(|_| mode != FileWriteMode::Overwrite) {
            open_regular_cap_file(parent, name)?
                .metadata()
                .map_err(storage_error)?
                .len()
        } else {
            0
        };
    if mode != FileWriteMode::Overwrite
        && mode != FileWriteMode::MergeMarkdownPreservingPreamble
        && existing_bytes > source_bytes
    {
        return Err(invalid(
            "existing destination exceeds bounded stage amplification",
        ));
    }
    let separator_bytes = if existing.is_some() && mode == FileWriteMode::Append {
        u64::try_from(append_separator.len()).unwrap_or(u64::MAX)
    } else {
        0
    };
    let stage_bytes = source_bytes
        .checked_add(existing_bytes)
        .and_then(|bytes| bytes.checked_add(separator_bytes))
        .and_then(|bytes| {
            bytes.checked_add(if mode == FileWriteMode::MergeMarkdownPreservingPreamble {
                1_024
            } else {
                0
            })
        })
        .ok_or_else(|| invalid("generated stage byte total overflow"))?;
    ensure_job_bytes(stage_bytes)?;
    let stage_parent = stage
        .parent()
        .ok_or_else(|| invalid("generated stage has no parent"))?;
    let _storage_reservation = if let Some(storage_root) = private_storage_root {
        Some(reserve_materialization_storage(
            storage_root,
            stage_parent,
            stage_bytes,
        )?)
    } else {
        ensure_available_space(stage_parent, stage_bytes)?;
        None
    };
    let mut output = private_file(stage)?;
    output.set_len(0).map_err(storage_error)?;
    match (mode, existing) {
        (FileWriteMode::Append, Some((parent, name))) => {
            let mut current = open_regular_cap_file(parent, name)?;
            io::copy(&mut current, &mut output).map_err(storage_error)?;
            output.write_all(append_separator).map_err(storage_error)?;
        }
        (FileWriteMode::MergeMarkdown, Some(_))
        | (FileWriteMode::MergeMarkdownPreservingPreamble, _) => {
            if fs::metadata(source).map_err(storage_error)?.len()
                > u64::try_from(MAXIMUM_MERGE_BYTES).unwrap()
            {
                return Err(invalid("Markdown merge exceeds 64 MiB"));
            }
            let source_bytes = fs::read(source).map_err(storage_error)?;
            let mut existing_bytes = Vec::new();
            if let Some((parent, name)) = existing {
                let current = open_regular_cap_file(parent, name)?;
                current
                    .take(u64::try_from(MAXIMUM_MERGE_BYTES + 1).unwrap())
                    .read_to_end(&mut existing_bytes)
                    .map_err(storage_error)?;
            }
            if i64::try_from(existing_bytes.len()).unwrap_or(i64::MAX) > MAXIMUM_MERGE_BYTES
                || i64::try_from(source_bytes.len()).unwrap_or(i64::MAX) > MAXIMUM_MERGE_BYTES
            {
                return Err(invalid("Markdown merge exceeds 64 MiB"));
            }
            let existing = String::from_utf8(existing_bytes)
                .map_err(|_| invalid("existing Markdown is not UTF-8"))?;
            let new = String::from_utf8(source_bytes)
                .map_err(|_| invalid("generated Markdown is not UTF-8"))?;
            let merged = if let Some(policy) = note_policy {
                render_scoped_note_stage(&existing, &new, policy, stage)?
            } else if mode == FileWriteMode::MergeMarkdownPreservingPreamble {
                markdown::merge_personal_note(&existing, &new).map_err(invalid)?
            } else {
                markdown::merge(&existing, &new, false)
            };
            if u64::try_from(merged.len()).unwrap_or(u64::MAX) > stage_bytes {
                return Err(invalid("Markdown merge exceeds its admitted stage size"));
            }
            output.write_all(merged.as_bytes()).map_err(storage_error)?;
            output.sync_all().map_err(storage_error)?;
            return Ok(());
        }
        _ => {}
    }
    let mut input = File::open(source).map_err(storage_error)?;
    io::copy(&mut input, &mut output).map_err(storage_error)?;
    output.sync_all().map_err(storage_error)
}

fn render_scoped_note_stage(
    existing: &str,
    incoming: &str,
    policy: &ScopedDailyNotePolicy,
    _stage: &Path,
) -> Result<String, ClientError> {
    #[cfg(all(test, unix))]
    if let Ok(Some(merged)) = SYNTHETIC_SCOPED_NOTE_PLAN.try_with(|(expected, observation)| {
        if _stage != expected {
            return None;
        }
        Some(
            markdown::merge_personal_note_with_conformance_plan(existing, incoming, policy)
                .map(|(output, plan)| {
                    assert!(observation.replace(Some(plan)).is_none());
                    output
                })
                .map_err(invalid),
        )
    }) {
        return merged;
    }
    markdown::merge_personal_note_for_policy(existing, incoming, policy).map_err(invalid)
}

fn install_stage(
    parent: &Dir,
    name: &Path,
    stage: &Path,
    expected_before: Option<&str>,
    expected_after: &str,
    destination_path: &Path,
    private_storage_root: Option<&Path>,
) -> Result<(), ClientError> {
    if digest_cap_file(parent, name)?.as_deref() != expected_before {
        return Err(invalid("destination changed before atomic install"));
    }
    let stage_bytes = fs::metadata(stage).map_err(storage_error)?.len();
    ensure_job_bytes(stage_bytes)?;
    let destination_parent = destination_path
        .parent()
        .ok_or_else(|| invalid("destination file has no parent"))?;
    let _output_reservation = if let Some(storage_root) = private_storage_root {
        Some(reserve_output_capacity(
            storage_root,
            destination_parent,
            stage_bytes,
        )?)
    } else {
        ensure_available_space(destination_parent, stage_bytes)?;
        None
    };

    #[cfg(windows)]
    {
        let destination_parent = destination_path
            .parent()
            .ok_or_else(|| invalid("destination file has no parent"))?;
        let mut temporary = NamedTempFile::new_in(destination_parent).map_err(storage_error)?;
        set_private_file(temporary.as_file())?;
        fs2::FileExt::allocate(temporary.as_file(), stage_bytes).map_err(storage_error)?;
        let mut input = File::open(stage).map_err(storage_error)?;
        io::copy(&mut input, &mut temporary).map_err(storage_error)?;
        temporary
            .as_file()
            .set_len(stage_bytes)
            .map_err(storage_error)?;
        temporary.as_file().sync_all().map_err(storage_error)?;
        if digest_seekable(temporary.as_file_mut())? != expected_after {
            return Err(invalid("staged destination digest changed"));
        }
        if digest_cap_file(parent, name)?.as_deref() != expected_before {
            return Err(invalid("destination changed during atomic install"));
        }
        if let Some(expected_before) = expected_before {
            replace_existing_windows(
                temporary,
                destination_path,
                expected_before,
                expected_after,
                parent,
                name,
            )?;
        } else {
            temporary
                .persist_noclobber(destination_path)
                .map_err(|error| storage_error(error.error))?;
        }
        sync_cap_directory(parent)
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let temporary_name = format!(".healthmd-{}.tmp", Uuid::new_v4());
        let mut options = OpenOptions::new();
        options.read(true).write(true).create_new(true);
        let mut temporary = parent
            .open_with(&temporary_name, &options)
            .map_err(storage_error)?
            .into_std();
        fs2::FileExt::allocate(&temporary, stage_bytes).map_err(storage_error)?;
        let mut input = File::open(stage).map_err(storage_error)?;
        io::copy(&mut input, &mut temporary).map_err(storage_error)?;
        temporary.set_len(stage_bytes).map_err(storage_error)?;
        temporary.sync_all().map_err(storage_error)?;
        if digest_seekable(&mut temporary)? != expected_after {
            let _ = parent.remove_file(&temporary_name);
            return Err(invalid("staged destination digest changed"));
        }
        if digest_cap_file(parent, name)?.as_deref() != expected_before {
            let _ = parent.remove_file(&temporary_name);
            return Err(invalid("destination changed during atomic install"));
        }
        if let Some(expected_before) = expected_before {
            exchange_existing_stage(parent, &temporary_name, name, expected_before)
        } else {
            renameat_with(
                parent,
                temporary_name.as_str(),
                parent,
                name,
                RenameFlags::NOREPLACE,
            )
            .map_err(rustix_storage_error)?;
            sync_cap_directory(parent)
        }
    }
}

#[cfg(windows)]
fn windows_verbatim_text(path: &Path) -> Result<String, ClientError> {
    let text = path
        .to_str()
        .ok_or_else(|| invalid("Windows destination path is not UTF-8"))?;
    if text.starts_with(r"\\?\") {
        Ok(text.into())
    } else if let Some(unc) = text.strip_prefix(r"\\") {
        Ok(format!(r"\\?\UNC\{unc}"))
    } else {
        Ok(format!(r"\\?\{text}"))
    }
}

#[cfg(windows)]
fn replace_existing_windows(
    temporary: NamedTempFile,
    destination: &Path,
    expected_before: &str,
    expected_after: &str,
    parent: &Dir,
    name: &Path,
) -> Result<(), ClientError> {
    let directory = destination
        .parent()
        .ok_or_else(|| invalid("destination file has no parent"))?;
    let backup = directory.join(format!(".healthmd-backup-{}.tmp", Uuid::new_v4()));
    let replacement = temporary.into_temp_path();
    let destination_text = windows_verbatim_text(destination)?;
    let replacement_text = windows_verbatim_text(&replacement)?;
    let backup_text = windows_verbatim_text(&backup)?;
    let flags = winsafe::co::REPLACEFILE::WRITE_THROUGH;
    winsafe::ReplaceFile(
        &destination_text,
        &replacement_text,
        Some(&backup_text),
        flags,
    )
    .map_err(|_| invalid("atomic Windows destination replacement failed"))?;

    let Ok((_, displaced_digest)) = inspect_file(&backup) else {
        return Err(invalid(
            "atomic Windows replacement could not validate the displaced file; backup retained",
        ));
    };
    if displaced_digest == expected_before {
        fs::remove_file(&backup).map_err(storage_error)?;
        return Ok(());
    }
    if digest_cap_file(parent, name)?.as_deref() != Some(expected_after) {
        return Err(invalid(
            "destination changed during Windows replacement; displaced backup retained",
        ));
    }

    let installed_backup = directory.join(format!(".healthmd-replaced-{}.tmp", Uuid::new_v4()));
    let installed_backup_text = windows_verbatim_text(&installed_backup)?;
    winsafe::ReplaceFile(
        &destination_text,
        &backup_text,
        Some(&installed_backup_text),
        flags,
    )
    .map_err(|_| {
        invalid("destination changed during Windows replacement; rollback backup retained")
    })?;
    fs::remove_file(&installed_backup).map_err(storage_error)?;
    if digest_cap_file(parent, name)?.as_deref() != Some(displaced_digest.as_str()) {
        return Err(invalid("Windows destination rollback integrity failed"));
    }
    Err(invalid(
        "destination changed during atomic Windows replacement",
    ))
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn exchange_existing_stage(
    parent: &Dir,
    temporary_name: &str,
    name: &Path,
    expected_before: &str,
) -> Result<(), ClientError> {
    renameat_with(parent, temporary_name, parent, name, RenameFlags::EXCHANGE)
        .map_err(rustix_storage_error)?;
    if digest_cap_file(parent, Path::new(temporary_name))?.as_deref() != Some(expected_before) {
        if renameat_with(parent, temporary_name, parent, name, RenameFlags::EXCHANGE).is_err() {
            return Err(invalid(
                "destination changed during atomic exchange; displaced file was retained",
            ));
        }
        parent.remove_file(temporary_name).map_err(storage_error)?;
        sync_cap_directory(parent)?;
        return Err(invalid("destination changed during atomic exchange"));
    }
    parent.remove_file(temporary_name).map_err(storage_error)?;
    sync_cap_directory(parent)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn sync_cap_directory(directory: &Dir) -> Result<(), ClientError> {
    // cap-std may hold Linux directories through O_PATH. fsync on that descriptor returns EBADF,
    // so open a real read-only directory descriptor relative to the capability before syncing.
    let descriptor = openat(
        directory,
        ".",
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(rustix_storage_error)?;
    let file: File = descriptor.into();
    file.sync_all().map_err(storage_error)
}

#[cfg(windows)]
#[allow(clippy::unnecessary_wraps)]
fn sync_cap_directory(_directory: &Dir) -> Result<(), ClientError> {
    // Windows directory handles opened by cap-std cannot be flushed as regular files. The staged
    // file itself is synced before the atomic rename; there is no portable directory fsync here.
    Ok(())
}

fn open_safe_parent(mut directory: Dir, relative: &Path) -> Result<(Dir, PathBuf), ClientError> {
    let name = relative
        .file_name()
        .ok_or_else(|| invalid("relative path has no filename"))?
        .into();
    if let Some(parent) = relative.parent() {
        for component in parent.components() {
            let Component::Normal(component) = component else {
                return Err(invalid("unsafe path component"));
            };
            let path = Path::new(component);
            match directory.symlink_metadata(path) {
                Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
                    return Err(invalid("destination ancestor is not a regular directory"));
                }
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    directory.create_dir(path).map_err(storage_error)?;
                }
                Err(error) => return Err(storage_error(error)),
            }
            directory = directory.open_dir_nofollow(path).map_err(storage_error)?;
            let metadata = directory
                .try_clone()
                .map_err(storage_error)?
                .into_std_file()
                .metadata()
                .map_err(storage_error)?;
            if metadata_is_reparse_point(&metadata) || !metadata.is_dir() {
                return Err(invalid("destination ancestor is not a regular directory"));
            }
        }
    }
    Ok((directory, name))
}

fn open_existing_safe_parent(
    mut directory: Dir,
    relative: &Path,
) -> Result<Option<(Dir, PathBuf)>, ClientError> {
    let name = relative
        .file_name()
        .ok_or_else(|| invalid("relative path has no filename"))?
        .into();
    if let Some(parent) = relative.parent() {
        for component in parent.components() {
            let Component::Normal(component) = component else {
                return Err(invalid("unsafe path component"));
            };
            let path = Path::new(component);
            match directory.symlink_metadata(path) {
                Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
                    return Err(invalid("destination ancestor is not a regular directory"));
                }
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(storage_error(error)),
            }
            directory = directory.open_dir_nofollow(path).map_err(storage_error)?;
            let metadata = directory
                .try_clone()
                .map_err(storage_error)?
                .into_std_file()
                .metadata()
                .map_err(storage_error)?;
            if metadata_is_reparse_point(&metadata) || !metadata.is_dir() {
                return Err(invalid("destination ancestor is not a regular directory"));
            }
        }
    }
    Ok(Some((directory, name)))
}

fn open_regular_cap_file(directory: &Dir, name: &Path) -> Result<File, ClientError> {
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    let file = directory
        .open_with(name, &options)
        .map_err(storage_error)?
        .into_std();
    let metadata = file.metadata().map_err(storage_error)?;
    if metadata_is_reparse_point(&metadata) || !metadata.is_file() {
        return Err(invalid("destination path is not a regular file"));
    }
    Ok(file)
}

#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
fn file_manifest_projection(manifest: &FileManifest) -> serde_json::Value {
    let mut value = json!(manifest);
    value["byteCount"] = json!(manifest.byte_count.to_string());
    value
}

#[cfg(any(
    all(unix, any(test, feature = "private-android-typescript")),
    all(test, windows, target_arch = "x86_64")
))]
fn file_admission_journal_projection(journal: &FileJournal, id: SwiftUuid) -> serde_json::Value {
    let mut value = json!({
        "jobID":journal.request.job_id, "history":journal.accepted.history_observation.is_some(),
        "acceptedDates":journal.accepted.resolved_date_identifiers, "timeZone":journal.accepted.source_time_zone_identifier,
        "manifests":journal.manifests.values().map(file_manifest_projection).collect::<Vec<_>>(),
    });
    if let healthmd_protocol::models::DateSelection::Exact(range) = &journal.request.date_selection
    {
        value["exactDates"] = json!(range);
    }
    if let Some(version) = journal.scoped_daily_note_version {
        value["scopedNoteVersion"] = json!(version);
    }
    if journal.commit_plans.contains_key(&id) {
        value["retainedDisposition"] = json!("commit_plan");
    } else if journal.skipped_notes.contains(&id) {
        value["retainedDisposition"] = json!("frozen_skip");
    }
    value
}

fn validate_fresh_stage_bytes(
    source_bytes: u64,
    existing_bytes: u64,
    mode: FileWriteMode,
    append_separator_bytes: u64,
) -> Result<(), ClientError> {
    if mode != FileWriteMode::Overwrite
        && mode != FileWriteMode::MergeMarkdownPreservingPreamble
        && existing_bytes > source_bytes
    {
        return Err(invalid(
            "existing destination exceeds bounded stage amplification",
        ));
    }
    if mode == FileWriteMode::MergeMarkdownPreservingPreamble
        && existing_bytes > u64::try_from(MAXIMUM_MERGE_BYTES).unwrap()
    {
        return Err(invalid("Markdown merge exceeds 64 MiB"));
    }
    let separator_bytes = if existing_bytes > 0 && mode == FileWriteMode::Append {
        append_separator_bytes
    } else {
        0
    };
    let stage_bytes = source_bytes
        .checked_add(if mode == FileWriteMode::Overwrite {
            0
        } else {
            existing_bytes
        })
        .and_then(|bytes| bytes.checked_add(separator_bytes))
        .and_then(|bytes| {
            bytes.checked_add(if mode == FileWriteMode::MergeMarkdownPreservingPreamble {
                1_024
            } else {
                0
            })
        })
        .ok_or_else(|| invalid("generated stage byte total overflow"))?;
    ensure_job_bytes(stage_bytes)
}

fn existing_cap_file_size(directory: &Dir, name: &Path) -> Result<Option<u64>, ClientError> {
    match directory.symlink_metadata(name) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(storage_error(error)),
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            Err(invalid("destination path is not a regular file"))
        }
        Ok(_) => open_regular_cap_file(directory, name)
            .and_then(|file| file.metadata().map_err(storage_error))
            .map(|metadata| Some(metadata.len())),
    }
}

fn digest_cap_file(directory: &Dir, name: &Path) -> Result<Option<String>, ClientError> {
    match directory.symlink_metadata(name) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(storage_error(error)),
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            Err(invalid("destination path is not a regular file"))
        }
        Ok(_) => {
            let mut input = open_regular_cap_file(directory, name)?;
            let mut hasher = Sha256::new();
            io::copy(&mut input, &mut HashWriter(&mut hasher)).map_err(storage_error)?;
            Ok(Some(hex(&hasher.finalize())))
        }
    }
}

fn assemble_source(
    layout: &StorageLayout,
    journal: &FileJournal,
    manifest: &FileManifest,
) -> Result<PathBuf, ClientError> {
    let path = session_directory(layout, journal.request.job_id.0)?.join(format!(
        "file-source-{}.bin",
        manifest.file_id.0.to_string().to_lowercase()
    ));
    if path.exists() {
        let (bytes, digest) = inspect_file(&path)?;
        if bytes == manifest.byte_count && digest == manifest.sha256 {
            return Ok(path);
        }
    }
    let _storage_reservation = reserve_materialization_storage(
        &layout.root,
        path.parent()
            .ok_or_else(|| invalid("assembled file has no parent"))?,
        u64::try_from(manifest.byte_count)
            .map_err(|_| invalid("assembled file byte count is invalid"))?,
    )?;
    let mut output = private_file(&path)?;
    output.set_len(0).map_err(storage_error)?;
    if manifest.byte_count == 0 {
        output.sync_all().map_err(storage_error)?;
        return Ok(path);
    }
    for descriptor in journal.committed_partitions.iter().filter(|part| {
        part.item_segment
            .as_ref()
            .map(|segment| segment.item_id.as_str())
            == Some(&manifest.file_id.0.to_string().to_lowercase())
    }) {
        let mut input = File::open(partition_path(
            layout,
            journal.request.job_id.0,
            descriptor.index,
        )?)
        .map_err(storage_error)?;
        io::copy(&mut input, &mut output).map_err(storage_error)?;
    }
    output.sync_all().map_err(storage_error)?;
    let (bytes, digest) = inspect_file(&path)?;
    if bytes != manifest.byte_count || digest != manifest.sha256 {
        return Err(invalid("assembled generated file digest mismatch"));
    }
    Ok(path)
}

fn history_file_receipt(
    journal: &FileJournal,
) -> Result<Option<ExportHistoryFileReceipt>, ClientError> {
    let Some(observation) = &journal.accepted.history_observation else {
        return Ok(None);
    };
    let artifacts = journal
        .manifests
        .values()
        .filter(|manifest| !journal.skipped_notes.contains(&manifest.file_id))
        .map(|manifest| {
            validate_generated_relative_path(&manifest.relative_path)?;
            if generated_paths_conflict(&manifest.relative_path, HISTORY_SIDECAR_DIRECTORY) {
                return Err(invalid("generated file conflicts with history metadata"));
            }
            let plan = journal
                .commit_plans
                .get(&manifest.file_id)
                .ok_or_else(|| invalid("history artifact commit is missing"))?;
            if !plan.committed || plan.destination_relative_path != manifest.relative_path {
                return Err(invalid("history artifact commit is incomplete"));
            }
            Ok(ExportHistoryFileArtifact {
                relative_path: manifest.relative_path.clone(),
                write_mode: manifest.write_mode,
                generated_byte_count: manifest.byte_count,
                generated_sha256: manifest.sha256.clone(),
                committed_sha256: plan.after_sha256.clone(),
            })
        })
        .collect::<Result<Vec<_>, ClientError>>()?;
    ExportHistoryFileReceipt::new(observation.clone(), artifacts)
        .map(Some)
        .map_err(|_| invalid("history artifact receipt is invalid"))
}

fn expected_history_sidecar(
    journal: &FileJournal,
) -> Result<Option<HistoryFileSidecar>, ClientError> {
    history_file_receipt(journal)?
        .map(|value| {
            let bytes =
                canonical_json(&value).map_err(|_| invalid("history sidecar encoding failed"))?;
            Ok(HistoryFileSidecar {
                relative_path: format!(
                    "{HISTORY_SIDECAR_DIRECTORY}/{}.json",
                    journal.request.job_id.0
                ),
                byte_count: i64::try_from(bytes.len())
                    .map_err(|_| invalid("history sidecar is too large"))?,
                sha256: sha256_hex(&bytes),
            })
        })
        .transpose()
}

fn install_history_sidecar(
    layout: &StorageLayout,
    journal: &FileJournal,
) -> Result<Option<HistoryFileSidecar>, ClientError> {
    let Some(value) = history_file_receipt(journal)? else {
        return Ok(None);
    };
    let descriptor =
        expected_history_sidecar(journal)?.ok_or_else(|| invalid("history sidecar is missing"))?;
    let binding = journal
        .request
        .destination
        .as_ref()
        .ok_or_else(|| invalid("destination missing"))?;
    let destination = GeneratedDestination::open(Path::new(&binding.root_path))?
        .with_private_storage_root(&layout.root);
    if destination.identity != journal.destination_identity {
        return Err(invalid("history destination changed"));
    }
    let directory = layout
        .response_spools_dir()
        .join(journal.request.job_id.0.to_string());
    let private = directory.join("file-history-receipt.json");
    save_json(&layout.root, &private, &value)?;
    match destination.current_digest(&descriptor.relative_path)? {
        Some(existing) if existing == descriptor.sha256 => return Ok(Some(descriptor)),
        Some(_) => return Err(invalid("existing operation history sidecar changed")),
        None => {}
    }
    let stage =
        session_directory(layout, journal.request.job_id.0)?.join("file-history-receipt.stage");
    let planned = destination.prepare_stage(
        &descriptor.relative_path,
        &private,
        &stage,
        healthmd_protocol::v2::FileWriteMode::Overwrite,
    )?;
    if planned.before_sha256.is_some() || planned.after_sha256 != descriptor.sha256 {
        return Err(invalid("operation history sidecar destination changed"));
    }
    destination.install_stage(&descriptor.relative_path, &stage, None, &descriptor.sha256)?;
    Ok(Some(descriptor))
}

#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
fn file_receipt_projection(journal: &FileJournal) -> serde_json::Value {
    let outcome = journal.outcome.as_ref().unwrap();
    let mut value = json!({
        "jobID": journal.request.job_id,
        "destination": journal.request.destination.as_ref().unwrap().root_path,
        "status": outcome.status,
        "successCount": outcome.success_count.to_string(),
        "totalCount": outcome.total_count.to_string(),
        "failedDates": outcome.failed_date_identifiers,
        "files": journal.manifests.values().map(|manifest| {
            let mut file = json!({
                "path": manifest.relative_path,
                "generatedByteCount": manifest.byte_count.to_string(),
                "generatedSHA256": manifest.sha256,
                "writeMode": manifest.write_mode,
                "skipped": journal.skipped_notes.contains(&manifest.file_id),
            });
            if let Some(plan) = journal.commit_plans.get(&manifest.file_id) {
                file["commit"] = json!({
                    "path": plan.destination_relative_path,
                    "committed": plan.committed,
                    "sha256": plan.after_sha256,
                });
            }
            file
        }).collect::<Vec<_>>(),
    });
    if let Some(history) = &journal.accepted.history_observation {
        value["historyObservationJSON"] = json!(serde_json::to_string(history).unwrap());
    }
    value
}

fn make_receipt(
    layout: &StorageLayout,
    journal: &FileJournal,
) -> Result<FileExportReceipt, ClientError> {
    let outcome = journal
        .outcome
        .as_ref()
        .ok_or_else(|| invalid("file outcome missing"))?;
    let destination = journal
        .request
        .destination
        .as_ref()
        .ok_or_else(|| invalid("destination missing"))?;
    let mut relative_paths: Vec<_> = journal
        .manifests
        .values()
        .filter(|file| !journal.skipped_notes.contains(&file.file_id))
        .map(|file| file.relative_path.clone())
        .collect();
    relative_paths.sort();
    let payload = FileReceiptPayload {
        job_id: journal.request.job_id,
        status: outcome.status.clone(),
        destination_path: destination.root_path.clone(),
        files_written: i64::try_from(relative_paths.len())
            .map_err(|_| invalid("too many files"))?,
        total_bytes: checked_byte_total(journal.manifests.values().map(|file| file.byte_count))?,
        relative_paths,
        skipped_relative_paths: skipped_note_paths(journal),
        success_count: outcome.success_count,
        total_count: outcome.total_count,
        failed_date_identifiers: outcome.failed_date_identifiers.clone(),
        history_observation: journal.accepted.history_observation.clone(),
        history_sidecar: install_history_sidecar(layout, journal)?,
    };
    let directory = layout
        .response_spools_dir()
        .join(journal.request.job_id.0.to_string().to_lowercase());
    create_private_directory(&directory)?;
    let path = directory.join("file-receipt.json");
    let mut value =
        serde_json::to_value(&payload).map_err(|_| invalid("receipt encoding failed"))?;
    let object = value
        .as_object_mut()
        .ok_or_else(|| invalid("receipt is not an object"))?;
    object.insert(
        "message".into(),
        json!(if journal.skipped_notes.is_empty() {
            "iPhone export files were committed to the explicit destination."
        } else {
            "iPhone export completed with skipped notes."
        }),
    );
    save_json(&layout.root, &path, &value)?;
    let (bytes, digest) = inspect_file(&path)?;
    Ok(FileExportReceipt {
        payload,
        response_path: path,
        response_byte_count: bytes,
        response_sha256: digest,
    })
}

fn validated_root(value: &str) -> Result<PathBuf, ClientError> {
    let path = PathBuf::from(value);
    if !path.is_absolute() || !windows_root_is_supported(value, &path) {
        return Err(invalid("destination must be a supported absolute path"));
    }
    let metadata = fs::symlink_metadata(&path).map_err(storage_error)?;
    if metadata.file_type().is_symlink()
        || metadata_is_reparse_point(&metadata)
        || !metadata.is_dir()
    {
        return Err(invalid(
            "destination must be an existing non-symlink directory",
        ));
    }
    // Windows std canonicalization returns a verbatim `\\?\` path. `dunce` preserves the
    // resolved object while returning a form that can safely pass through this validation again
    // during resume and destination-identity checks.
    let canonical = dunce::canonicalize(path).map_err(storage_error)?;
    let canonical_metadata = fs::symlink_metadata(&canonical).map_err(storage_error)?;
    if canonical_metadata.file_type().is_symlink()
        || metadata_is_reparse_point(&canonical_metadata)
        || !canonical_metadata.is_dir()
    {
        return Err(invalid(
            "destination must resolve to a non-symlink directory",
        ));
    }
    Ok(canonical)
}

#[cfg(not(windows))]
const fn windows_root_is_supported(_value: &str, _path: &Path) -> bool {
    true
}

#[cfg(windows)]
fn windows_root_is_supported(value: &str, path: &Path) -> bool {
    use std::path::Prefix;

    if value.starts_with(r"\\?\") || value.starts_with(r"\\.\") {
        return false;
    }
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return false;
    };
    if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(_, _)) {
        return false;
    }
    matches!(components.next(), Some(Component::RootDir))
}

#[cfg(not(windows))]
const fn metadata_is_reparse_point(_metadata: &fs::Metadata) -> bool {
    false
}

#[cfg(windows)]
fn metadata_is_reparse_point(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt as _;

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

fn destination_identity(root: &Path) -> Result<DestinationIdentity, ClientError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        let metadata = fs::metadata(root).map_err(storage_error)?;
        Ok(DestinationIdentity {
            canonical_path: root.to_string_lossy().into(),
            device: metadata.dev(),
            inode: metadata.ino(),
        })
    }
    #[cfg(windows)]
    {
        let identity = file_id::get_low_res_file_id(root).map_err(storage_error)?;
        let file_id::FileId::LowRes {
            volume_serial_number,
            file_index,
        } = identity
        else {
            return Err(invalid("destination file identity is unavailable"));
        };
        Ok(DestinationIdentity {
            canonical_path: root.to_string_lossy().into(),
            volume_serial_number: Some(volume_serial_number),
            file_index: Some(file_index),
        })
    }
}

pub(crate) fn is_source_date(value: &str) -> bool {
    value.len() == 10
        && NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .is_ok_and(|date| date.format("%Y-%m-%d").to_string() == value)
}

fn load_journal(path: &Path) -> Result<FileJournal, ClientError> {
    let journal: FileJournal = serde_json::from_slice(&read_bounded(
        path,
        MAXIMUM_DURABLE_JSON_BYTES,
        "file journal exceeds the durable metadata limit",
    )?)
    .map_err(|_| invalid("file journal is malformed"))?;
    validate_journal_version(&journal)?;
    if journal
        .accepted
        .history_observation
        .as_ref()
        .is_some_and(|evidence| {
            !evidence.matches(&journal.request, &journal.accepted, &journal.session)
        })
    {
        return Err(invalid(
            "durable history observation or journal version changed",
        ));
    }
    Ok(journal)
}

#[cfg(test)]
pub(crate) fn synthetic_retained_journal(path: &Path) -> Result<serde_json::Value, ClientError> {
    let journal = load_journal(path)?;
    validate_persisted_limits(&journal)?;
    retained_journal_facts(&journal)
}

#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
fn retained_journal_facts(journal: &FileJournal) -> Result<serde_json::Value, ClientError> {
    let mut result = serde_json::json!({
        "jobID":journal.request.job_id,"requestSHA256":crate::direct::retained_request_digest(&journal.request),
        "manifestStatuses":[],
        "skippedPathTags":skipped_note_paths(journal).iter().map(|path| sha256_hex(path.as_bytes())).collect::<Vec<_>>(),
    });
    if let Some(history) = history_observation_digest(&journal.accepted)? {
        result["historySHA256"] = serde_json::json!(history);
    }
    if let Some(sidecar) = expected_history_sidecar(journal)? {
        result["sidecar"] = retained_sidecar_projection(&sidecar);
    }
    Ok(result)
}

#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
pub(crate) fn retained_receipt_facts(
    receipt: &FileReceiptPayload,
) -> Result<serde_json::Value, ClientError> {
    let mut result = serde_json::json!({
        "jobID":receipt.job_id,
        "skippedPathTags":receipt.skipped_relative_paths.iter().map(|path| sha256_hex(path.as_bytes())).collect::<Vec<_>>(),
    });
    if let Some(history) = &receipt.history_observation {
        let bytes =
            canonical_json(history).map_err(|_| invalid("history observation digest failed"))?;
        result["historySHA256"] = serde_json::json!(sha256_hex(&bytes));
    }
    if let Some(sidecar) = &receipt.history_sidecar {
        result["sidecar"] = retained_sidecar_projection(sidecar);
    }
    Ok(result)
}

#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
fn retained_sidecar_projection(sidecar: &HistoryFileSidecar) -> serde_json::Value {
    serde_json::json!({
        "pathTag":sha256_hex(sidecar.relative_path.as_bytes()),
        "byteCount":sidecar.byte_count.to_string(),"sha256":sidecar.sha256,
    })
}

fn history_observation_digest(accepted: &ExportAccepted) -> Result<Option<String>, ClientError> {
    accepted
        .history_observation
        .as_ref()
        .map(|observation| {
            canonical_json(observation)
                .map(|bytes| sha256_hex(&bytes))
                .map_err(|_| invalid("history observation digest failed"))
        })
        .transpose()
}

fn save_journal(layout: &StorageLayout, journal: &FileJournal) -> Result<(), ClientError> {
    save_json(
        &layout.root,
        &session_directory(layout, journal.request.job_id.0)?.join("file-journal.json"),
        journal,
    )
}

fn save_json<T: Serialize>(storage_root: &Path, path: &Path, value: &T) -> Result<(), ClientError> {
    let directory = path
        .parent()
        .ok_or_else(|| invalid("durable path has no parent"))?;
    create_private_directory(directory)?;
    let bytes = canonical_json(value).map_err(|_| invalid("JSON encoding failed"))?;
    let byte_count = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    if byte_count > MAXIMUM_DURABLE_JSON_BYTES {
        return Err(invalid("durable JSON exceeds the metadata limit"));
    }
    let _storage_reservation = reserve_private_storage(storage_root, directory, byte_count)?;
    let mut temporary = NamedTempFile::new_in(directory).map_err(storage_error)?;
    set_private_file(temporary.as_file())?;
    temporary.write_all(&bytes).map_err(storage_error)?;
    temporary.as_file().sync_all().map_err(storage_error)?;
    temporary
        .persist(path)
        .map_err(|error| storage_error(error.error))?;
    sync_directory(directory).map_err(storage_error)
}

fn session_directory(layout: &StorageLayout, job_id: Uuid) -> Result<PathBuf, ClientError> {
    let path = layout
        .corpus_sessions_dir()
        .join(job_id.to_string().to_lowercase());
    create_private_directory(&path)?;
    Ok(path)
}

fn partition_path(
    layout: &StorageLayout,
    job_id: Uuid,
    index: i64,
) -> Result<PathBuf, ClientError> {
    if index < 0 {
        return Err(invalid("negative partition index"));
    }
    Ok(session_directory(layout, job_id)?.join(format!("file-partition-{index:08}.bin")))
}

fn partition_matches(path: &Path, descriptor: &TransferPartition) -> Result<bool, ClientError> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(storage_error(error)),
        Ok(metadata) if !metadata.file_type().is_file() => Ok(false),
        Ok(_) => {
            let (bytes, digest) = inspect_file(path)?;
            Ok(bytes == descriptor.byte_count && digest == descriptor.sha256)
        }
    }
}

fn remove_if_present(path: &Path) -> Result<(), ClientError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(storage_error(error)),
    }
}

fn digest_seekable(file: &mut (impl io::Read + io::Seek)) -> Result<String, ClientError> {
    file.rewind().map_err(storage_error)?;
    let mut hasher = Sha256::new();
    io::copy(file, &mut HashWriter(&mut hasher)).map_err(storage_error)?;
    Ok(hex(&hasher.finalize()))
}

fn inspect_file(path: &Path) -> Result<(i64, String), ClientError> {
    let mut input = File::open(path).map_err(storage_error)?;
    let mut hasher = Sha256::new();
    let bytes = io::copy(&mut input, &mut HashWriter(&mut hasher)).map_err(storage_error)?;
    Ok((
        i64::try_from(bytes).map_err(|_| invalid("file too large"))?,
        hex(&hasher.finalize()),
    ))
}

struct HashWriter<'a>(&'a mut Sha256);
impl io::Write for HashWriter<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.update(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn create_private_directory(path: &Path) -> Result<(), ClientError> {
    prepare_private_directory(path)
}

fn private_file(path: &Path) -> Result<File, ClientError> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    options.open(path).map_err(storage_error)
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

#[cfg(windows)]
#[allow(clippy::unnecessary_wraps)]
fn sync_directory(_path: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn set_private_file(file: &File) -> Result<(), ClientError> {
    use std::os::unix::fs::PermissionsExt as _;
    file.set_permissions(fs::Permissions::from_mode(0o600))
        .map_err(storage_error)
}
#[cfg(windows)]
#[allow(clippy::unnecessary_wraps)]
fn set_private_file(_file: &File) -> Result<(), ClientError> {
    Ok(())
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::new(), |mut output, byte| {
        write!(output, "{byte:02x}").expect("writing to a string succeeds");
        output
    })
}
fn checked_byte_total(values: impl IntoIterator<Item = i64>) -> Result<i64, ClientError> {
    values.into_iter().try_fold(0_i64, |total, value| {
        total
            .checked_add(value)
            .ok_or_else(|| invalid("transfer byte total overflow"))
    })
}

fn invalid(message: &str) -> ClientError {
    ClientError::InvalidTransfer(message.into())
}
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[allow(clippy::needless_pass_by_value)]
fn rustix_storage_error(error: rustix::io::Errno) -> ClientError {
    storage_error(io::Error::from_raw_os_error(error.raw_os_error()))
}

#[allow(clippy::needless_pass_by_value)]
fn storage_error(error: io::Error) -> ClientError {
    ClientError::Storage(error.to_string())
}

#[cfg(test)]
pub(crate) fn synthetic_retained_file_commit_rows() -> Vec<serde_json::Value> {
    tests::commit_replay_oracle::rows()
}

#[cfg(test)]
mod tests {
    #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
    #[tokio::test]
    #[ignore = "requires a pinned offline Unix preview or protected Windows slot and a native maximum-size oracle"]
    async fn synthetic_scoped_note_stream_matches_native_at_byte_limit() {
        use std::time::Duration;
        use tokio::time::Instant;

        #[cfg(unix)]
        let runner = {
            use crate::direct::{PrivateAndroidRunner, measure_test_pins};
            let node =
                PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
            let package =
                PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
            let pins = measure_test_pins(&node, &package).unwrap();
            PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap()
        };
        #[cfg(windows)]
        let runner = {
            use crate::direct::PrivateExportResultRunner;
            let slot =
                PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
            let archive = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
            let manifest = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
            PrivateExportResultRunner::from_installed_slot(&slot, &archive, &manifest).unwrap()
        };
        let oracle = PathBuf::from(std::env::var_os("HEALTHMD_SCOPED_MAXIMUM_ORACLE").unwrap());
        let bytes =
            read_bounded(&oracle, 24 * 1024 * 1024, "synthetic oracle is too large").unwrap();
        let cases: Vec<serde_json::Value> = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(cases.len(), 2);
        for case in cases {
            #[cfg(unix)]
            let result = runner
                .compare_scoped_note_plan(
                    case["injectSections"].as_bool().unwrap(),
                    &case["request"],
                    Instant::now() + Duration::from_secs(25),
                )
                .await
                .unwrap();
            #[cfg(windows)]
            let result = runner
                .replay_synthetic_scoped_note_plan(
                    case["injectSections"].as_bool().unwrap(),
                    &case["request"],
                    Instant::now() + Duration::from_secs(30),
                    Duration::from_secs(25),
                    &tokio_util::sync::CancellationToken::new(),
                )
                .await
                .unwrap();
            assert_eq!(result, case["expected"]);
        }
    }

    #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
    #[tokio::test]
    #[ignore = "requires a pinned offline preview or protected Windows slot"]
    async fn synthetic_android_generated_stage_stream_matches_native() {
        use healthmd_protocol::v2::FileWriteMode as Mode;
        use serde_json::json;
        use tokio::time::Instant;

        #[cfg(unix)]
        let runner = {
            use crate::direct::{PrivateAndroidRunner, measure_test_pins};
            let node =
                PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
            let package =
                PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
            let pins = measure_test_pins(&node, &package).unwrap();
            PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap()
        };
        #[cfg(windows)]
        let runner = {
            use crate::direct::PrivateExportResultRunner;
            let slot =
                PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
            let archive = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
            let manifest = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
            PrivateExportResultRunner::from_installed_slot(&slot, &archive, &manifest).unwrap()
        };
        let large = vec![0xbd; 65_537];
        let prior = "---\r\nowner: private\r\nnotes: |\r\n  first: line\r\n---\r\n# Journal\r\n## Sleep\r\nold\r\n## Sleep\r\nduplicate\r\n## My notes\r\nkeep 🌺\r\n";
        let incoming = "---\nsteps: 2\nlist: [\n  a,\n  b]\nnotes: >\n  updated\n---\n# Generated\n### Activity\nnew content here\n### Sleep\nfirst\n### Sleep\nlast section wins here\n### Nutrition\nfresh\n";
        let split_utf8 = format!("#{}\u{1f33a}\n## Sleep\nnew\n", "x".repeat(65_534));
        let fallback = Mode::MergeMarkdownPreservingPreamble;
        for (mode, existing, source) in [
            (Mode::Append, None, &b"fresh"[..]),
            (Mode::Append, Some(&b""[..]), &b"fresh"[..]),
            (Mode::Append, Some(&b"old\r\n"[..]), &b"fresh!"[..]),
            (Mode::Append, Some(large.as_slice()), large.as_slice()),
            (
                Mode::Overwrite,
                Some(&b"larger existing content"[..]),
                &b"\xff\0"[..],
            ),
            (Mode::Overwrite, None, &b""[..]),
            (Mode::MergeMarkdown, None, &b"\xff\0"[..]),
            (
                Mode::MergeMarkdown,
                Some(prior.as_bytes()),
                incoming.as_bytes(),
            ),
            (
                Mode::MergeMarkdown,
                Some(&b"\xc2\x85## Sleep\r\nold"[..]),
                split_utf8.as_bytes(),
            ),
            (fallback, None, &b"# New\n## Sleep\nno extra newline"[..]),
            (fallback, Some(&b""[..]), &b"# New\n## Sleep\nnew"[..]),
            (fallback, Some(prior.as_bytes()), incoming.as_bytes()),
            (
                fallback,
                Some(&b"# Personal title\nRetain this larger preamble\n## Sleep\nold"[..]),
                &b"## Sleep\nx"[..],
            ),
        ] {
            let root = tempfile::tempdir().unwrap();
            let vault = root.path().join("vault");
            fs::create_dir(&vault).unwrap();
            let target = vault.join("daily.md");
            if let Some(existing) = existing {
                fs::write(&target, existing).unwrap();
            }
            let source_path = root.path().join("source");
            fs::write(&source_path, source).unwrap();
            let stage = root.path().join("native.stage");
            let native = GeneratedDestination::open(&vault)
                .unwrap()
                .prepare_android_stage("daily.md", &source_path, &stage, mode)
                .unwrap();
            let bytes = fs::read(stage).unwrap();
            let actual = runner
                .replay_synthetic_protected_generated_file_stage(
                    mode,
                    existing,
                    source,
                    Instant::now() + std::time::Duration::from_secs(30),
                )
                .await
                .unwrap();
            assert_eq!(
                actual,
                json!({"stageBytes": bytes.len(), "stageSha256": native.after_sha256})
            );
            assert_eq!(fs::read(&source_path).unwrap(), source);
            if let Some(existing) = existing {
                assert_eq!(fs::read(&target).unwrap(), existing);
            } else {
                assert!(!target.exists());
            }
        }
        for source in [
            &b"---\nschema: healthmd.health_data\n---\n"[..],
            &b"---\nhealthmd_injection_kind: invalid\n---\n"[..],
        ] {
            let root = tempfile::tempdir().unwrap();
            let input = root.path().join("synthetic.md");
            fs::write(&input, source).unwrap();
            assert!(
                GeneratedDestination::open(root.path())
                    .unwrap()
                    .prepare_android_stage(
                        "daily.md",
                        &input,
                        &root.path().join("native.stage"),
                        fallback
                    )
                    .is_err()
            );
            assert!(matches!(
                runner
                    .replay_synthetic_protected_generated_file_stage(
                        fallback,
                        None,
                        source,
                        Instant::now() + std::time::Duration::from_secs(30),
                    )
                    .await,
                Err(ClientError::UnexpectedMessage)
            ));
        }
    }

    #[test]
    fn ordinary_stages_leave_nested_destination_parents_for_installation() {
        use healthmd_protocol::v2::FileWriteMode::{Append, MergeMarkdown, Overwrite};

        for prepare in [
            GeneratedDestination::prepare_stage,
            GeneratedDestination::prepare_android_stage,
        ] {
            for mode in [Overwrite, Append, MergeMarkdown] {
                let root = tempfile::tempdir().unwrap();
                let vault = root.path().join("vault");
                fs::create_dir(&vault).unwrap();
                let source = root.path().join("source");
                let stage = root.path().join("output.stage");
                let relative = "missing/nested/daily.md";
                let payload = b"# Synthetic note\n";
                fs::write(&source, payload).unwrap();
                let bound = GeneratedDestination::open(&vault).unwrap();
                let prepared = prepare(&bound, relative, &source, &stage, mode).unwrap();
                assert_eq!(prepared.before_sha256, None);
                assert_eq!(prepared.after_sha256, sha256_hex(payload));
                assert_eq!(fs::read(&stage).unwrap(), payload);
                assert!(!vault.join("missing").exists());
                bound
                    .install_stage(relative, &stage, None, &prepared.after_sha256)
                    .unwrap();
                assert_eq!(fs::read(vault.join(relative)).unwrap(), payload);
            }
        }
    }

    #[test]
    fn scoped_note_preparation_obeys_host_existence_and_section_policy() {
        for android in [false, true] {
            for create in [false, true] {
                for exists in [false, true] {
                    for sections in [false, true] {
                        let root = tempfile::tempdir().unwrap();
                        let destination = root.path().join("vault");
                        fs::create_dir(&destination).unwrap();
                        let note = destination.join("Daily/2026-07-23.md");
                        let personal = crate::test_support::personal_journal();
                        if exists {
                            fs::create_dir(note.parent().unwrap()).unwrap();
                            fs::write(&note, &personal).unwrap();
                        }
                        let source = root.path().join("source.md");
                        let stage = root.path().join("output.stage");
                        let patch = crate::test_support::scoped_note_patch(android);
                        let patch = if sections {
                            patch.as_str()
                        } else {
                            patch.split("## Activity").next().unwrap()
                        };
                        fs::write(&source, patch).unwrap();
                        let policy = ScopedDailyNotePolicy {
                            version: 1,
                            record_profile: if android {
                                "android-sleep-v6"
                            } else {
                                "apple-v11"
                            }
                            .into(),
                            owner_date: "2026-07-23".into(),
                            calendar_timezone: "UTC".into(),
                            create_if_missing: create,
                            inject_sections: sections,
                        };
                        let bound = GeneratedDestination::open(&destination).unwrap();
                        let disposition = bound
                            .prepare_scoped_note_stage(
                                "Daily/2026-07-23.md",
                                &source,
                                &stage,
                                &policy,
                            )
                            .unwrap();
                        if !exists && !create {
                            assert_eq!(disposition, GeneratedNoteStage::SkippedMissing);
                            assert!(!destination.join("Daily").exists());
                            assert!(!stage.exists());
                            continue;
                        }
                        let GeneratedNoteStage::Ready(prepared) = disposition else {
                            panic!("existing or creatable note was skipped")
                        };
                        assert_eq!(
                            prepared.before_sha256,
                            exists.then(|| sha256_hex(personal.as_bytes()))
                        );
                        assert_eq!(
                            fs::read_to_string(&note).ok(),
                            exists.then(|| personal.clone())
                        );
                        assert_eq!(destination.join("Daily").exists(), exists);
                        let bytes = fs::read(&stage).unwrap();
                        assert_eq!(sha256_hex(&bytes), prepared.after_sha256);
                        let text = std::str::from_utf8(&bytes).unwrap();
                        assert_eq!(text.contains("Current steps."), sections);
                        if exists {
                            assert!(text.contains("notes: |\r\n  Keep my: multiline YAML\r\n"));
                            assert_eq!(text.matches("Personal journal.\r\n").count(), 500);
                        }
                        bound
                            .install_stage(
                                "Daily/2026-07-23.md",
                                &stage,
                                prepared.before_sha256.as_deref(),
                                &prepared.after_sha256,
                            )
                            .unwrap();
                        assert_eq!(fs::read(&note).unwrap(), bytes);
                    }
                }
            }
        }
    }

    #[test]
    fn invalid_scoped_note_authority_rejects_even_when_the_note_would_be_skipped() {
        for exists in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let destination = root.path().join("vault");
            fs::create_dir(&destination).unwrap();
            if exists {
                fs::create_dir(destination.join("Daily")).unwrap();
                fs::write(
                    destination.join("Daily/2026-07-23.md"),
                    b"Personal sentinel",
                )
                .unwrap();
            }
            let source = root.path().join("source.md");
            let stage = root.path().join("output.stage");
            fs::write(&source, crate::test_support::scoped_note_patch(false)).unwrap();
            let valid = ScopedDailyNotePolicy {
                version: 1,
                record_profile: "apple-v11".into(),
                owner_date: "2026-07-23".into(),
                calendar_timezone: "UTC".into(),
                create_if_missing: false,
                inject_sections: true,
            };
            let bound = GeneratedDestination::open(&destination).unwrap();
            for field in ["version", "profile", "date", "zone", "sections"] {
                let mut policy = valid.clone();
                match field {
                    "version" => policy.version = 2,
                    "profile" => policy.record_profile = "android-sleep-v6".into(),
                    "date" => policy.owner_date = "2026-07-24".into(),
                    "zone" => policy.calendar_timezone = "America/New_York".into(),
                    "sections" => policy.inject_sections = false,
                    _ => unreachable!(),
                }
                assert!(
                    bound
                        .prepare_scoped_note_stage("Daily/2026-07-23.md", &source, &stage, &policy)
                        .is_err()
                );
                assert!(!stage.exists());
                assert_eq!(
                    fs::read(destination.join("Daily/2026-07-23.md")).ok(),
                    exists.then(|| b"Personal sentinel".to_vec())
                );
                assert_eq!(destination.join("Daily").exists(), exists);
            }
            fs::write(&source, "---\nschema: healthmd.health_data\n---\n").unwrap();
            assert!(
                bound
                    .prepare_scoped_note_stage("Daily/2026-07-23.md", &source, &stage, &valid)
                    .is_err()
            );
            assert!(!stage.exists());
            File::create(&source)
                .unwrap()
                .set_len(MAXIMUM_SCOPED_NOTE_BYTES + 1)
                .unwrap();
            assert!(
                bound
                    .prepare_scoped_note_stage("Daily/2026-07-23.md", &source, &stage, &valid)
                    .is_err()
            );
            assert!(!stage.exists());
        }
    }

    #[test]
    fn personal_note_stages_preserve_large_journals_and_validate_missing_destinations() {
        for exists in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let destination = root.path().join("vault");
            std::fs::create_dir(&destination).unwrap();
            let existing = "Personal journal.\r\n".repeat(500);
            if exists {
                std::fs::write(destination.join("day.md"), &existing).unwrap();
            }
            let source = root.path().join("incoming.md");
            let stage = root.path().join("stage.md");
            std::fs::write(&source, "---\nsteps: 42\n---\n## Activity\nNew steps.\n").unwrap();
            let bound = super::GeneratedDestination::open(&destination).unwrap();
            bound
                .validate_stage_admission(
                    "day.md",
                    std::fs::metadata(&source).unwrap().len(),
                    FileWriteMode::MergeMarkdownPreservingPreamble,
                    2,
                )
                .unwrap();
            bound
                .prepare_stage(
                    "day.md",
                    &source,
                    &stage,
                    healthmd_protocol::v2::FileWriteMode::MergeMarkdownPreservingPreamble,
                )
                .unwrap();
            let staged = std::fs::read_to_string(&stage).unwrap();
            assert!(staged.contains("New steps."));
            if exists {
                assert!(staged.contains(&existing));
            }
            for invalid in [
                "---\nhealthmd_injection_kind: unknown\n---\n",
                "---\nschema: healthmd.health_data\n---\n",
            ] {
                std::fs::write(&source, invalid).unwrap();
                assert!(
                    bound
                        .prepare_stage(
                            "day.md",
                            &source,
                            &stage,
                            healthmd_protocol::v2::FileWriteMode::MergeMarkdownPreservingPreamble
                        )
                        .is_err()
                );
                assert_eq!(
                    std::fs::read_to_string(destination.join("day.md")).ok(),
                    exists.then(|| existing.clone())
                );
            }
        }
    }

    #[test]
    fn daily_note_mode_rejects_whole_export_destinations_before_install() {
        for header in [
            "schema: healthmd.health_data",
            "schema: healthmd.health_rollup",
            "\"schema\": \"healthmd.health_data\"",
            "'schema': 'healthmd.health_rollup'",
            "schema: healthmd.health_data # complete export",
            "schema: journal\nschema: healthmd.health_data",
        ] {
            let root = tempfile::tempdir().unwrap();
            let destination = root.path().join("vault");
            std::fs::create_dir(&destination).unwrap();
            let existing = format!("---\n{header}\n---\nComplete source export.\n");
            std::fs::write(destination.join("day.md"), &existing).unwrap();
            let source = root.path().join("incoming.md");
            std::fs::write(
                &source,
                format!(
                    "---\nsteps: 42\n---\n{}",
                    "Generated annotation.\n".repeat(20)
                ),
            )
            .unwrap();
            let bound = super::GeneratedDestination::open(&destination).unwrap();
            let result = bound.prepare_stage(
                "day.md",
                &source,
                &root.path().join("stage.md"),
                healthmd_protocol::v2::FileWriteMode::MergeMarkdownPreservingPreamble,
            );
            assert!(result.is_err(), "accepted complete export role: {header}");
            assert_eq!(
                std::fs::read_to_string(destination.join("day.md")).unwrap(),
                existing
            );
        }
    }

    use chrono::Timelike as _;
    use healthmd_protocol::{
        encoding::SwiftUuid,
        models::{
            DateSelection, ExactDateSelection, ExportDestination, PeerBinding, SettingsPolicy,
            TransferItemSegment,
        },
        transfer::request_fingerprint,
    };
    use tempfile::TempDir;

    use super::*;
    use crate::job::{JobRecord, JobStore};
    use crate::test_support::NoteCase;

    #[cfg(windows)]
    #[test]
    fn windows_destination_identity_detects_same_path_directory_replacement() {
        let temporary = TempDir::new().unwrap();
        let destination = temporary.path().join("destination");
        let moved = temporary.path().join("moved");
        fs::create_dir(&destination).unwrap();
        let original = destination_identity(&destination).unwrap();
        fs::rename(&destination, &moved).unwrap();
        fs::create_dir(&destination).unwrap();
        let replacement = destination_identity(&destination).unwrap();
        assert_ne!(original, replacement);
    }

    #[cfg(windows)]
    #[test]
    fn windows_canonical_destination_round_trips_through_policy() {
        let temporary = TempDir::new().unwrap();
        let destination = temporary.path().join("destination");
        fs::create_dir(&destination).unwrap();
        let first = GeneratedDestination::open(&destination).unwrap();
        assert!(!first.root().to_string_lossy().starts_with(r"\\?\"));
        assert!(
            windows_verbatim_text(first.root())
                .unwrap()
                .starts_with(r"\\?\")
        );
        let second = GeneratedDestination::open(first.root()).unwrap();
        assert_eq!(first.identity, second.identity);
    }

    #[cfg(windows)]
    #[test]
    fn windows_atomic_install_replaces_and_detects_destination_changes() {
        let temporary = TempDir::new().unwrap();
        let destination_root = temporary.path().join("destination");
        let destination = destination_root.join("daily.md");
        let stage = temporary.path().join("stage");
        fs::create_dir(&destination_root).unwrap();
        fs::write(&destination, b"original").unwrap();
        fs::write(&stage, b"replacement").unwrap();
        let capability = Dir::open_ambient_dir(&destination_root, ambient_authority()).unwrap();
        let (parent, name) = open_safe_parent(capability, Path::new("daily.md")).unwrap();
        install_stage(
            &parent,
            &name,
            &stage,
            Some(&sha256_hex(b"original")),
            &sha256_hex(b"replacement"),
            &destination,
            None,
        )
        .unwrap();
        assert_eq!(fs::read(&destination).unwrap(), b"replacement");

        fs::write(&destination, b"changed by another process").unwrap();
        assert!(
            install_stage(
                &parent,
                &name,
                &stage,
                Some(&sha256_hex(b"replacement")),
                &sha256_hex(b"replacement"),
                &destination,
                None,
            )
            .is_err()
        );
        assert_eq!(
            fs::read(&destination).unwrap(),
            b"changed by another process"
        );

        let mut raced_stage = NamedTempFile::new_in(&destination_root).unwrap();
        raced_stage.write_all(b"replacement").unwrap();
        raced_stage.as_file().sync_all().unwrap();
        assert!(
            replace_existing_windows(
                raced_stage,
                &destination,
                &sha256_hex(b"original"),
                &sha256_hex(b"replacement"),
                &parent,
                &name,
            )
            .is_err()
        );
        assert_eq!(
            fs::read(&destination).unwrap(),
            b"changed by another process"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_destination_policy_rejects_ambiguous_namespaces_and_reparse_points() {
        assert!(windows_root_is_supported(
            r"C:\healthmd",
            Path::new(r"C:\healthmd")
        ));
        assert!(windows_root_is_supported(
            r"\\server\share\healthmd",
            Path::new(r"\\server\share\healthmd")
        ));
        for value in [
            r"C:healthmd",
            r"\healthmd",
            r"\\?\C:\healthmd",
            r"\\.\C:\healthmd",
        ] {
            assert!(!windows_root_is_supported(value, Path::new(value)));
        }

        let temporary = TempDir::new().unwrap();
        let destination = temporary.path().join("destination");
        let target = temporary.path().join("target");
        fs::create_dir(&target).unwrap();
        if std::os::windows::fs::symlink_dir(&target, &destination).is_ok() {
            assert!(validated_root(destination.to_str().unwrap()).is_err());
            fs::remove_dir(&destination).unwrap();
        }

        let junction = temporary.path().join("junction");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&target)
            .status()
            .unwrap();
        assert!(status.success());
        assert!(validated_root(junction.to_str().unwrap()).is_err());
    }

    #[test]
    fn append_commit_is_digest_bound_and_idempotent() {
        check_append_commit(false, false, NoteCase::Legacy);
    }

    #[test]
    fn observed_file_receipt_survives_restart_and_rejects_rebound_evidence() {
        check_append_commit(true, false, NoteCase::Legacy);
    }

    #[test]
    fn scoped_note_commit_is_digest_bound_and_survives_restart() {
        check_append_commit(false, true, NoteCase::Legacy);
        check_append_commit(true, true, NoteCase::Legacy);
    }

    #[test]
    fn negotiated_note_transfers_bind_authority_and_freeze_missing_note_skips() {
        for observed in [false, true] {
            for case in [
                NoteCase::Existing,
                NoteCase::SkipMissing,
                NoteCase::CreateMissing,
                NoteCase::RejectCapture,
            ] {
                check_append_commit(observed, true, case);
            }
        }
    }

    fn check_append_commit(observed: bool, scoped: bool, case: NoteCase) {
        exercise_append_commit(observed, scoped, case, |_, _, _| {});
    }

    #[allow(clippy::too_many_lines)]
    fn exercise_append_commit(
        observed: bool,
        scoped: bool,
        case: NoteCase,
        observe: impl FnOnce(&StorageLayout, &FileJournal, &FileExportReceipt),
    ) {
        let negotiated = case != NoteCase::Legacy;
        let missing = matches!(
            case,
            NoteCase::SkipMissing | NoteCase::CreateMissing | NoteCase::RejectCapture
        );
        let version = negotiated.then_some(1);
        let temporary = TempDir::new().unwrap();
        let destination = temporary.path().join("destination");
        fs::create_dir(&destination).unwrap();
        let existing = if scoped {
            crate::test_support::personal_journal()
        } else {
            "old".into()
        };
        if !missing {
            fs::write(destination.join("daily.md"), &existing).unwrap();
        }
        let layout = StorageLayout {
            root: temporary.path().join("state"),
        };
        let jobs = JobStore::new(layout.clone()).unwrap();
        let now = Utc::now().with_nanosecond(0).unwrap();
        let job_id = SwiftUuid(Uuid::new_v4());
        let request = ExportRequest {
            protocol_version: 1,
            job_id,
            created_at: now,
            date_selection: DateSelection::Exact(ExactDateSelection {
                start: "2026-07-23".into(),
                end: "2026-07-23".into(),
            }),
            settings_policy: SettingsPolicy::RequestedDatesOnly,
            profile_reference: None,
            response_mode: ResponseMode::WriteFiles,
            raw_profile: None,
            canonical_selection: None,
            destination: Some(ExportDestination {
                root_path: destination.to_string_lossy().into(),
            }),
        };
        jobs.save(&JobRecord::new(request.clone())).unwrap();
        let binding = PeerBinding {
            source_installation_id: SwiftUuid(Uuid::new_v4()),
            destination_installation_id: SwiftUuid(Uuid::new_v4()),
        };
        let mut accepted = ExportAccepted {
            history_observation: None,
            job_id,
            accepted_at: now,
            peer_binding: binding.clone(),
            resolved_date_identifiers: vec!["2026-07-23".into()],
            source_device_name: "iPhone".into(),
            source_time_zone_identifier: "UTC".into(),
            resolved_canonical_selection: None,
        };
        let fingerprint = request_fingerprint(&request).unwrap();
        let session = TransferSession {
            protocol_version: 1,
            session_id: SwiftUuid(Uuid::new_v4()),
            job_id,
            request_fingerprint: fingerprint.clone(),
            peer_binding: binding,
            partition_target_bytes: 48 * 1024 * 1024,
            created_at: now,
        };
        if observed {
            let fixture: serde_json::Value = serde_json::from_str(include_str!(
                "../tests/fixtures/export-history-direct-job-v1.json"
            ))
            .unwrap();
            accepted.resolved_canonical_selection = Some(
                serde_json::from_value(fixture["accepted"]["resolvedCanonicalSelection"].clone())
                    .unwrap(),
            );
            let mut evidence = fixture["accepted"]["historyObservation"].clone();
            evidence["operation_id"] = json!(job_id.0.to_string());
            evidence["request_binding_sha256"] = json!(session.request_fingerprint.sha256);
            evidence["source_installation_id"] =
                json!(session.peer_binding.source_installation_id.0.to_string());
            evidence["destination_installation_id"] = json!(
                session
                    .peer_binding
                    .destination_installation_id
                    .0
                    .to_string()
            );
            evidence["time_zone_identifier"] = json!("UTC");
            evidence["requested_start"] = json!("2026-07-23T00:00:00.000000000Z");
            evidence["requested_end"] = json!("2026-07-23T00:00:00.000000000Z");
            evidence["all_available"] = json!(false);
            accepted.history_observation = Some(serde_json::from_value(evidence).unwrap());
        }
        let expected_history = accepted.history_observation.clone();
        let data = if scoped {
            {
                let patch = crate::test_support::scoped_note_patch(false);
                if case == NoteCase::RejectCapture {
                    patch.replace("2026-07-23", "2026-07-24").into_bytes()
                } else {
                    patch.into_bytes()
                }
            }
        } else {
            b"fresh".to_vec()
        };
        let expected = if scoped {
            markdown::merge_personal_note(
                if missing { "" } else { &existing },
                std::str::from_utf8(&data).unwrap(),
            )
            .unwrap()
            .into_bytes()
        } else {
            b"old\n\nfresh".to_vec()
        };
        let mode = if scoped {
            FileWriteMode::MergeMarkdownPreservingPreamble
        } else {
            FileWriteMode::Append
        };
        let digest = sha256_hex(&data);
        let file_id = SwiftUuid(Uuid::new_v4());
        let manifest = FileManifest {
            scoped_note_policy: negotiated.then(|| ScopedDailyNotePolicy {
                version: 1,
                record_profile: "apple-v11".into(),
                owner_date: "2026-07-23".into(),
                calendar_timezone: "UTC".into(),
                create_if_missing: case == NoteCase::CreateMissing,
                inject_sections: true,
            }),
            job_id,
            file_id,
            relative_path: "daily.md".into(),
            byte_count: i64::try_from(data.len()).unwrap(),
            sha256: digest.clone(),
            write_mode: mode,
        };
        let transfer_id = SwiftUuid(Uuid::new_v4());
        let partition = TransferPartition {
            index: 0,
            transfer_id,
            source_dates: vec![file_id.0.to_string().to_lowercase()],
            byte_count: manifest.byte_count,
            chunk_count: 1,
            sha256: digest.clone(),
            previous_sha256: None,
            item_segment: Some(TransferItemSegment {
                item_id: file_id.0.to_string().to_lowercase(),
                offset: 0,
                item_byte_count: manifest.byte_count,
                is_final_segment: true,
            }),
        };
        let finalize = TransferFinalize {
            session_id: session.session_id,
            job_id,
            request_fingerprint: fingerprint,
            total_partitions: 1,
            total_bytes: manifest.byte_count,
            final_partition_sha256: Some(digest.clone()),
            outcome: Some(ExportOutcome {
                status: "success".into(),
                success_count: 1,
                total_count: 1,
                failed_date_identifiers: Vec::new(),
            }),
        };

        let mut receiver = FileReceiver::new(layout.clone(), jobs.clone());
        assert!(receiver.configure_scoped_daily_notes(Some(2)).is_err());
        receiver.configure_scoped_daily_notes(version).unwrap();
        receiver
            .prepare(request.clone(), accepted.clone(), session.clone())
            .unwrap();
        let mut unnegotiated = manifest.clone();
        unnegotiated.scoped_note_policy = Some(healthmd_protocol::notes::ScopedDailyNotePolicy {
            version: if negotiated { 2 } else { 1 },
            record_profile: "apple-v11".into(),
            owner_date: "2026-07-23".into(),
            calendar_timezone: "UTC".into(),
            create_if_missing: false,
            inject_sections: true,
        });
        assert!(receiver.store_manifest(unnegotiated).is_err());
        receiver.store_manifest(manifest.clone()).unwrap();
        if observed {
            let mut conflict = manifest.clone();
            conflict.file_id = SwiftUuid(Uuid::new_v4());
            conflict.relative_path = ".HEALTHMD/History-Observations/collision.json".into();
            assert!(receiver.store_manifest(conflict).is_err());
        }

        let mut duplicate_path = manifest.clone();
        duplicate_path.file_id = SwiftUuid(Uuid::new_v4());
        assert!(receiver.store_manifest(duplicate_path).is_err());
        let mut case_conflict = manifest.clone();
        case_conflict.file_id = SwiftUuid(Uuid::new_v4());
        case_conflict.relative_path = "DAILY.md".into();
        assert!(receiver.store_manifest(case_conflict).is_err());
        receiver
            .disposition(TransferOpen {
                session: session.clone(),
                partition: partition.clone(),
            })
            .unwrap();
        receiver
            .receive_chunk(TransferChunk {
                transfer_id,
                sequence: 1,
                data: data.clone(),
                sha256: digest.clone(),
            })
            .unwrap();
        receiver
            .commit_partition(TransferPartitionComplete {
                session_id: finalize.session_id,
                job_id,
                partition_index: 0,
                transfer_id,
                partition_sha256: digest.clone(),
            })
            .unwrap();
        fs::write(partition_path(&layout, job_id.0, 0).unwrap(), b"corrupt").unwrap();
        let mut resumed = FileReceiver::new(layout.clone(), jobs.clone());
        resumed.configure_scoped_daily_notes(Some(1)).unwrap();
        resumed
            .prepare(request.clone(), accepted.clone(), session.clone())
            .unwrap();
        assert_eq!(
            resumed
                .disposition(TransferOpen {
                    session: session.clone(),
                    partition
                })
                .unwrap()
                .disposition,
            TransferDispositionKind::Needed
        );
        resumed
            .receive_chunk(TransferChunk {
                transfer_id,
                sequence: 1,
                data,
                sha256: digest.clone(),
            })
            .unwrap();
        resumed
            .commit_partition(TransferPartitionComplete {
                session_id: finalize.session_id,
                job_id,
                partition_index: 0,
                transfer_id,
                partition_sha256: digest,
            })
            .unwrap();
        receiver = resumed;
        assert!(receiver.configure_scoped_daily_notes(version).is_err());
        if negotiated {
            let original_dates = receiver
                .journal
                .as_ref()
                .unwrap()
                .accepted
                .resolved_date_identifiers
                .clone();
            receiver
                .journal
                .as_mut()
                .unwrap()
                .accepted
                .resolved_date_identifiers = vec!["2026-07-24".into()];
            let mut outside_request = manifest.clone();
            outside_request.file_id = SwiftUuid(Uuid::new_v4());
            outside_request.relative_path = "outside-request.md".into();
            outside_request
                .scoped_note_policy
                .as_mut()
                .unwrap()
                .owner_date = "2026-07-24".into();
            assert!(
                matches!(receiver.store_manifest(outside_request), Err(ClientError::InvalidTransfer(message))
                if message == "scoped note owner date does not match request")
            );
            receiver
                .journal
                .as_mut()
                .unwrap()
                .accepted
                .resolved_date_identifiers = original_dates;
            let mut no_capability = FileReceiver::new(layout.clone(), jobs.clone());
            assert!(
                no_capability
                    .prepare(request.clone(), accepted.clone(), session.clone())
                    .is_err()
            );
            for field in [
                "profile", "date", "clock", "policy", "mode", "size", "empty",
            ] {
                let mut changed = manifest.clone();
                changed.file_id = SwiftUuid(Uuid::new_v4());
                changed.relative_path = format!("invalid-{field}.md");
                match field {
                    "profile" => {
                        changed.scoped_note_policy.as_mut().unwrap().record_profile =
                            "android-sleep-v6".into();
                    }
                    "date" => {
                        changed.scoped_note_policy.as_mut().unwrap().owner_date =
                            "2026-07-24".into();
                    }
                    "clock" => {
                        changed
                            .scoped_note_policy
                            .as_mut()
                            .unwrap()
                            .calendar_timezone = "America/New_York".into();
                    }
                    "policy" => changed.scoped_note_policy = None,
                    "mode" => changed.write_mode = FileWriteMode::Overwrite,
                    "size" => {
                        changed.byte_count = i64::try_from(MAXIMUM_SCOPED_NOTE_BYTES + 1).unwrap();
                    }
                    "empty" => changed.byte_count = 0,
                    _ => unreachable!(),
                }
                assert!(receiver.store_manifest(changed).is_err());
            }
        }
        if case == NoteCase::RejectCapture {
            let error = receiver.finalize(&finalize).unwrap_err();
            assert!(matches!(error, ClientError::InvalidTransfer(ref message)
                if message == "scoped daily note does not match its accepted policy"));
            assert!(!destination.join("daily.md").exists());
            let path = receiver
                .session_directory(job_id.0)
                .unwrap()
                .join("file-journal.json");
            let journal = load_journal(&path).unwrap();
            assert!(journal.skipped_notes.is_empty());
            assert!(journal.commit_plans.is_empty());
            return;
        }
        if case == NoteCase::SkipMissing {
            let mut interrupted = receiver.journal.clone().unwrap();
            commit_file(&layout, &manifest, &mut interrupted).unwrap();
            assert!(interrupted.skipped_notes.contains(&file_id));
            assert!(interrupted.commit_plans.is_empty());
            assert!(!destination.join("daily.md").exists());
            let stage = session_directory(&layout, job_id.0)
                .unwrap()
                .join(format!("file-output-{}.stage", file_id.0));
            assert!(!stage.exists());
            for corruption in ["unknown_id", "create", "version", "missing_version", "plan"] {
                let mut changed = interrupted.clone();
                match corruption {
                    "unknown_id" => {
                        changed.skipped_notes.insert(SwiftUuid(Uuid::new_v4()));
                    }
                    "create" => {
                        changed
                            .manifests
                            .get_mut(&file_id)
                            .unwrap()
                            .scoped_note_policy
                            .as_mut()
                            .unwrap()
                            .create_if_missing = true;
                    }
                    "version" => {
                        changed.scoped_daily_note_version = Some(2);
                    }
                    "missing_version" => {
                        changed.scoped_daily_note_version = None;
                    }
                    "plan" => {
                        changed.commit_plans.insert(
                            file_id,
                            CommitPlan {
                                file_id,
                                destination_relative_path: "daily.md".into(),
                                before_sha256: None,
                                after_sha256: manifest.sha256.clone(),
                                staged_relative_path: format!("file-output-{}.stage", file_id.0),
                                committed: true,
                            },
                        );
                    }
                    _ => unreachable!(),
                }
                save_journal(&layout, &changed).unwrap();
                let mut rejected = FileReceiver::new(layout.clone(), jobs.clone());
                rejected.configure_scoped_daily_notes(version).unwrap();
                assert!(
                    rejected
                        .prepare(request.clone(), accepted.clone(), session.clone())
                        .is_err()
                );
                assert!(!destination.join("daily.md").exists());
            }
            save_journal(&layout, &interrupted).unwrap();
            // An owner-created note after the frozen skip is never reinterpreted on resume.
            fs::write(destination.join("daily.md"), b"Created after skip").unwrap();
            let mut reopened = FileReceiver::new(layout.clone(), jobs.clone());
            reopened.configure_scoped_daily_notes(version).unwrap();
            reopened
                .prepare(request.clone(), accepted.clone(), session.clone())
                .unwrap();
            let partition = partition_path(&layout, job_id.0, 0).unwrap();
            let saved_bytes = fs::read(&partition).unwrap();
            fs::write(&partition, b"corrupt").unwrap();
            assert!(reopened.finalize(&finalize).is_err());
            assert_eq!(
                fs::read(destination.join("daily.md")).unwrap(),
                b"Created after skip"
            );
            fs::write(&partition, saved_bytes).unwrap();
            assert!(reopened.finalize(&finalize).is_err());
            reopened.prepare(request, accepted, session).unwrap();
            let receipt = reopened.finalize(&finalize).unwrap();
            assert_eq!(receipt.payload.files_written, 0);
            assert!(receipt.payload.relative_paths.is_empty());
            assert_eq!(receipt.payload.skipped_relative_paths, ["daily.md"]);
            assert_eq!(receipt.payload.total_bytes, manifest.byte_count);
            assert_eq!(receipt.payload.success_count, 1);
            assert_eq!(
                fs::read(destination.join("daily.md")).unwrap(),
                b"Created after skip"
            );
            assert_eq!(reopened.finalize(&finalize).unwrap(), receipt);
            if let Some(sidecar) = &receipt.payload.history_sidecar {
                let bytes = fs::read(destination.join(&sidecar.relative_path)).unwrap();
                let history: ExportHistoryFileReceipt = serde_json::from_slice(&bytes).unwrap();
                assert!(history.artifacts().is_empty());
            }
            reopened.acknowledge_peer_completion(job_id.0).unwrap();
            assert_eq!(
                FileReceiver::new(layout.clone(), jobs)
                    .receipt(job_id.0)
                    .unwrap(),
                receipt
            );
            observe(&layout, reopened.journal.as_ref().unwrap(), &receipt);
            return;
        }
        let mut invalid_outcome = finalize.clone();
        invalid_outcome.outcome = Some(ExportOutcome {
            status: "partial_success".into(),
            success_count: 1,
            total_count: 1,
            failed_date_identifiers: Vec::new(),
        });
        assert!(receiver.finalize(&invalid_outcome).is_err());
        assert_eq!(
            fs::read(destination.join("daily.md")).ok(),
            (!missing).then(|| existing.as_bytes().to_vec())
        );
        let receipt = receiver.finalize(&finalize).unwrap();
        assert_eq!(fs::read(destination.join("daily.md")).unwrap(), expected);
        assert_eq!(receipt.payload.files_written, 1);

        receiver.finalize(&finalize).unwrap();
        assert_eq!(fs::read(destination.join("daily.md")).unwrap(), expected);
        if !scoped {
            let path = receiver
                .session_directory(job_id.0)
                .unwrap()
                .join("file-journal.json");
            let mut saved = load_journal(&path).unwrap();
            let plans = saved.commit_plans.clone();
            saved.version -= 2;
            save_journal(&receiver.layout, &saved).unwrap();
            let mut reopened = FileReceiver::new(receiver.layout.clone(), jobs.clone());
            reopened.configure_scoped_daily_notes(version).unwrap();
            reopened
                .prepare(saved.request, saved.accepted, saved.session)
                .unwrap();
            let upgraded = load_journal(&path).unwrap();
            assert_eq!(upgraded.version, journal_version(&upgraded.accepted));
            assert_eq!(upgraded.commit_plans, plans);
            assert_eq!(fs::read(destination.join("daily.md")).unwrap(), expected);
            assert_eq!(reopened.finalize(&finalize).unwrap(), receipt);
        }
        if scoped {
            let path = receiver
                .session_directory(job_id.0)
                .unwrap()
                .join("file-journal.json");
            let original = load_journal(&path).unwrap();
            for committed in [false, true] {
                let mut saved = original.clone();
                saved.commit_plans.get_mut(&file_id).unwrap().committed = committed;
                saved.version -= 2;
                save_journal(&receiver.layout, &saved).unwrap();
                let mut reopened = FileReceiver::new(receiver.layout.clone(), jobs.clone());
                reopened.configure_scoped_daily_notes(version).unwrap();
                assert!(
                    reopened
                        .prepare(
                            saved.request.clone(),
                            saved.accepted.clone(),
                            saved.session.clone()
                        )
                        .is_err()
                );
                assert_eq!(fs::read(destination.join("daily.md")).unwrap(), expected);
            }
            let mut saved = original.clone();
            saved.commit_plans.get_mut(&file_id).unwrap().committed = false;
            save_journal(&receiver.layout, &saved).unwrap();
            if missing {
                fs::remove_file(destination.join("daily.md")).unwrap();
            } else {
                fs::write(destination.join("daily.md"), &existing).unwrap();
            }
            let mut reopened = FileReceiver::new(receiver.layout.clone(), jobs.clone());
            reopened.configure_scoped_daily_notes(version).unwrap();
            reopened
                .prepare(saved.request, saved.accepted, saved.session)
                .unwrap();
            assert_eq!(reopened.finalize(&finalize).unwrap(), receipt);
            assert_eq!(fs::read(destination.join("daily.md")).unwrap(), expected);
            fs::write(destination.join("daily.md"), b"changed by owner").unwrap();
            assert!(reopened.finalize(&finalize).is_err());
            assert_eq!(
                fs::read(destination.join("daily.md")).unwrap(),
                b"changed by owner"
            );
            fs::write(destination.join("daily.md"), &expected).unwrap();
        }
        receiver.acknowledge_peer_completion(job_id.0).unwrap();
        assert_eq!(jobs.load(job_id.0).unwrap().state, JobState::Completed);
        assert_eq!(receipt.payload.history_observation, expected_history);
        assert_eq!(receipt.payload.history_sidecar.is_some(), observed);
        if let Some(descriptor) = &receipt.payload.history_sidecar {
            let public = destination.join(&descriptor.relative_path);
            let bytes = fs::read(&public).unwrap();
            assert_eq!(i64::try_from(bytes.len()).unwrap(), descriptor.byte_count);
            assert_eq!(sha256_hex(&bytes), descriptor.sha256);
            let sidecar: ExportHistoryFileReceipt = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(
                Some(sidecar.history_observation()),
                expected_history.as_ref()
            );
            assert_eq!(sidecar.artifacts().len(), 1);
            let artifact = &sidecar.artifacts()[0];
            assert_eq!(artifact.relative_path, "daily.md");
            assert_eq!(artifact.write_mode, mode);
            assert_eq!(artifact.generated_byte_count, manifest.byte_count);
            assert_eq!(artifact.generated_sha256, manifest.sha256);
            assert_eq!(
                artifact.committed_sha256,
                sha256_hex(&fs::read(destination.join("daily.md")).unwrap())
            );
            if !missing {
                assert_ne!(artifact.generated_sha256, artifact.committed_sha256);
            }
        }

        let reopened = FileReceiver::new(layout, jobs.clone());
        assert_eq!(reopened.receipt(job_id.0).unwrap(), receipt);
        let wire: serde_json::Value =
            serde_json::from_slice(&fs::read(&receipt.response_path).unwrap()).unwrap();
        assert_eq!(wire.get("history_observation").is_some(), observed);
        assert_eq!(wire.get("history_sidecar").is_some(), observed);

        let committed = load_journal(
            &reopened
                .session_directory(job_id.0)
                .unwrap()
                .join("file-journal.json"),
        )
        .unwrap();
        observe(&reopened.layout, &committed, &receipt);

        if observed {
            let path = reopened
                .session_directory(job_id.0)
                .unwrap()
                .join("file-journal.json");
            let original = fs::read(&path).unwrap();
            let mut changed = load_journal(&path).unwrap();
            let mut evidence =
                serde_json::to_value(changed.accepted.history_observation.as_ref().unwrap())
                    .unwrap();
            evidence["observation_id"] = json!(Uuid::new_v4().to_string());
            changed.accepted.history_observation = Some(serde_json::from_value(evidence).unwrap());
            save_journal(&reopened.layout, &changed).unwrap();
            assert!(
                load_journal(&path).is_ok(),
                "replacement evidence remains internally valid"
            );
            assert!(
                reopened.receipt(job_id.0).is_err(),
                "finalized evidence cannot be relabelled"
            );
            changed = serde_json::from_slice(&original).unwrap();
            changed.request.created_at += chrono::Duration::seconds(1);
            changed.session.request_fingerprint = request_fingerprint(&changed.request).unwrap();
            let mut evidence =
                serde_json::to_value(changed.accepted.history_observation.as_ref().unwrap())
                    .unwrap();
            evidence["request_binding_sha256"] = json!(changed.session.request_fingerprint.sha256);
            changed.accepted.history_observation = Some(serde_json::from_value(evidence).unwrap());
            save_journal(&reopened.layout, &changed).unwrap();
            assert!(load_journal(&path).is_ok());
            assert!(
                reopened.receipt(job_id.0).is_err(),
                "another request cannot relabel finalized files"
            );
            changed = serde_json::from_slice(&original).unwrap();
            changed.accepted.history_observation = None;
            changed.version = LEGACY_JOURNAL_VERSION;
            save_journal(&reopened.layout, &changed).unwrap();
            assert_eq!(load_journal(&path).is_ok(), !scoped);
            assert!(
                reopened.receipt(job_id.0).is_err(),
                "a downgrade cannot erase finalized evidence"
            );
            fs::write(&path, original).unwrap();
            assert_eq!(reopened.receipt(job_id.0).unwrap(), receipt);
            assert_eq!(fs::read(destination.join("daily.md")).unwrap(), expected);
            let descriptor = receipt.payload.history_sidecar.as_ref().unwrap();
            let private = receipt
                .response_path
                .parent()
                .unwrap()
                .join("file-history-receipt.json");
            let saved_private = fs::read(&private).unwrap();
            fs::write(&private, b"tampered").unwrap();
            assert!(reopened.receipt(job_id.0).is_err());
            fs::write(&private, saved_private).unwrap();
            assert_eq!(reopened.receipt(job_id.0).unwrap(), receipt);

            let public = destination.join(&descriptor.relative_path);
            fs::write(&public, b"changed by owner").unwrap();
            assert!(
                receiver.finalize(&finalize).is_err(),
                "metadata collision must never be overwritten"
            );
            assert_eq!(fs::read(&public).unwrap(), b"changed by owner");
            assert_eq!(fs::read(destination.join("daily.md")).unwrap(), expected);
            // The historical receipt remains available even when destination
            // files subsequently change; its sidecar descriptor pins original bytes.
            assert_eq!(reopened.receipt(job_id.0).unwrap(), receipt);

            #[cfg(unix)]
            {
                let outside = temporary.path().join("outside.json");
                fs::write(&outside, b"outside sentinel").unwrap();
                fs::remove_file(&public).unwrap();
                std::os::unix::fs::symlink(&outside, &public).unwrap();
                let saved = load_journal(&path).unwrap();
                receiver
                    .prepare(saved.request, saved.accepted, saved.session)
                    .unwrap();
                assert!(receiver.finalize(&finalize).is_err());
                assert_eq!(fs::read(outside).unwrap(), b"outside sentinel");
            }
        }
    }

    #[path = "direct_v1_file_receipt_oracle.rs"]
    mod file_receipt_oracle;

    #[path = "direct_v1_file_commit_oracle.rs"]
    pub(super) mod commit_replay_oracle;

    #[path = "direct_v1_file_admission_oracle.rs"]
    mod file_admission_oracle;

    #[test]
    fn source_neutral_destination_adapter_is_idempotent() {
        let temporary = TempDir::new().unwrap();
        let destination_path = temporary.path().join("destination");
        fs::create_dir(&destination_path).unwrap();
        fs::write(destination_path.join("daily.md"), b"old").unwrap();
        let source = temporary.path().join("source.md");
        let stage = temporary.path().join("stage.md");
        fs::write(&source, b"fresh").unwrap();

        let destination = GeneratedDestination::open(&destination_path).unwrap();
        assert!(is_sha256(&destination.binding_sha256().unwrap()));
        assert!(
            destination
                .validate_stage_admission("daily.md", 5, FileWriteMode::Append, 2)
                .is_ok()
        );
        assert!(
            destination
                .validate_stage_admission("missing/daily.md", 5, FileWriteMode::Append, 2)
                .is_ok()
        );
        assert!(!destination_path.join("missing").exists());
        fs::write(destination_path.join("daily.md"), b"grew after admission").unwrap();
        assert!(
            destination
                .prepare_stage(
                    "daily.md",
                    &source,
                    &stage,
                    healthmd_protocol::v2::FileWriteMode::Append,
                )
                .is_err()
        );
        fs::write(destination_path.join("daily.md"), b"old").unwrap();
        let prepared = destination
            .prepare_stage(
                "daily.md",
                &source,
                &stage,
                healthmd_protocol::v2::FileWriteMode::Append,
            )
            .unwrap();
        fs::write(&stage, b"tampered after preparation").unwrap();
        assert!(
            destination
                .install_stage(
                    "daily.md",
                    &stage,
                    prepared.before_sha256.as_deref(),
                    &prepared.after_sha256,
                )
                .is_err()
        );
        assert_eq!(fs::read(destination_path.join("daily.md")).unwrap(), b"old");
        let prepared = destination
            .prepare_stage(
                "daily.md",
                &source,
                &stage,
                healthmd_protocol::v2::FileWriteMode::Append,
            )
            .unwrap();
        destination
            .install_stage(
                "daily.md",
                &stage,
                prepared.before_sha256.as_deref(),
                &prepared.after_sha256,
            )
            .unwrap();
        destination
            .install_stage(
                "daily.md",
                &stage,
                prepared.before_sha256.as_deref(),
                &prepared.after_sha256,
            )
            .unwrap();
        assert_eq!(
            fs::read(destination_path.join("daily.md")).unwrap(),
            b"old\n\nfresh"
        );
    }

    #[test]
    fn traversal_and_symlink_ancestors_are_rejected() {
        assert!(validate_generated_relative_path("../outside").is_err());
        assert!(validate_generated_relative_path("/absolute").is_err());
        assert!(generated_paths_conflict("Café.md", "CAFE\u{301}.MD"));
        #[cfg(unix)]
        {
            let temporary = TempDir::new().unwrap();
            let root = Dir::open_ambient_dir(temporary.path(), ambient_authority()).unwrap();
            std::os::unix::fs::symlink("/tmp", temporary.path().join("link")).unwrap();
            assert!(open_safe_parent(root, Path::new("link/escape.json")).is_err());
            std::os::unix::fs::symlink("/etc/passwd", temporary.path().join("file-link")).unwrap();
            let root = Dir::open_ambient_dir(temporary.path(), ambient_authority()).unwrap();
            assert!(digest_cap_file(&root, Path::new("file-link")).is_err());

            fs::write(temporary.path().join("destination.md"), b"concurrent").unwrap();
            fs::write(temporary.path().join(".stage.tmp"), b"generated").unwrap();
            assert!(
                exchange_existing_stage(
                    &root,
                    ".stage.tmp",
                    Path::new("destination.md"),
                    &sha256_hex(b"original")
                )
                .is_err()
            );
            assert_eq!(
                fs::read(temporary.path().join("destination.md")).unwrap(),
                b"concurrent"
            );
            assert!(!temporary.path().join(".stage.tmp").exists());
        }
        assert!(checked_byte_total([i64::MAX, 1]).is_err());
    }
}

// Deterministic synthetic root rebinding tests; no user data or credential stores are opened.
// Public GeneratedDestination.current_digest is the operation under test.
#[cfg(all(test, unix))]
mod migration_root_race {
    use super::*;
    use std::{cell::RefCell, sync::mpsc, time::Duration};

    const ORIGINAL: &[u8] = b"synthetic bound root artifact\n";
    const REPLACEMENT: &[u8] = b"synthetic replacement root artifact\n";
    thread_local! {
        static BARRIER: RefCell<Option<(mpsc::Sender<()>, mpsc::Receiver<()>)>> = const { RefCell::new(None) };
    }
    pub(super) fn after_identity_check() {
        BARRIER.with(|slot| {
            if let Some((reached, resume)) = slot.borrow_mut().take() {
                reached
                    .send(())
                    .expect("synthetic identity barrier receiver");
                resume
                    .recv_timeout(Duration::from_secs(5))
                    .expect("synthetic identity barrier timeout");
            }
        });
    }

    fn exercise(symlink: bool) {
        let mut builder = tempfile::Builder::new();
        builder.prefix("bound-root-race-");
        let fixture = match std::env::var_os("HMD_FS_RACE_TMP_ROOT") {
            Some(parent) => builder.tempdir_in(parent),
            None => builder.tempdir(),
        }
        .unwrap();
        let root = fixture.path().join("root");
        let retired = fixture.path().join("original-root");
        let replacement = fixture.path().join("replacement-root");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&replacement).unwrap();
        fs::write(root.join("artifact.bin"), ORIGINAL).unwrap();
        fs::write(replacement.join("artifact.bin"), REPLACEMENT).unwrap();
        let destination = GeneratedDestination::open(&root).unwrap();
        // Establish ordinary production read behavior before the forced interleaving.
        assert!(destination.current_digest("artifact.bin").unwrap() == Some(sha256_hex(ORIGINAL)));
        let (reached_tx, reached_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let result = std::thread::scope(|scope| {
            let worker = scope.spawn(move || {
                BARRIER.with(|slot| *slot.borrow_mut() = Some((reached_tx, resume_rx)));
                destination.current_digest("artifact.bin")
            });
            reached_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("production identity check did not reach barrier");
            // Only after ensure_identity returned success, before the ambient root is opened.
            fs::rename(&root, &retired).unwrap();
            if symlink {
                std::os::unix::fs::symlink(&replacement, &root).unwrap();
            } else {
                fs::rename(&replacement, &root).unwrap();
            }
            resume_tx.send(()).unwrap();
            worker.join().expect("synthetic read worker failed")
        });
        let outcome = match result {
            Ok(Some(value)) if value == sha256_hex(ORIGINAL) => "original_bound_root",
            Ok(Some(value)) if value == sha256_hex(REPLACEMENT) => "replacement_root",
            Err(ClientError::InvalidTransfer(message))
                if message == "destination identity changed" =>
            {
                "identity_rejected"
            }
            _ => "unexpected_outcome",
        };
        // No paths, data, system IDs, native-error payloads or actual file digests in the report.
        eprintln!("synthetic_root_race symlink={symlink} outcome={outcome}");
        assert!(fs::read(retired.join("artifact.bin")).unwrap() == ORIGINAL);
        assert!(fs::read(root.join("artifact.bin")).unwrap() == REPLACEMENT);
        assert!(
            matches!(outcome, "original_bound_root" | "identity_rejected"),
            "production read crossed the validated root capability boundary"
        );
    }

    // Expected RED on the unchanged incumbent; no golden is changed to accept replacement reads.
    #[test]
    fn migration_root_race_regular_rebinding_cannot_read_replacement() {
        exercise(false);
    }
    #[test]
    fn migration_root_race_symlink_rebinding_cannot_read_replacement() {
        exercise(true);
    }
}

#[cfg(all(test, unix))]
mod migration_root_write_race {
    use super::*;
    use std::{cell::RefCell, sync::mpsc, time::Duration};

    const OLD: &[u8] = b"synthetic identical preinstall target\n";
    const STAGED: &[u8] = b"synthetic capability-bound replacement\n";
    #[derive(Clone, Copy, PartialEq)]
    enum Point {
        Identity,
        OpenRoot,
    }
    type Barrier = (Point, mpsc::Sender<()>, mpsc::Receiver<()>);
    thread_local! {
        static BARRIER: RefCell<Option<Barrier>> = const { RefCell::new(None) };
    }
    fn pause(point: Point) {
        BARRIER.with(|slot| {
            let matches = slot.borrow().as_ref().is_some_and(|value| value.0 == point);
            if matches {
                let (_, reached, resume) = slot.borrow_mut().take().unwrap();
                reached.send(()).expect("synthetic write barrier receiver");
                resume
                    .recv_timeout(Duration::from_secs(5))
                    .expect("synthetic write barrier timeout");
            }
        });
    }
    pub(super) fn after_identity_check() {
        pause(Point::Identity);
    }
    pub(super) fn after_open_root() {
        pause(Point::OpenRoot);
    }

    fn no_install_temporary(root: &Path) {
        assert!(
            !fs::read_dir(root)
                .unwrap()
                .filter_map(Result::ok)
                .any(|entry| entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".healthmd-")),
            "synthetic unexpected install temporary"
        );
    }
    fn outcome(result: &Result<(), ClientError>, original: &[u8], other: &[u8]) -> &'static str {
        let rejected = matches!(result, Err(ClientError::InvalidTransfer(message)) if message == "destination identity changed");
        if other == STAGED {
            "replacement_written"
        } else if result.is_ok() && original == STAGED {
            "original_bound_written"
        } else if rejected && original == OLD && other == OLD {
            "identity_rejected"
        } else {
            "unexpected_outcome"
        }
    }
    fn exercise(symlink: bool, point: Point) {
        let mut builder = tempfile::Builder::new();
        builder.prefix("install-root-race-");
        let fixture = if let Some(parent) = std::env::var_os("HMD_FS_WRITE_RACE_TMP_ROOT") {
            builder.tempdir_in(parent).unwrap()
        } else {
            builder.tempdir().unwrap()
        };
        let root = fixture.path().join("root");
        let retired = fixture.path().join("original-root");
        let replacement = fixture.path().join("replacement-root");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&replacement).unwrap();
        // Identical old contents make the before-digest guard insufficient to hide the root race.
        fs::write(root.join("artifact.bin"), OLD).unwrap();
        fs::write(replacement.join("artifact.bin"), OLD).unwrap();
        let source = fixture.path().join("source.bin");
        let stage = fixture.path().join("stage.bin");
        fs::write(&source, STAGED).unwrap();
        let destination = GeneratedDestination::open(&root).unwrap();
        let prepared = destination
            .prepare_stage(
                "artifact.bin",
                &source,
                &stage,
                healthmd_protocol::v2::FileWriteMode::Overwrite,
            )
            .unwrap();
        assert!(prepared.before_sha256.as_deref() == Some(sha256_hex(OLD).as_str()));
        assert!(prepared.after_sha256 == sha256_hex(STAGED));
        let before = prepared.before_sha256;
        let after = prepared.after_sha256;
        let worker_stage = stage.clone();
        let worker_before = before.clone();
        let worker_after = after.clone();
        let (reached_tx, reached_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let (result, destination) = std::thread::scope(|scope| {
            let worker = scope.spawn(move || {
                BARRIER.with(|slot| *slot.borrow_mut() = Some((point, reached_tx, resume_rx)));
                let result = destination.install_stage(
                    "artifact.bin",
                    &worker_stage,
                    worker_before.as_deref(),
                    &worker_after,
                );
                (result, destination)
            });
            reached_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("production write did not reach selected barrier");
            fs::rename(&root, &retired).unwrap();
            if symlink {
                std::os::unix::fs::symlink(&replacement, &root).unwrap();
            } else {
                fs::rename(&replacement, &root).unwrap();
            }
            resume_tx.send(()).unwrap();
            worker.join().expect("synthetic write worker failed")
        });
        let original = fs::read(retired.join("artifact.bin")).unwrap();
        let other = fs::read(root.join("artifact.bin")).unwrap();
        let rejected = matches!(&result, Err(ClientError::InvalidTransfer(message)) if message == "destination identity changed");
        let outcome = outcome(&result, &original, &other);
        eprintln!(
            "synthetic_install_root_race symlink={symlink} after_open={} outcome={outcome}",
            point == Point::OpenRoot
        );
        assert!(fs::read(&source).unwrap() == STAGED);
        assert!(fs::read(&stage).unwrap() == STAGED);
        no_install_temporary(&root);
        no_install_temporary(&retired);
        assert!(
            other == OLD,
            "production install wrote into the replacement root"
        );
        if point == Point::Identity {
            assert!(
                rejected && original == OLD,
                "preopen replacement did not fail closed"
            );
        } else {
            assert!(
                result.is_ok() && original == STAGED,
                "postopen install did not use original capability"
            );
            // Restore only these owned fixture names and prove the same descriptor replays
            // through the public API without source/stage bytes.
            if symlink {
                fs::remove_file(&root).unwrap();
            } else {
                fs::rename(&root, &replacement).unwrap();
            }
            fs::rename(&retired, &root).unwrap();
            fs::remove_file(&source).unwrap();
            fs::remove_file(&stage).unwrap();
            destination
                .install_stage("artifact.bin", &stage, before.as_deref(), &after)
                .unwrap();
            assert!(fs::read(root.join("artifact.bin")).unwrap() == STAGED);
            assert!(fs::read(replacement.join("artifact.bin")).unwrap() == OLD);
            no_install_temporary(&root);
        }
    }
    #[test]
    fn migration_install_preopen_regular_rebinding_cannot_write_replacement() {
        exercise(false, Point::Identity);
    }
    #[test]
    fn migration_install_preopen_symlink_rebinding_cannot_write_replacement() {
        exercise(true, Point::Identity);
    }
    #[test]
    fn migration_install_postopen_regular_keeps_original_capability_and_replays() {
        exercise(false, Point::OpenRoot);
    }
    #[test]
    fn migration_install_postopen_symlink_keeps_original_capability_and_replays() {
        exercise(true, Point::OpenRoot);
    }
}

#[cfg(all(test, unix))]
mod migration_stage_root_race {
    use super::*;
    use std::{cell::RefCell, sync::mpsc, time::Duration};

    const ORIGINAL: &[u8] = b"synthetic bound stage input";
    const OTHER: &[u8] = b"synthetic unbound stage input";
    const SOURCE: &[u8] = b"synthetic incoming artifact with a bounded longer payload";
    #[derive(Clone, Copy, PartialEq)]
    enum Point {
        Identity,
        OpenRoot,
    }
    type Barrier = (Point, mpsc::Sender<()>, mpsc::Receiver<()>);
    thread_local! {
        static BARRIER: RefCell<Option<Barrier>> = const { RefCell::new(None) };
    }
    fn pause(point: Point) {
        BARRIER.with(|slot| {
            if slot.borrow().as_ref().is_some_and(|value| value.0 == point) {
                let (_, reached, resume) = slot.borrow_mut().take().unwrap();
                reached.send(()).expect("synthetic stage barrier receiver");
                resume
                    .recv_timeout(Duration::from_secs(5))
                    .expect("synthetic stage barrier timeout");
            }
        });
    }
    pub(super) fn after_identity_check() {
        pause(Point::Identity);
    }
    pub(super) fn after_open_root() {
        pause(Point::OpenRoot);
    }
    fn expected(base: &[u8], android: bool) -> Vec<u8> {
        [base, if android { b"\n" } else { b"\n\n" }, SOURCE].concat()
    }
    struct Fixture {
        temporary: tempfile::TempDir,
        root: PathBuf,
        retired: PathBuf,
        replacement: PathBuf,
        source: PathBuf,
        stage: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let mut builder = tempfile::Builder::new();
            builder.prefix("stage-root-capability-");
            let temporary = match std::env::var_os("HMD_STAGE_RACE_TMP_ROOT") {
                Some(parent) => builder.tempdir_in(parent),
                None => builder.tempdir(),
            }
            .unwrap();
            let root = temporary.path().join("root");
            let replacement = temporary.path().join("replacement");
            fs::create_dir(&root).unwrap();
            fs::create_dir(&replacement).unwrap();
            fs::write(root.join("artifact.bin"), ORIGINAL).unwrap();
            fs::write(replacement.join("artifact.bin"), OTHER).unwrap();
            let source = temporary.path().join("source.bin");
            fs::write(&source, SOURCE).unwrap();
            Self {
                retired: temporary.path().join("retired"),
                stage: temporary.path().join("private-stage.bin"),
                temporary,
                root,
                replacement,
                source,
            }
        }
        fn verify_baselines(&self, android: bool) {
            let probe = self.temporary.path().join("baseline-private-stage.bin");
            for (root, base) in [
                (self.root.as_path(), ORIGINAL),
                (self.replacement.as_path(), OTHER),
            ] {
                let destination = GeneratedDestination::open(root).unwrap();
                let descriptor = if android {
                    destination.prepare_android_stage(
                        "artifact.bin",
                        &self.source,
                        &probe,
                        healthmd_protocol::v2::FileWriteMode::Append,
                    )
                } else {
                    destination.prepare_stage(
                        "artifact.bin",
                        &self.source,
                        &probe,
                        healthmd_protocol::v2::FileWriteMode::Append,
                    )
                }
                .expect("Synthetic append fixture must satisfy existing admission limits");
                let bytes = expected(base, android);
                assert!(fs::read(&probe).unwrap() == bytes);
                assert!(descriptor.before_sha256.as_deref() == Some(sha256_hex(base).as_str()));
                assert!(descriptor.after_sha256 == sha256_hex(&bytes));
                fs::remove_file(&probe).unwrap();
            }
        }
        fn rebind(&self, symlink: bool) {
            fs::rename(&self.root, &self.retired).unwrap();
            if symlink {
                std::os::unix::fs::symlink(&self.replacement, &self.root).unwrap();
            } else {
                fs::rename(&self.replacement, &self.root).unwrap();
            }
        }
        fn verify(
            &self,
            result: Result<GeneratedStage, ClientError>,
            point: Point,
            android: bool,
            symlink: bool,
        ) {
            let staged = fs::read(&self.stage).ok();
            let rejected = matches!(&result, Err(ClientError::InvalidTransfer(message)) if message == "destination identity changed");
            let bound = expected(ORIGINAL, android);
            let outcome = if staged.as_deref() == Some(expected(OTHER, android).as_slice()) {
                "replacement_staged"
            } else if result.is_ok() && staged.as_deref() == Some(bound.as_slice()) {
                "original_capability_staged"
            } else if rejected && staged.is_none() {
                "identity_rejected"
            } else {
                "unexpected_outcome"
            };
            eprintln!(
                "synthetic_stage_root android={android} symlink={symlink} after_open={} outcome={outcome}",
                point == Point::OpenRoot
            );
            assert!(fs::read(self.retired.join("artifact.bin")).unwrap() == ORIGINAL);
            assert!(fs::read(self.root.join("artifact.bin")).unwrap() == OTHER);
            assert!(fs::read(&self.source).unwrap() == SOURCE);
            if point == Point::Identity {
                assert!(
                    rejected && staged.is_none(),
                    "preopen rebinding read an unbound root into a private stage"
                );
            } else {
                let descriptor =
                    result.expect("held original capability must prepare successfully");
                assert!(
                    staged.as_deref() == Some(bound.as_slice()),
                    "postopen preparation did not read held original capability"
                );
                assert!(descriptor.before_sha256.as_deref() == Some(sha256_hex(ORIGINAL).as_str()));
                assert!(descriptor.after_sha256 == sha256_hex(&bound));
            }
        }
    }
    fn exercise(android: bool, symlink: bool, point: Point) {
        let fixture = Fixture::new();
        fixture.verify_baselines(android);
        let destination = GeneratedDestination::open(&fixture.root).unwrap();
        let source = fixture.source.clone();
        let stage = fixture.stage.clone();
        let (reached_tx, reached_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let result = std::thread::scope(|scope| {
            let worker = scope.spawn(move || {
                BARRIER.with(|slot| *slot.borrow_mut() = Some((point, reached_tx, resume_rx)));
                if android {
                    destination.prepare_android_stage(
                        "artifact.bin",
                        &source,
                        &stage,
                        healthmd_protocol::v2::FileWriteMode::Append,
                    )
                } else {
                    destination.prepare_stage(
                        "artifact.bin",
                        &source,
                        &stage,
                        healthmd_protocol::v2::FileWriteMode::Append,
                    )
                }
            });
            reached_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("production preparation did not reach selected barrier");
            fixture.rebind(symlink);
            resume_tx.send(()).unwrap();
            worker.join().expect("synthetic stage worker failed")
        });
        fixture.verify(result, point, android, symlink);
    }
    #[test]
    fn standard_preopen_regular_rejects_unbound_stage_input() {
        exercise(false, false, Point::Identity);
    }
    #[test]
    fn standard_preopen_symlink_rejects_unbound_stage_input() {
        exercise(false, true, Point::Identity);
    }
    #[test]
    fn android_preopen_regular_rejects_unbound_stage_input() {
        exercise(true, false, Point::Identity);
    }
    #[test]
    fn android_preopen_symlink_rejects_unbound_stage_input() {
        exercise(true, true, Point::Identity);
    }
    #[test]
    fn standard_postopen_regular_reads_held_original() {
        exercise(false, false, Point::OpenRoot);
    }
    #[test]
    fn standard_postopen_symlink_reads_held_original() {
        exercise(false, true, Point::OpenRoot);
    }
    #[test]
    fn android_postopen_regular_reads_held_original() {
        exercise(true, false, Point::OpenRoot);
    }
    #[test]
    fn android_postopen_symlink_reads_held_original() {
        exercise(true, true, Point::OpenRoot);
    }
}

#[cfg(all(test, unix))]
mod migration_scoped_note_root_binding {
    use super::*;
    use std::{cell::RefCell, sync::mpsc, time::Duration};

    const RELATIVE: &str = "Daily/2026-07-23.md";
    #[derive(Clone, Copy, PartialEq)]
    enum Point {
        BeforeFirst,
        AfterFirst,
        BeforeSecond,
        AfterSecond,
    }
    impl Point {
        fn label(self) -> &'static str {
            match self {
                Self::BeforeFirst => "before_first",
                Self::AfterFirst => "after_first",
                Self::BeforeSecond => "before_second",
                Self::AfterSecond => "after_second",
            }
        }
    }
    type Barrier = (Point, mpsc::Sender<()>, mpsc::Receiver<()>);
    thread_local! {
        static BARRIER: RefCell<Option<Barrier>> = const { RefCell::new(None) };
    }
    fn pause(point: Point) {
        BARRIER.with(|slot| {
            if slot.borrow().as_ref().is_some_and(|value| value.0 == point) {
                let (_, reached, resume) = slot.borrow_mut().take().unwrap();
                reached.send(()).expect("synthetic note barrier receiver");
                resume
                    .recv_timeout(Duration::from_secs(5))
                    .expect("synthetic note barrier timeout");
            }
        });
    }
    pub(super) fn before_first_open() {
        pause(Point::BeforeFirst);
    }
    pub(super) fn after_first_open() {
        pause(Point::AfterFirst);
    }
    pub(super) fn before_second_open() {
        pause(Point::BeforeSecond);
    }
    pub(super) fn after_second_open() {
        pause(Point::AfterSecond);
    }

    fn policy(create: bool) -> ScopedDailyNotePolicy {
        ScopedDailyNotePolicy {
            version: 1,
            record_profile: "apple-v11".into(),
            owner_date: "2026-07-23".into(),
            calendar_timezone: "UTC".into(),
            create_if_missing: create,
            inject_sections: true,
        }
    }
    struct Fixture {
        _temporary: Option<tempfile::TempDir>,
        base: PathBuf,
        root: PathBuf,
        retired: PathBuf,
        replacement: PathBuf,
        source: PathBuf,
        stage: PathBuf,
        original_note: Option<Vec<u8>>,
        replacement_note: Vec<u8>,
    }
    impl Fixture {
        fn new(existing: bool) -> Self {
            let mut builder = tempfile::Builder::new();
            builder.prefix("scoped-note-root-");
            let (temporary, base) = match std::env::var_os("HMD_SCOPED_NOTE_RACE_TMP_ROOT") {
                Some(parent) => (None, builder.tempdir_in(parent).unwrap().keep()),
                None => {
                    let temporary = builder.tempdir().unwrap();
                    let base = temporary.path().to_path_buf();
                    (Some(temporary), base)
                }
            };
            let root = base.join("bound-vault");
            let replacement = base.join("replacement-vault");
            fs::create_dir(&root).unwrap();
            fs::create_dir(&replacement).unwrap();
            let personal = crate::test_support::personal_journal().into_bytes();
            let original_note = existing.then_some(personal.clone());
            if existing {
                fs::create_dir(root.join("Daily")).unwrap();
                fs::write(root.join(RELATIVE), &personal).unwrap();
            }
            let mut replacement_note = personal;
            replacement_note.extend_from_slice(b"\nSynthetic replacement-only journal.\n");
            fs::create_dir(replacement.join("Daily")).unwrap();
            fs::write(replacement.join(RELATIVE), &replacement_note).unwrap();
            fs::write(
                replacement.join("sentinel.bin"),
                b"synthetic untouched sentinel",
            )
            .unwrap();
            let source = base.join("owned-patch.md");
            fs::write(&source, crate::test_support::scoped_note_patch(false)).unwrap();
            Self {
                _temporary: temporary,
                retired: base.join("retired-bound-vault"),
                stage: base.join("private-output.stage"),
                base,
                root,
                replacement,
                source,
                original_note,
                replacement_note,
            }
        }
        // Exact positive expected bytes are produced by an unchanged real native operation
        // against a separate fresh root, never authored/spliced from a successor renderer.
        fn baseline(&self, create: bool) -> (GeneratedNoteStage, Option<Vec<u8>>) {
            let path = self.base.join("control-vault");
            fs::create_dir(&path).unwrap();
            if let Some(note) = &self.original_note {
                fs::create_dir(path.join("Daily")).unwrap();
                fs::write(path.join(RELATIVE), note).unwrap();
            }
            let stage = self.base.join("control-output.stage");
            let bound = GeneratedDestination::open(&path).unwrap();
            let result = bound
                .prepare_scoped_note_stage(RELATIVE, &self.source, &stage, &policy(create))
                .unwrap();
            (result, fs::read(stage).ok())
        }
        fn swap(&self, symlink: bool) {
            fs::rename(&self.root, &self.retired).unwrap();
            if symlink {
                std::os::unix::fs::symlink(&self.replacement, &self.root).unwrap();
            } else {
                fs::rename(&self.replacement, &self.root).unwrap();
            }
        }
        fn replacement_path(&self, symlink: bool) -> &Path {
            if symlink {
                &self.replacement
            } else {
                &self.root
            }
        }
        fn witness(
            &self,
            point: Point,
            symlink: bool,
            result: &Result<GeneratedNoteStage, ClientError>,
        ) {
            let outcome = match result {
                Err(error) if error.to_string().contains("destination identity changed") => {
                    "identity_rejected"
                }
                Err(_) => "other_failure",
                Ok(GeneratedNoteStage::SkippedMissing) => "skipped_missing",
                Ok(GeneratedNoteStage::Ready(_)) => "ready",
            };
            let value = serde_json::json!({
                "point": point.label(), "symlink": symlink, "outcome": outcome,
                "stage_exists": self.stage.exists(),
                "original_note_present": self.retired.join(RELATIVE).exists(),
                "replacement_note_unchanged": fs::read(self.replacement_path(symlink).join(RELATIVE)).ok().as_ref() == Some(&self.replacement_note),
            });
            fs::write(
                self.base.join("observation.json"),
                serde_json::to_vec_pretty(&value).unwrap(),
            )
            .unwrap();
            eprintln!("synthetic scoped-note root observation: {value}");
        }
    }
    fn exercise(point: Point, symlink: bool) {
        let second = matches!(point, Point::BeforeSecond | Point::AfterSecond);
        let fixture = Fixture::new(!second);
        let (expected, expected_bytes) = fixture.baseline(second);
        let bound = GeneratedDestination::open(&fixture.root).unwrap();
        let source = fixture.source.clone();
        let stage = fixture.stage.clone();
        let (reached, reached_receiver) = mpsc::channel();
        let (resume, resume_receiver) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            BARRIER.with(|slot| *slot.borrow_mut() = Some((point, reached, resume_receiver)));
            bound.prepare_scoped_note_stage(RELATIVE, &source, &stage, &policy(second))
        });
        reached_receiver
            .recv_timeout(Duration::from_secs(5))
            .expect("synthetic note point not reached");
        fixture.swap(symlink);
        resume.send(()).unwrap();
        let result = worker.join().unwrap();
        fixture.witness(point, symlink, &result); // Retain actual outcome BEFORE safety assertions.
        assert_eq!(
            fs::read(fixture.retired.join(RELATIVE)).ok(),
            fixture.original_note
        );
        assert_eq!(fixture.retired.join("Daily").exists(), !second);
        assert_eq!(
            fs::read(fixture.replacement_path(symlink).join(RELATIVE)).unwrap(),
            fixture.replacement_note
        );
        assert_eq!(
            fs::read(fixture.replacement_path(symlink).join("sentinel.bin")).unwrap(),
            b"synthetic untouched sentinel"
        );
        if matches!(point, Point::BeforeFirst | Point::BeforeSecond) {
            assert!(
                result.as_ref().err().is_some_and(|error| error
                    .to_string()
                    .contains("destination identity changed")),
                "opened unbound note root was not rejected: {result:?}"
            );
            assert!(
                !fixture.stage.exists(),
                "unbound note input escaped into stage"
            );
        } else {
            assert_eq!(result.unwrap(), expected);
            assert_eq!(fs::read(&fixture.stage).ok(), expected_bytes);
        }
    }
    #[test]
    fn before_first_regular_rejects_unbound_note() {
        exercise(Point::BeforeFirst, false);
    }
    #[test]
    fn before_first_symlink_rejects_unbound_note() {
        exercise(Point::BeforeFirst, true);
    }
    #[test]
    fn before_second_regular_rejects_unbound_create() {
        exercise(Point::BeforeSecond, false);
    }
    #[test]
    fn before_second_symlink_rejects_unbound_create() {
        exercise(Point::BeforeSecond, true);
    }
    #[test]
    fn after_first_regular_keeps_original_note_capability() {
        exercise(Point::AfterFirst, false);
    }
    #[test]
    fn after_first_symlink_keeps_original_note_capability() {
        exercise(Point::AfterFirst, true);
    }
    #[test]
    fn after_second_regular_keeps_original_create_capability() {
        exercise(Point::AfterSecond, false);
    }
    #[test]
    fn after_second_symlink_keeps_original_create_capability() {
        exercise(Point::AfterSecond, true);
    }
    #[test]
    fn unchanged_missing_existing_only_skips_without_stage_or_parent() {
        let fixture = Fixture::new(false);
        let bound = GeneratedDestination::open(&fixture.root).unwrap();
        assert_eq!(
            bound
                .prepare_scoped_note_stage(
                    RELATIVE,
                    &fixture.source,
                    &fixture.stage,
                    &policy(false)
                )
                .unwrap(),
            GeneratedNoteStage::SkippedMissing
        );
        assert!(!fixture.root.join("Daily").exists());
        assert!(!fixture.stage.exists());
    }
}
