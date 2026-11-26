use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{self, BufRead as _, BufReader, Read as _, Write as _},
    path::{Path, PathBuf},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use chrono::Utc;
use healthmd_protocol::{
    TRANSFER_FRAME_BYTES,
    encoding::canonical_json,
    transfer::{decode_binary_chunk, is_sha256, sha256_hex},
    v2::{
        self, ArtifactKind, ArtifactManifest, ProductId, TransferChunkAcknowledgement,
        TransferDisposition, TransferDispositionKind, TransferFinalAcknowledgement,
        TransferFinalize, TransferOpen, TransferPartitionAcknowledgement,
        TransferPartitionComplete, TransferSession,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json, value::RawValue};
use sha2::{Digest as _, Sha256};
use tempfile::NamedTempFile;
use uuid::Uuid;

use crate::{
    ClientError,
    file_receiver::{
        GeneratedDestination, GeneratedNoteStage, MAXIMUM_SCOPED_NOTE_BYTES, is_source_date,
        v2_write_mode,
    },
    generated_path::{generated_paths_conflict, validate_generated_relative_path},
    job::JobState,
    limits::{
        MAXIMUM_DURABLE_JSON_BYTES, MAXIMUM_PARTITIONS_PER_JOB, StorageReservation,
        ensure_job_bytes, prepare_private_directory, read_bounded, reserve_materialization_storage,
        reserve_partition_capacity, reserve_private_storage,
    },
    storage::StorageLayout,
    v2_job::{V2JobStore, V2ResponseArtifact},
};

#[path = "v2_destination_binding.rs"]
mod destination_binding;
use destination_binding::{DestinationUse, open_bound};
#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
#[path = "v2_destination_binding_tests.rs"]
mod destination_identity;

#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
#[path = "v2_manifest_admission_tests.rs"]
mod manifest_admission_tests;
#[cfg(test)]
#[path = "v2_manifest_admission_witness.rs"]
mod manifest_admission_witness;

#[path = "v2_session_binding.rs"]
mod session_binding;
#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
#[path = "v2_session_binding_tests.rs"]
mod session_binding_tests;

#[path = "v2_partition_admission.rs"]
mod partition_admission;
#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
#[path = "v2_partition_admission_tests.rs"]
mod partition_admission_tests;

#[path = "v2_partition_progress.rs"]
mod partition_progress;
#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
#[path = "v2_partition_progress_tests.rs"]
mod partition_progress_tests;

#[path = "v2_finalization.rs"]
mod finalization;
#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
#[path = "v2_finalization_tests.rs"]
mod finalization_tests;

const LEGACY_JOURNAL_VERSION: u16 = 2;
const JOURNAL_VERSION: u16 = 3;
const MAXIMUM_NDJSON_LINE_BYTES: u64 = 64 * 1_024 * 1_024;
pub(crate) const MAXIMUM_IN_MEMORY_JSON_BYTES: u64 = 64 * 1_024 * 1_024;
#[cfg(any(test, feature = "private-android-typescript"))]
const GENERATED_PATH_PAGE_SIZE: usize = 32;

#[cfg(test)]
tokio::task_local! {
    pub(crate) static SYNTHETIC_GENERATED_FILE_CUT: Uuid;
    pub(crate) static SYNTHETIC_GENERATED_FILE_ACTION: (Uuid, std::cell::Cell<Option<GeneratedFileCommitAction>>);
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct CommitPlan {
    artifact_id: Uuid,
    relative_path: String,
    before_sha256: Option<String>,
    after_sha256: String,
    stage_path: String,
    committed: bool,
}

struct PreparedGeneratedCommit {
    plan: CommitPlan,
    stage: PathBuf,
    #[cfg(any(test, feature = "private-android-typescript"))]
    source: PathBuf,
    current: Option<String>,
    action: GeneratedFileCommitAction,
}

#[cfg(any(test, feature = "private-android-typescript"))]
pub(crate) struct ScopedStageComparison {
    pub(crate) plan: Value,
    pub(crate) inject_sections: bool,
    pub(crate) bytes: usize,
}

#[cfg(any(test, feature = "private-android-typescript"))]
pub(crate) trait GeneratedCommitComparison: Send {
    // Finalization runs inside the MCP backend's Send future, including this reply.
    fn compare(
        &mut self,
        facts: Value,
        scoped: Option<ScopedStageComparison>,
    ) -> impl std::future::Future<Output = Result<(), ClientError>> + Send;
}

#[cfg(any(test, feature = "private-android-typescript"))]
pub(crate) enum GeneratedComparisonMode {
    Require {
        scoped: bool,
    },
    #[cfg(unix)]
    ObserveScoped {
        deadline: tokio::time::Instant,
    },
}

#[cfg(any(test, feature = "private-android-typescript"))]
fn generated_commit_facts(
    plan: &CommitPlan,
    current: Option<&str>,
    action: GeneratedFileCommitAction,
) -> Value {
    json!({
        "artifact": plan.artifact_id,
        "beforeSha256": plan.before_sha256,
        "afterSha256": plan.after_sha256,
        "currentSha256": current,
        "action": action,
    })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(test, derive(Deserialize))]
#[cfg_attr(
    any(test, feature = "private-android-typescript"),
    derive(Serialize),
    serde(rename_all = "snake_case")
)]
pub(crate) enum GeneratedFileCommitAction {
    AlreadyInstalled,
    InstallStage,
    DestinationChanged,
}

fn generated_file_commit_action(
    before: Option<&str>,
    after: &str,
    current: Option<&str>,
) -> GeneratedFileCommitAction {
    if current == Some(after) {
        GeneratedFileCommitAction::AlreadyInstalled
    } else if current == before {
        GeneratedFileCommitAction::InstallStage
    } else {
        GeneratedFileCommitAction::DestinationChanged
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct ReceiverJournal {
    version: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    scoped_daily_note_version: Option<i32>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    skipped_notes: BTreeSet<Uuid>,
    request: v2::ExportRequest,
    accepted: v2::ExportAccepted,
    session: TransferSession,
    manifests: BTreeMap<Uuid, ArtifactManifest>,
    committed_partitions: Vec<v2::TransferPartition>,
    commit_plans: BTreeMap<Uuid, CommitPlan>,
    updated_at: chrono::DateTime<Utc>,
}

struct PendingPartition {
    descriptor: v2::TransferPartition,
    path: PathBuf,
    replacement_index: Option<usize>,
    next_sequence: u32,
    received_bytes: u64,
    _storage_reservation: StorageReservation,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct V2ArtifactReceipt {
    pub path: PathBuf,
    pub byte_count: u64,
    pub sha256: String,
    pub status: String,
    pub product_id: ProductId,
}

#[cfg(all(unix, any(test, feature = "private-android-typescript")))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawSnapshotBinding {
    provider_id: String,
    scope: &'static str,
    selected_metric_ids: Vec<String>,
    include_exercise_routes: bool,
    time_zone_id: String,
    start_date: String,
    end_date: String,
    snapshot_status: String,
    logical_sha256: String,
}

#[cfg(all(unix, any(test, feature = "private-android-typescript")))]
impl RawSnapshotBinding {
    fn from_admission(
        request: &v2::ExportRequest,
        accepted: &v2::ExportAccepted,
        manifest: &ArtifactManifest,
    ) -> Option<Self> {
        let v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
            provider_id,
            scope,
            include_exercise_routes,
            ..
        } = &request.product
        else {
            return None;
        };
        if accepted.provider_id.as_ref() != Some(provider_id)
            || manifest.provider_id.as_ref() != Some(provider_id)
        {
            return None;
        }
        let (scope, selected_metric_ids) = match scope {
            v2::RawSnapshotScope::AllAuthorizedSupportedData => {
                ("ALL_AUTHORIZED_SUPPORTED_DATA", Vec::new())
            }
            v2::RawSnapshotScope::SelectedRecordTypes {
                selected_metric_ids,
            } => ("SELECTED_RECORD_TYPES", selected_metric_ids.clone()),
        };
        Some(Self {
            provider_id: provider_id.clone(),
            scope,
            selected_metric_ids,
            include_exercise_routes: *include_exercise_routes,
            time_zone_id: accepted.resolved_range.time_zone_id.clone(),
            start_date: accepted.resolved_range.start_date.clone(),
            end_date: accepted.resolved_range.end_date.clone(),
            snapshot_status: manifest.snapshot_status.clone()?,
            logical_sha256: manifest.logical_checksum_sha256.clone()?,
        })
    }
}

#[cfg(all(unix, any(test, feature = "private-android-typescript")))]
pub(crate) struct RawSnapshotCopySource {
    storage_root: PathBuf,
    directory: PathBuf,
    segments: Vec<RawSnapshotSegment>,
    byte_count: u64,
    sha256: String,
}

#[cfg(all(unix, any(test, feature = "private-android-typescript")))]
impl RawSnapshotCopySource {
    pub(crate) fn published(
        storage_root: PathBuf,
        path: PathBuf,
        byte_count: u64,
        sha256: String,
    ) -> Option<Self> {
        let directory = path.parent()?.to_owned();
        Some(Self {
            storage_root,
            directory,
            segments: vec![RawSnapshotSegment {
                path,
                offset: 0,
                byte_count,
                sha256: sha256.clone(),
            }],
            byte_count,
            sha256,
        })
    }

    /// Use an ordinary quota lease for the optional copy, preserving the materialization
    /// budget reserved for native publication.
    pub(crate) fn copy_to_reserved_file(
        &self,
        deadline: std::time::Instant,
        reservation_bytes: u64,
        cancellation: &tokio_util::sync::CancellationToken,
    ) -> Option<(File, StorageReservation)> {
        self.copy_while(reservation_bytes, |_| Self::active(deadline, cancellation))
    }

    fn active(
        deadline: std::time::Instant,
        cancellation: &tokio_util::sync::CancellationToken,
    ) -> Option<()> {
        (!cancellation.is_cancelled()).then_some(())?;
        ensure_deadline(Some(deadline)).ok()
    }

    fn copy_while(
        &self,
        reservation_bytes: u64,
        mut active: impl FnMut(u64) -> Option<()>,
    ) -> Option<(File, StorageReservation)> {
        use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt as _};
        use cap_std::fs::{Dir, OpenOptions};
        use std::{io::Seek as _, os::unix::fs::MetadataExt as _};

        active(0)?;
        let lease =
            reserve_private_storage(&self.storage_root, &self.directory, reservation_bytes).ok()?;
        active(0)?;
        let directory =
            Dir::open_ambient_dir(&self.directory, cap_std::ambient_authority()).ok()?;
        let mut output = tempfile::tempfile_in(&self.directory).ok()?;
        let mut options = OpenOptions::new();
        options.read(true).follow(FollowSymlinks::No);
        let mut buffer = vec![0; 65_536];
        let mut digest = Sha256::new();
        let mut total = 0_u64;
        for segment in &self.segments {
            let name = segment.path.file_name()?;
            if total != segment.offset || !directory.symlink_metadata(name).ok()?.is_file() {
                return None;
            }
            let file = directory.open_with(name, &options).ok()?.into_std();
            let metadata = file.metadata().ok()?;
            if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() != segment.byte_count
            {
                return None;
            }
            let mut input = file.take(segment.byte_count + 1);
            let mut partition_digest = Sha256::new();
            let mut partition_bytes = 0_u64;
            loop {
                active(total + partition_bytes)?;
                let count = input.read(&mut buffer).ok()?;
                if count == 0 {
                    break;
                }
                partition_bytes += count as u64;
                if partition_bytes > segment.byte_count {
                    return None;
                }
                output.write_all(&buffer[..count]).ok()?;
                partition_digest.update(&buffer[..count]);
                digest.update(&buffer[..count]);
            }
            if partition_bytes != segment.byte_count
                || encode_hex(&partition_digest.finalize()) != segment.sha256
            {
                return None;
            }
            total += partition_bytes;
        }
        if total != self.byte_count || encode_hex(&digest.finalize()) != self.sha256 {
            return None;
        }
        active(total)?;
        output.rewind().ok()?;
        Some((output, lease))
    }
}

#[cfg(all(
    any(unix, all(windows, target_arch = "x86_64")),
    any(test, feature = "private-android-typescript")
))]
pub(crate) struct RawSnapshotSegment {
    pub(crate) path: PathBuf,
    pub(crate) offset: u64,
    pub(crate) byte_count: u64,
    pub(crate) sha256: String,
}

pub struct V2ArtifactReceiver {
    scoped_daily_note_version: Option<i32>,
    layout: StorageLayout,
    jobs: V2JobStore,
    journal: Option<ReceiverJournal>,
    pending: Option<PendingPartition>,
    deadline: Option<std::time::Instant>,
}

impl V2ArtifactReceiver {
    #[cfg(test)]
    pub(crate) fn retained_generated_path_inventory_for_test(
        &self,
        job_id: Uuid,
    ) -> Result<Vec<(Uuid, String)>, ClientError> {
        let path = self
            .layout
            .v2_artifact_spools_dir()
            .join(job_id.to_string())
            .join("receiver-journal.json");
        let journal = load_journal(&path)?;
        validate_persisted_limits(&self.layout, &journal)?;
        if journal.request.job_id != job_id
            || journal.request.product.product_id() != ProductId::GeneratedFilesV1
        {
            return Err(ClientError::UnexpectedMessage);
        }
        journal
            .manifests
            .into_values()
            .map(|manifest| {
                manifest
                    .relative_path
                    .map(|path| (manifest.artifact_id, path))
                    .ok_or(ClientError::UnexpectedMessage)
            })
            .collect()
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn generated_path_page(
        &self,
        offset: usize,
    ) -> Result<Vec<(Uuid, &str)>, ClientError> {
        let journal = self
            .journal
            .as_ref()
            .ok_or(ClientError::UnexpectedMessage)?;
        if journal.request.product.product_id() != ProductId::GeneratedFilesV1
            || offset % GENERATED_PATH_PAGE_SIZE != 0
            || offset > journal.manifests.len()
        {
            return Err(ClientError::UnexpectedMessage);
        }
        journal
            .manifests
            .values()
            .skip(offset)
            .take(GENERATED_PATH_PAGE_SIZE)
            .map(|manifest| {
                let path = manifest
                    .relative_path
                    .as_deref()
                    .ok_or(ClientError::UnexpectedMessage)?;
                Ok((manifest.artifact_id, path))
            })
            .collect()
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn finalization_inventory_page(&self, offset: usize) -> Result<Value, ClientError> {
        self.ensure_before_deadline()?;
        const PAGE_SIZE: usize = 128;
        let journal = self
            .journal
            .as_ref()
            .ok_or(ClientError::UnexpectedMessage)?;
        let partition_count = journal.committed_partitions.len();
        let manifest_count = journal.manifests.len();
        if offset % PAGE_SIZE != 0 || offset > partition_count.max(manifest_count) {
            return Err(ClientError::UnexpectedMessage);
        }
        let partitions: Vec<_> = journal
            .committed_partitions
            .iter()
            .skip(offset)
            .take(PAGE_SIZE)
            .map(|part| (&part.artifact_id, part.byte_count.to_string(), &part.sha256))
            .collect();
        let manifests: Vec<_> = journal
            .manifests
            .values()
            .skip(offset)
            .take(PAGE_SIZE)
            .map(|item| (&item.artifact_id, item.byte_count.to_string()))
            .collect();
        Ok(json!({
            "job": journal.request.job_id,
            "session": journal.session.session_id,
            "offset": offset,
            "partitionCount": partition_count,
            "manifestCount": manifest_count,
            "partitions": partitions,
            "manifests": manifests,
        }))
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn published_finalization(&self, job_id: Uuid) -> Result<Value, ClientError> {
        let journal = self
            .journal
            .as_ref()
            .ok_or(ClientError::UnexpectedMessage)?;
        let record = self.jobs.load(job_id)?;
        if record.state != JobState::AwaitingPeerAcknowledgement
            || record.request.job_id != journal.request.job_id
            || record.session_id != Some(journal.session.session_id)
        {
            return Err(ClientError::UnexpectedMessage);
        }
        let artifact = record
            .response_artifact
            .ok_or(ClientError::UnexpectedMessage)?;
        let mut published = json!({
            "job": record.request.job_id,
            "session": journal.session.session_id,
            "responseBytes": artifact.byte_count.to_string(),
            "responseSha256": artifact.sha256,
            "skipped": !journal.skipped_notes.is_empty(),
        });
        if journal.request.product.product_id() == ProductId::GeneratedFilesV1 {
            published["skippedArtifacts"] = json!(journal.skipped_notes);
        }
        Ok(published)
    }

    #[must_use]
    pub const fn new(layout: StorageLayout, jobs: V2JobStore) -> Self {
        Self {
            scoped_daily_note_version: None,
            layout,
            jobs,
            journal: None,
            pending: None,
            deadline: None,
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

    pub fn set_deadline(&mut self, deadline: std::time::Instant) {
        self.deadline = Some(deadline);
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn session_admission_facts(
        &self,
        request: &v2::ExportRequest,
        accepted: &v2::ExportAccepted,
        session: &TransferSession,
    ) -> Result<Value, ClientError> {
        self.ensure_before_deadline()?;
        let scope = self.scoped_daily_note_version;
        let directory = self
            .layout
            .v2_artifact_spools_dir()
            .join(request.job_id.to_string().to_lowercase());
        let retained = if let Some(saved) = retained_session_for_comparison(&directory)? {
            Some(session_binding::reopen_facts(
                scope, request, accepted, session, &saved, sha256_hex,
            )?)
        } else {
            None
        };
        Ok(json!({
            "initial": session_binding::initial_facts(scope, request, accepted, session),
            "retained": retained,
        }))
    }

    /// Create or reopen an immutable Android transfer session.
    ///
    /// # Errors
    ///
    /// Returns an error when request, acceptance, session, or durable state disagree.
    pub fn prepare(
        &mut self,
        request: v2::ExportRequest,
        accepted: v2::ExportAccepted,
        session: TransferSession,
    ) -> Result<(), ClientError> {
        let scope = self.scoped_daily_note_version;
        session_binding::admit_new(scope, &request, &accepted, &session)?;

        let directory = self.session_directory(request.job_id)?;
        let path = directory.join("receiver-journal.json");
        let journal = if path.exists() {
            let mut persisted = load_journal(&path)?;
            let expected_version =
                session_binding::admit_reopen(scope, &request, &accepted, &session, &persisted)?;
            validate_persisted_limits(&self.layout, &persisted)?;
            if persisted.version != expected_version {
                persisted.version = expected_version;
                save_journal(&self.layout, &persisted)?;
            }
            persisted
        } else {
            let created = ReceiverJournal {
                version: session_binding::journal_version(scope),
                scoped_daily_note_version: scope,
                skipped_notes: BTreeSet::new(),
                request,
                accepted,
                session,
                manifests: BTreeMap::new(),
                committed_partitions: Vec::new(),
                commit_plans: BTreeMap::new(),
                updated_at: Utc::now(),
            };
            save_json(&self.layout.root, &path, &created)?;
            created
        };
        validate_persisted_limits(&self.layout, &journal)?;
        let _ = fs::remove_file(directory.join("pending.partition"));
        self.pending = None;
        self.journal = Some(journal.clone());

        let mut record = self.jobs.load(journal.request.job_id)?;
        if record.state != JobState::AwaitingPeerAcknowledgement {
            record.state = JobState::Preparing;
            record.updated_at = Utc::now();
            record.message = Some("Android accepted the direct export.".into());
        }
        record.peer_binding = Some(journal.session.peer_binding.clone());
        record.session_id = Some(journal.session.session_id);
        self.jobs.save(&record)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn manifest_admission_facts(
        &self,
        manifest: &ArtifactManifest,
    ) -> Result<Value, ClientError> {
        self.ensure_before_deadline()?;
        let journal = self
            .journal
            .as_ref()
            .map(|journal| {
                let others = journal
                    .manifests
                    .iter()
                    .filter(|(id, _)| **id != manifest.artifact_id);
                let other_count = others.clone().count();
                let other_bytes = others
                    .map(|(_, item)| item.byte_count)
                    .try_fold(0_u64, u64::checked_add);
                let mut facts = manifest_journal_facts(journal, manifest)?;
                facts["otherCount"] = json!(other_count);
                facts["otherBytes"] = json!(other_bytes.map(|value| value.to_string()));
                Ok::<_, ClientError>(facts)
            })
            .transpose()?;
        Ok(json!({
            "candidate": manifest_fields(manifest)?,
            "journal": journal,
            "zoneKnown": manifest_zone_known(manifest),
        }))
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn destination_admission_facts(
        &self,
        manifest_id: Option<Uuid>,
    ) -> Result<Value, ClientError> {
        self.ensure_before_deadline()?;
        let journal = self
            .journal
            .as_ref()
            .ok_or(ClientError::UnexpectedMessage)?;
        if journal.request.product.product_id() != ProductId::GeneratedFilesV1 {
            return Err(ClientError::UnexpectedMessage);
        }
        let use_at = match manifest_id {
            Some(id) => manifest_destination_use(journal, id),
            None => DestinationUse::Finalize,
        };
        let record = self.jobs.load(journal.request.job_id)?;
        let mut facts = Value::Null;
        destination_binding::open_bound_observing(
            record.destination_root.as_deref(),
            journal.request.destination.as_ref(),
            &self.layout.root,
            use_at,
            |expected, observed| {
                facts = json!({"phase": use_at, "expectedSha256": expected, "observedSha256": observed});
            },
        )?;
        Ok(facts)
    }

    /// Persist one immutable artifact manifest.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid product metadata, unsafe paths, collisions, or changes.
    pub fn store_manifest(&mut self, manifest: ArtifactManifest) -> Result<(), ClientError> {
        admit_manifest(&manifest, self.journal.as_ref())?;
        let journal = self
            .journal
            .as_mut()
            .ok_or_else(|| invalid("v2 receiver is not prepared"))?;
        if journal.request.product.product_id() == ProductId::GeneratedFilesV1 {
            let relative_path = manifest
                .relative_path
                .as_deref()
                .ok_or_else(|| invalid("generated artifact relative path is missing"))?;
            let write_mode = manifest
                .write_mode
                .ok_or_else(|| invalid("generated artifact write mode is missing"))?;
            let record = self.jobs.load(journal.request.job_id)?;
            let use_at = manifest_destination_use(journal, manifest.artifact_id);
            let destination = open_bound(
                record.destination_root.as_deref(),
                journal.request.destination.as_ref(),
                &self.layout.root,
                use_at,
            )?;
            // A validated durable plan reuses its existing stage. Finalization verifies the
            // stage and destination digests before any installation, including on replay.
            if use_at.validate_stage() {
                destination.validate_stage_admission(
                    relative_path,
                    manifest.byte_count,
                    v2_write_mode(write_mode),
                    1,
                )?;
            }
        }
        journal.manifests.insert(manifest.artifact_id, manifest);
        journal.updated_at = Utc::now();
        save_journal(&self.layout, journal)
    }

    /// Decide whether an exact v2 partition is needed or already committed.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid, changed, out-of-order, or overlapping partitions.
    pub fn disposition(&mut self, open: TransferOpen) -> Result<TransferDisposition, ClientError> {
        self.disposition_with_observation(open, |_, _, _, _| {})
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn disposition_for_runner(
        &mut self,
        open: TransferOpen,
    ) -> Result<(TransferDisposition, Value), ClientError> {
        let mut facts = Value::Null;
        let disposition =
            self.disposition_with_observation(open, |open, journal, pending, spool| {
                facts = partition_admission::compact_facts(open, journal, pending, spool);
            })?;
        Ok((disposition, facts))
    }

    fn disposition_with_observation(
        &mut self,
        open: TransferOpen,
        observe: impl FnOnce(&TransferOpen, &ReceiverJournal, bool, &str),
    ) -> Result<TransferDisposition, ClientError> {
        let pending = self.pending.is_some();
        let mut spool = "unobserved";
        let admission =
            partition_admission::admit(&open, self.journal.as_ref(), pending, |journal| {
                let path =
                    partition_path(&self.layout, journal.request.job_id, open.partition.index)?;
                let matched = partition_matches(&path, &open.partition)?;
                spool = if matched { "verified" } else { "stale" };
                if !matched {
                    let _ = fs::remove_file(path);
                }
                Ok(matched)
            })?;
        let journal = self
            .journal
            .as_ref()
            .ok_or_else(|| invalid("v2 receiver is not prepared"))?;
        observe(&open, journal, pending, spool);
        let descriptor = open.partition;
        let replacement_index = match admission {
            partition_admission::Admission::AlreadyCommitted => {
                return Ok(TransferDisposition {
                    session_id: journal.session.session_id,
                    job_id: journal.request.job_id,
                    partition_index: descriptor.index,
                    partition_sha256: descriptor.sha256,
                    disposition: TransferDispositionKind::AlreadyCommitted,
                    message: None,
                });
            }
            partition_admission::Admission::Needed { replacement_index } => replacement_index,
        };
        if replacement_index.is_none() {
            let final_path =
                partition_path(&self.layout, journal.request.job_id, descriptor.index)?;
            match fs::remove_file(final_path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(storage_error(error)),
            }
        }
        let path = self
            .layout
            .v2_artifact_spools_dir()
            .join(journal.request.job_id.to_string().to_lowercase())
            .join("pending.partition");
        let committed_bytes = journal
            .committed_partitions
            .iter()
            .enumerate()
            .filter(|(saved_index, _)| Some(*saved_index) != replacement_index)
            .try_fold(0_u64, |total, (_, partition)| {
                total
                    .checked_add(partition.byte_count)
                    .ok_or_else(|| invalid("partition byte total overflow"))
            })?;
        let storage_reservation = reserve_partition_capacity(
            &self.layout.root,
            path.parent()
                .ok_or_else(|| invalid("partition spool has no parent"))?,
            committed_bytes,
            descriptor.byte_count,
        )?;
        let _ = fs::remove_file(&path);
        let file = private_file(&path)?;
        file.set_len(0).map_err(storage_error)?;
        file.sync_all().map_err(storage_error)?;
        self.pending = Some(PendingPartition {
            descriptor: descriptor.clone(),
            path,
            replacement_index,
            next_sequence: 1,
            received_bytes: 0,
            _storage_reservation: storage_reservation,
        });
        Ok(TransferDisposition {
            session_id: journal.session.session_id,
            job_id: journal.request.job_id,
            partition_index: descriptor.index,
            partition_sha256: descriptor.sha256,
            disposition: TransferDispositionKind::Needed,
            message: None,
        })
    }

    /// Validate and append one deployed binary transfer frame.
    ///
    /// # Errors
    ///
    /// Returns an error for wrong IDs/order/hash/count or an overflowing partition.
    pub fn receive_binary_frame(
        &mut self,
        frame: &[u8],
    ) -> Result<TransferChunkAcknowledgement, ClientError> {
        let chunk = decode_binary_chunk(frame).ok();
        let (sequence, next_bytes) =
            partition_progress::append(self.pending.as_ref(), chunk.as_ref())?;
        let chunk = chunk.ok_or_else(|| invalid("Android binary transfer frame is invalid"))?;
        let pending = self
            .pending
            .as_mut()
            .ok_or_else(|| invalid("no v2 partition is open"))?;
        let mut output = fs::OpenOptions::new()
            .append(true)
            .open(&pending.path)
            .map_err(storage_error)?;
        output.write_all(&chunk.data).map_err(storage_error)?;
        pending.received_bytes = next_bytes;
        pending.next_sequence = pending
            .next_sequence
            .checked_add(1)
            .ok_or_else(|| invalid("binary chunk sequence overflow"))?;
        Ok(TransferChunkAcknowledgement {
            transfer_id: pending.descriptor.transfer_id,
            sequence,
            accepted: true,
            sha256: chunk.sha256,
            message: None,
        })
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn append_for_runner(
        &mut self,
        frame: &[u8],
    ) -> Result<(TransferChunkAcknowledgement, Value), ClientError> {
        let ack = self.receive_binary_frame(frame)?;
        let (Some(journal), Some(pending)) = (&self.journal, &self.pending) else {
            return Err(ClientError::UnexpectedMessage);
        };
        let facts = json!({
            "job": journal.request.job_id,
            "session": journal.session.session_id,
            "index": pending.descriptor.index.to_string(),
            "transfer": ack.transfer_id,
            "accepted": ack.accepted,
            "sha256": ack.sha256,
            "sequence": ack.sequence,
            "received": pending.received_bytes.to_string(),
            "nextSequence": pending.next_sequence,
        });
        Ok((ack, facts))
    }

    /// Durably commit a completed pending partition.
    ///
    /// # Errors
    ///
    /// Returns an error when completion metadata or exact bytes do not match.
    pub fn commit_partition(
        &mut self,
        complete: &TransferPartitionComplete,
    ) -> Result<TransferPartitionAcknowledgement, ClientError> {
        self.commit_partition_with_observation(complete, |_, _, _, _| {})
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn commit_partition_for_runner(
        &mut self,
        complete: &TransferPartitionComplete,
    ) -> Result<(TransferPartitionAcknowledgement, Value), ClientError> {
        let mut facts = Value::Null;
        let ack =
            self.commit_partition_with_observation(complete, |ack, record, bytes, sha256| {
                facts = json!({
                    "job": ack.job_id,
                    "session": ack.session_id,
                    "index": ack.partition_index.to_string(),
                    "transfer": ack.transfer_id,
                    "bytes": bytes.to_string(),
                    "sha256": sha256,
                    "committedPartitions": record.committed_partitions.to_string(),
                    "committedBytes": record.committed_bytes.to_string(),
                });
            })?;
        Ok((ack, facts))
    }

    fn commit_partition_with_observation(
        &mut self,
        complete: &TransferPartitionComplete,
        observe: impl FnOnce(&TransferPartitionAcknowledgement, &crate::v2_job::V2JobRecord, u64, &str),
    ) -> Result<TransferPartitionAcknowledgement, ClientError> {
        let journal = self
            .journal
            .as_mut()
            .ok_or_else(|| invalid("v2 receiver is not prepared"))?;
        let pending = self.pending.take();
        partition_progress::complete(journal, pending.as_ref(), complete)?;
        let pending = pending.ok_or_else(|| invalid("no v2 partition is open"))?;
        // Flush through a writable handle. Windows rejects FlushFileBuffers on the read-only
        // handle returned by File::open even though reading and hashing the partition succeeds.
        let inspected = fs::OpenOptions::new()
            .write(true)
            .open(&pending.path)
            .and_then(|file| file.sync_all())
            .map_err(storage_error)
            .and_then(|()| inspect_file(&pending.path));
        let (measured_bytes, measured_sha256) =
            partition_progress::verify_spool(&pending, inspected)?;
        let final_path = partition_path(
            &self.layout,
            journal.request.job_id,
            pending.descriptor.index,
        )?;
        fs::rename(&pending.path, &final_path).map_err(storage_error)?;
        sync_directory(
            final_path
                .parent()
                .ok_or_else(|| invalid("partition path has no parent"))?,
        )
        .map_err(storage_error)?;
        if let Some(index) = pending.replacement_index {
            journal.committed_partitions[index] = pending.descriptor.clone();
        } else {
            journal
                .committed_partitions
                .push(pending.descriptor.clone());
        }
        journal.updated_at = Utc::now();
        save_journal(&self.layout, journal)?;

        let mut record = self.jobs.load(journal.request.job_id)?;
        record.state = JobState::Transferring;
        record.updated_at = Utc::now();
        record.committed_partitions = u64::try_from(journal.committed_partitions.len())
            .map_err(|_| invalid("too many committed partitions"))?;
        record.committed_bytes = journal
            .committed_partitions
            .iter()
            .try_fold(0_u64, |total, value| total.checked_add(value.byte_count))
            .ok_or_else(|| invalid("committed byte count overflow"))?;
        record.message = Some("Receiving Android export artifacts.".into());
        self.jobs.save(&record)?;
        let acknowledgement = TransferPartitionAcknowledgement {
            session_id: journal.session.session_id,
            job_id: journal.request.job_id,
            partition_index: pending.descriptor.index,
            transfer_id: pending.descriptor.transfer_id,
            partition_sha256: pending.descriptor.sha256,
            accepted: true,
            message: None,
        };
        observe(&acknowledgement, &record, measured_bytes, &measured_sha256);
        Ok(acknowledgement)
    }

    /// Validate all artifacts and durably commit the product response.
    ///
    /// # Errors
    ///
    /// Returns an error for incomplete transfer graphs, artifact validation, or destination commit.
    pub fn finalize(
        &mut self,
        finalize: &TransferFinalize,
    ) -> Result<TransferFinalAcknowledgement, ClientError> {
        self.finalize_observing(finalize, |_, _, _| {})
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) fn finalize_for_runner(
        &mut self,
        finalize: &TransferFinalize,
    ) -> Result<(TransferFinalAcknowledgement, Option<Value>), ClientError> {
        let mut rows = Vec::new();
        let acknowledgement = self.finalize_observing(finalize, |plan, current, action| {
            rows.push(generated_commit_facts(plan, current, action));
        })?;
        Ok((acknowledgement, self.generated_commit_observations(rows)?))
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    fn generated_commit_observations(
        &self,
        rows: Vec<Value>,
    ) -> Result<Option<Value>, ClientError> {
        let journal = self
            .journal
            .as_ref()
            .ok_or(ClientError::UnexpectedMessage)?;
        Ok(
            (journal.request.product.product_id() == ProductId::GeneratedFilesV1).then(|| {
                json!({
                    "manifestCount": journal.manifests.len(),
                    "skippedCount": journal.skipped_notes.len(),
                    "rows": rows,
                })
            }),
        )
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) async fn finalize_with_generated_comparison(
        &mut self,
        finalize: &TransferFinalize,
        mode: GeneratedComparisonMode,
        comparison: &mut impl GeneratedCommitComparison,
    ) -> Result<(TransferFinalAcknowledgement, Option<Value>), ClientError> {
        let mut journal = self.begin_finalization(finalize)?;
        if journal.request.product.product_id() != ProductId::GeneratedFilesV1 {
            return Err(ClientError::UnexpectedMessage);
        }
        let destination = self.generated_finalization_destination(&journal)?;
        let manifests: Vec<_> = journal.manifests.values().cloned().collect();
        let mut rows = Vec::new();
        for manifest in &manifests {
            let Some(prepared) =
                self.prepare_generated_commit(&mut journal, &destination, manifest)?
            else {
                continue;
            };
            let facts = generated_commit_facts(
                &prepared.plan,
                prepared.current.as_deref(),
                prepared.action,
            );
            let installs_scoped_note = prepared.action == GeneratedFileCommitAction::InstallStage
                && manifest.scoped_note_policy.is_some();
            let recheck_stage = match mode {
                GeneratedComparisonMode::Require { scoped } => {
                    let scoped = if scoped && installs_scoped_note {
                        self.scoped_stage_comparison(&destination, manifest, &prepared)?
                    } else {
                        None
                    };
                    comparison.compare(facts.clone(), scoped).await?;
                    true
                }
                #[cfg(unix)]
                GeneratedComparisonMode::ObserveScoped { deadline } => {
                    if installs_scoped_note && tokio::time::Instant::now() < deadline {
                        if let Ok(Some(scoped)) =
                            self.scoped_stage_comparison(&destination, manifest, &prepared)
                        {
                            let _ = comparison.compare(facts.clone(), Some(scoped)).await;
                        }
                        true
                    } else {
                        false
                    }
                }
            };
            if recheck_stage {
                self.ensure_before_deadline()?;
                self.verify_generated_stage(&prepared.stage, &prepared.plan)?;
                if matches!(mode, GeneratedComparisonMode::Require { .. })
                    && destination.current_digest(&prepared.plan.relative_path)? != prepared.current
                {
                    return Err(invalid("generated destination changed before commit"));
                }
                self.ensure_before_deadline()?;
            }
            self.commit_generated_file(&mut journal, &destination, prepared, |_, _, _| {})?;
            if matches!(mode, GeneratedComparisonMode::Require { .. }) {
                rows.push(facts);
            }
        }
        let receipt = self.publish_generated_files(&journal, &destination)?;
        let acknowledgement = self.finish_finalization(finalize, journal, &receipt)?;
        let observations = if matches!(mode, GeneratedComparisonMode::Require { .. }) {
            self.generated_commit_observations(rows)?
        } else {
            None
        };
        Ok((acknowledgement, observations))
    }

    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    pub(crate) fn has_scoped_note_manifest(&self) -> bool {
        self.journal.as_ref().is_some_and(|journal| {
            journal
                .manifests
                .values()
                .any(|manifest| manifest.scoped_note_policy.is_some())
        })
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    fn scoped_stage_comparison(
        &self,
        destination: &GeneratedDestination,
        manifest: &ArtifactManifest,
        prepared: &PreparedGeneratedCommit,
    ) -> Result<Option<ScopedStageComparison>, ClientError> {
        let Some(policy) = &manifest.scoped_note_policy else {
            return Ok(None);
        };
        let patch = read_bounded(
            &prepared.source,
            MAXIMUM_SCOPED_NOTE_BYTES,
            "scoped note exceeds the merge limit",
        )?;
        if sha256_hex(&patch) != manifest.sha256 {
            return Err(invalid("scoped note source digest changed"));
        }
        let patch = std::str::from_utf8(&patch).map_err(|_| invalid("scoped note is not UTF-8"))?;
        let (output, plan) = destination.scoped_note_stage_comparison(
            &prepared.plan.relative_path,
            patch,
            policy,
            prepared.plan.before_sha256.as_deref(),
        )?;
        if sha256_hex(output.as_bytes()) != prepared.plan.after_sha256 {
            return Err(invalid("scoped note comparison stage differs"));
        }
        self.ensure_before_deadline()?;
        Ok(Some(ScopedStageComparison {
            plan,
            inject_sections: policy.inject_sections,
            bytes: output.len(),
        }))
    }

    fn finalize_observing(
        &mut self,
        finalize: &TransferFinalize,
        observe: impl FnMut(&CommitPlan, Option<&str>, GeneratedFileCommitAction),
    ) -> Result<TransferFinalAcknowledgement, ClientError> {
        let mut journal = self.begin_finalization(finalize)?;
        let receipt = match journal.request.product.product_id() {
            ProductId::AndroidProviderNativeSnapshotV1 => self.finalize_raw_snapshot(&journal)?,
            ProductId::GeneratedFilesV1 => self.finalize_generated_files(&mut journal, observe)?,
            ProductId::AndroidDailyRecordsV1 => {
                return Err(invalid(
                    "Android daily-record extraction is not implemented",
                ));
            }
        };
        self.finish_finalization(finalize, journal, &receipt)
    }

    fn begin_finalization(
        &mut self,
        finalize: &TransferFinalize,
    ) -> Result<ReceiverJournal, ClientError> {
        self.ensure_before_deadline()?;
        let journal = self
            .journal
            .clone()
            .ok_or_else(|| invalid("v2 receiver is not prepared"))?;
        finalization::admit(finalize, &journal)?;
        // A write-phase failure must not retry an older in-memory snapshot of dispositions.
        self.journal = None;
        Ok(journal)
    }

    fn finish_finalization(
        &mut self,
        finalize: &TransferFinalize,
        mut journal: ReceiverJournal,
        receipt: &V2ArtifactReceipt,
    ) -> Result<TransferFinalAcknowledgement, ClientError> {
        journal.updated_at = Utc::now();
        save_journal(&self.layout, &journal)?;
        self.journal = Some(journal.clone());

        let mut record = self.jobs.load(journal.request.job_id)?;
        record.state = JobState::AwaitingPeerAcknowledgement;
        record.updated_at = Utc::now();
        record.message = Some("Android export validated and committed.".into());
        record.response_artifact = Some(V2ResponseArtifact {
            path: receipt.path.to_string_lossy().into(),
            byte_count: receipt.byte_count,
            sha256: receipt.sha256.clone(),
            product_id: receipt.product_id,
            status: receipt.status.clone(),
        });
        self.jobs.save(&record)?;
        Ok(finalization::acknowledgement(finalize, &journal, receipt))
    }

    /// Mark completion only after Android confirms the final acknowledgement.
    ///
    /// # Errors
    ///
    /// Returns an error when the durable job is not awaiting confirmation.
    pub fn acknowledge_completion(&self, job_id: Uuid) -> Result<(), ClientError> {
        let mut record = self.jobs.load(job_id)?;
        if record.state != JobState::AwaitingPeerAcknowledgement
            && record.state != JobState::Completed
        {
            return Err(invalid("v2 completion arrived in an invalid state"));
        }
        record.state = JobState::Completed;
        record.updated_at = Utc::now();
        record.message = Some("Android confirmed direct export completion.".into());
        self.jobs.save(&record)?;
        let _ = fs::remove_dir_all(
            self.layout
                .v2_artifact_spools_dir()
                .join(job_id.to_string().to_lowercase()),
        );
        Ok(())
    }

    /// Return a completed or awaiting-confirmation response artifact.
    ///
    /// # Errors
    ///
    /// Returns an error when no valid response exists.
    pub fn receipt(&self, job_id: Uuid) -> Result<V2ArtifactReceipt, ClientError> {
        let record = self.jobs.load(job_id)?;
        if !matches!(
            record.state,
            JobState::AwaitingPeerAcknowledgement | JobState::Completed
        ) {
            return Err(ClientError::JobNotResumable(
                job_id,
                format!("{:?}", record.state).to_lowercase(),
            ));
        }
        let artifact = record
            .response_artifact
            .ok_or_else(|| invalid("v2 response artifact is missing"))?;
        let expected_name = match record.request.product {
            v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
                format: v2::RawSnapshotFormat::Json,
                ..
            } => "android-raw-snapshot.json",
            v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
                format: v2::RawSnapshotFormat::Ndjson,
                ..
            } => "android-raw-snapshot.ndjson",
            v2::ExportProduct::GeneratedFilesV1 { .. } => "file-receipt.json",
            v2::ExportProduct::AndroidDailyRecordsV1 { .. } => {
                return Err(invalid("v2 response product is unsupported"));
            }
        };
        let expected_path = self
            .layout
            .v2_response_spools_dir()
            .join(job_id.to_string().to_lowercase())
            .join(expected_name);
        let path = PathBuf::from(artifact.path);
        if path != expected_path {
            return Err(invalid("v2 response artifact path changed"));
        }
        let (byte_count, sha256) = inspect_file(&path)?;
        if byte_count != artifact.byte_count || sha256 != artifact.sha256 {
            return Err(invalid("v2 response artifact changed"));
        }
        Ok(V2ArtifactReceipt {
            path,
            byte_count,
            sha256,
            status: artifact.status,
            product_id: artifact.product_id,
        })
    }

    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    pub(crate) fn raw_snapshot_after_confirmation(
        &self,
        receipt: &V2ArtifactReceipt,
    ) -> Option<(RawSnapshotBinding, RawSnapshotCopySource)> {
        let journal = self.journal.as_ref()?;
        if journal.manifests.len() != 1 {
            return None;
        }
        let manifest = journal.manifests.values().next()?;
        if manifest.sha256 != receipt.sha256 || manifest.byte_count != receipt.byte_count {
            return None;
        }
        let binding =
            RawSnapshotBinding::from_admission(&journal.request, &journal.accepted, manifest)?;
        let copy = RawSnapshotCopySource::published(
            self.layout.root.clone(),
            receipt.path.clone(),
            receipt.byte_count,
            receipt.sha256.clone(),
        )?;
        Some((binding, copy))
    }

    /// Admit the pinned synthetic snapshot from the durable journal before publication.
    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    pub(crate) fn raw_snapshot_before_publication(
        &self,
        finalize: &TransferFinalize,
        filename: &str,
        matches_manifest: impl FnOnce(&ArtifactManifest) -> bool,
    ) -> Option<(RawSnapshotBinding, RawSnapshotCopySource)> {
        let (journal, manifest) =
            self.raw_snapshot_publication_journal(finalize, filename, matches_manifest)?;
        let binding =
            RawSnapshotBinding::from_admission(&journal.request, &journal.accepted, manifest)?;
        let (directory, segments) = self.raw_snapshot_partitions(journal)?;
        Some((
            binding,
            RawSnapshotCopySource {
                storage_root: self.layout.root.clone(),
                directory,
                segments,
                byte_count: manifest.byte_count,
                sha256: manifest.sha256.clone(),
            },
        ))
    }

    /// Windows holds the native spool directories and read handles while copying the exact fixture.
    #[cfg(all(
        windows,
        target_arch = "x86_64",
        any(test, feature = "private-android-typescript")
    ))]
    pub(crate) fn windows_raw_snapshot_before_publication(
        &self,
        finalize: &TransferFinalize,
        filename: &str,
        matches_manifest: impl FnOnce(&ArtifactManifest) -> bool,
    ) -> Option<(PathBuf, Vec<RawSnapshotSegment>)> {
        let (journal, _) =
            self.raw_snapshot_publication_journal(finalize, filename, matches_manifest)?;
        let accepted = &journal.accepted;
        if accepted.provider_id.as_deref() != Some("health_connect")
            || accepted.resolved_range.start_date != "2026-07-01"
            || accepted.resolved_range.end_date != "2026-07-01"
            || accepted.resolved_range.time_zone_id != "UTC"
        {
            return None;
        }
        self.raw_snapshot_partitions(journal)
    }

    #[cfg(all(
        any(unix, all(windows, target_arch = "x86_64")),
        any(test, feature = "private-android-typescript")
    ))]
    fn raw_snapshot_publication_journal(
        &self,
        finalize: &TransferFinalize,
        filename: &str,
        matches_manifest: impl FnOnce(&ArtifactManifest) -> bool,
    ) -> Option<(&ReceiverJournal, &ArtifactManifest)> {
        let journal = self.journal.as_ref()?;
        if journal.manifests.len() != 1 {
            return None;
        }
        let manifest = journal.manifests.values().next()?;
        if manifest.kind != ArtifactKind::RawSnapshot || !matches_manifest(manifest) {
            return None;
        }
        finalization::admit(finalize, journal).ok()?;
        let record = self.jobs.load(journal.request.job_id).ok()?;
        let response = self
            .layout
            .v2_response_spools_dir()
            .join(journal.request.job_id.to_string())
            .join(filename);
        // Reopening a durable journal moves the job back to Preparing, even
        // when all retained partitions are already complete.
        if !matches!(record.state, JobState::Preparing | JobState::Transferring)
            || record.committed_partitions != finalize.total_partitions
            || record.committed_bytes != finalize.total_bytes
            || record.response_artifact.is_some()
            || response.try_exists().ok()?
        {
            return None;
        }
        Some((journal, manifest))
    }

    #[cfg(all(
        any(unix, all(windows, target_arch = "x86_64")),
        any(test, feature = "private-android-typescript")
    ))]
    fn raw_snapshot_partitions(
        &self,
        journal: &ReceiverJournal,
    ) -> Option<(PathBuf, Vec<RawSnapshotSegment>)> {
        let directory = self
            .layout
            .v2_artifact_spools_dir()
            .join(journal.request.job_id.to_string());
        let segments = journal
            .committed_partitions
            .iter()
            .map(|partition| {
                let path =
                    partition_path(&self.layout, journal.request.job_id, partition.index).ok()?;
                Some(RawSnapshotSegment {
                    path,
                    offset: partition.artifact_offset,
                    byte_count: partition.byte_count,
                    sha256: partition.sha256.clone(),
                })
            })
            .collect::<Option<Vec<_>>>()?;
        Some((directory, segments))
    }

    fn finalize_raw_snapshot(
        &self,
        journal: &ReceiverJournal,
    ) -> Result<V2ArtifactReceipt, ClientError> {
        if journal.manifests.len() != 1 {
            return Err(invalid(
                "raw snapshot transfer must contain exactly one artifact",
            ));
        }
        let manifest = journal
            .manifests
            .values()
            .next()
            .ok_or_else(|| invalid("raw snapshot manifest is missing"))?;
        let response_directory = self.response_directory(journal.request.job_id)?;
        let extension = if manifest.media_type == "application/x-ndjson" {
            "ndjson"
        } else {
            "json"
        };
        let response_path = response_directory.join(format!("android-raw-snapshot.{extension}"));
        let status = match manifest.snapshot_status.as_deref() {
            Some("PARTIAL" | "partial") => "partial_success",
            Some("COMPLETE" | "complete") => "success",
            _ => return Err(invalid("raw snapshot has no completed terminal status")),
        };
        if response_path.exists() {
            let (byte_count, sha256) = inspect_file(&response_path)?;
            if byte_count == manifest.byte_count && sha256 == manifest.sha256 {
                validate_android_snapshot(
                    &response_path,
                    manifest,
                    &journal.request,
                    &journal.accepted,
                    self.deadline,
                )?;
                return Ok(V2ArtifactReceipt {
                    path: response_path,
                    byte_count,
                    sha256,
                    status: status.into(),
                    product_id: ProductId::AndroidProviderNativeSnapshotV1,
                });
            }
            fs::remove_file(&response_path).map_err(storage_error)?;
        }
        let assembled = assemble_artifact(&self.layout, journal, manifest, self.deadline)?;
        self.ensure_before_deadline()?;
        validate_android_snapshot(
            &assembled,
            manifest,
            &journal.request,
            &journal.accepted,
            self.deadline,
        )?;
        self.ensure_before_deadline()?;
        fs::rename(&assembled, &response_path).map_err(storage_error)?;
        sync_directory(&response_directory).map_err(storage_error)?;
        let (byte_count, sha256) = inspect_file(&response_path)?;
        Ok(V2ArtifactReceipt {
            path: response_path,
            byte_count,
            sha256,
            status: status.into(),
            product_id: ProductId::AndroidProviderNativeSnapshotV1,
        })
    }

    #[allow(clippy::too_many_lines)]
    fn finalize_generated_files(
        &self,
        journal: &mut ReceiverJournal,
        mut observe: impl FnMut(&CommitPlan, Option<&str>, GeneratedFileCommitAction),
    ) -> Result<V2ArtifactReceipt, ClientError> {
        let destination = self.generated_finalization_destination(journal)?;
        let manifests: Vec<_> = journal.manifests.values().cloned().collect();
        for manifest in &manifests {
            if let Some(prepared) =
                self.prepare_generated_commit(journal, &destination, manifest)?
            {
                self.commit_generated_file(journal, &destination, prepared, &mut observe)?;
            }
        }
        self.publish_generated_files(journal, &destination)
    }

    fn generated_finalization_destination(
        &self,
        journal: &ReceiverJournal,
    ) -> Result<GeneratedDestination, ClientError> {
        if journal.manifests.is_empty() {
            return Err(invalid("generated-file transfer has no artifacts"));
        }
        let record = self.jobs.load(journal.request.job_id)?;
        open_bound(
            record.destination_root.as_deref(),
            journal.request.destination.as_ref(),
            &self.layout.root,
            DestinationUse::Finalize,
        )
    }

    fn prepare_generated_commit(
        &self,
        journal: &mut ReceiverJournal,
        destination: &GeneratedDestination,
        manifest: &ArtifactManifest,
    ) -> Result<Option<PreparedGeneratedCommit>, ClientError> {
        self.ensure_before_deadline()?;
        let relative_path = manifest
            .relative_path
            .as_ref()
            .ok_or_else(|| invalid("generated file has no relative path"))?;
        let mode = manifest
            .write_mode
            .ok_or_else(|| invalid("generated file has no write mode"))?;
        let source = assemble_artifact(&self.layout, journal, manifest, self.deadline)?;
        if journal.skipped_notes.contains(&manifest.artifact_id) {
            return Ok(None);
        }
        let stage = self
            .session_directory(journal.request.job_id)?
            .join(format!("commit-{}.stage", manifest.artifact_id));
        let plan = if let Some(plan) = journal.commit_plans.get(&manifest.artifact_id) {
            plan.clone()
        } else {
            let prepared = if let Some(policy) = &manifest.scoped_note_policy {
                match destination.prepare_scoped_note_stage(
                    relative_path,
                    &source,
                    &stage,
                    policy,
                )? {
                    GeneratedNoteStage::Ready(prepared) => prepared,
                    GeneratedNoteStage::SkippedMissing => {
                        journal.skipped_notes.insert(manifest.artifact_id);
                        journal.updated_at = Utc::now();
                        save_journal(&self.layout, journal)?;
                        return Ok(None);
                    }
                }
            } else {
                destination.prepare_android_stage(relative_path, &source, &stage, mode)?
            };
            let plan = CommitPlan {
                artifact_id: manifest.artifact_id,
                relative_path: relative_path.clone(),
                before_sha256: prepared.before_sha256,
                after_sha256: prepared.after_sha256,
                stage_path: stage.to_string_lossy().into(),
                committed: false,
            };
            journal
                .commit_plans
                .insert(manifest.artifact_id, plan.clone());
            journal.updated_at = Utc::now();
            save_journal(&self.layout, journal)?;
            plan
        };
        self.verify_generated_stage(&stage, &plan)?;
        self.ensure_before_deadline()?;
        let current = destination.current_digest(&plan.relative_path)?;
        let action = generated_file_commit_action(
            plan.before_sha256.as_deref(),
            &plan.after_sha256,
            current.as_deref(),
        );
        Ok(Some(PreparedGeneratedCommit {
            plan,
            stage,
            #[cfg(any(test, feature = "private-android-typescript"))]
            source,
            current,
            action,
        }))
    }

    fn verify_generated_stage(&self, stage: &Path, plan: &CommitPlan) -> Result<(), ClientError> {
        let (stage_bytes, stage_digest) = inspect_file(stage)?;
        ensure_job_bytes(stage_bytes)?;
        if stage_digest != plan.after_sha256 {
            return Err(invalid("durable v2 commit stage digest changed"));
        }
        Ok(())
    }

    fn commit_generated_file(
        &self,
        journal: &mut ReceiverJournal,
        destination: &GeneratedDestination,
        prepared: PreparedGeneratedCommit,
        mut observe: impl FnMut(&CommitPlan, Option<&str>, GeneratedFileCommitAction),
    ) -> Result<(), ClientError> {
        let PreparedGeneratedCommit {
            plan,
            stage,
            current,
            action,
            ..
        } = prepared;
        #[cfg(test)]
        let _ = SYNTHETIC_GENERATED_FILE_ACTION.try_with(|(job, observation)| {
            if *job == journal.request.job_id {
                assert!(observation.replace(Some(action)).is_none());
            }
        });
        match action {
            GeneratedFileCommitAction::AlreadyInstalled => (),
            GeneratedFileCommitAction::InstallStage => {
                destination.install_stage(
                    &plan.relative_path,
                    &stage,
                    plan.before_sha256.as_deref(),
                    &plan.after_sha256,
                )?;
                #[cfg(test)]
                if SYNTHETIC_GENERATED_FILE_CUT
                    .try_with(|job_id| *job_id == journal.request.job_id)
                    .unwrap_or(false)
                {
                    return Err(ClientError::Connection(
                        "synthetic disconnect after generated destination install".into(),
                    ));
                }
            }
            GeneratedFileCommitAction::DestinationChanged => {
                return Err(invalid("generated destination changed before commit"));
            }
        }
        observe(&plan, current.as_deref(), action);
        let mut committed = plan;
        committed.committed = true;
        journal
            .commit_plans
            .insert(committed.artifact_id, committed);
        journal.updated_at = Utc::now();
        save_journal(&self.layout, journal)?;
        Ok(())
    }

    fn publish_generated_files(
        &self,
        journal: &ReceiverJournal,
        destination: &GeneratedDestination,
    ) -> Result<V2ArtifactReceipt, ClientError> {
        let mut paths: Vec<_> = journal
            .manifests
            .values()
            .filter(|manifest| !journal.skipped_notes.contains(&manifest.artifact_id))
            .filter_map(|manifest| manifest.relative_path.clone())
            .collect();
        paths.sort();
        let mut payload = json!({
            "schema": "healthmd.android_direct_file_receipt",
            "schema_version": 1,
            "platform": "android",
            "job_id": journal.request.job_id,
            "status": "success",
            "destination_path": destination.root(),
            "files_written": paths.len(),
            "relative_paths": paths,
            "message": "Android export files were committed to the explicit destination."
        });
        let mut skipped_paths: Vec<_> = journal
            .manifests
            .values()
            .filter(|m| journal.skipped_notes.contains(&m.artifact_id))
            .filter_map(|m| m.relative_path.clone())
            .collect();
        skipped_paths.sort();
        if !skipped_paths.is_empty() {
            payload["skipped_relative_paths"] = json!(skipped_paths);
            payload["message"] = json!("Android export completed with skipped notes.");
        }
        let response_path = self
            .response_directory(journal.request.job_id)?
            .join("file-receipt.json");
        save_json(&self.layout.root, &response_path, &payload)?;
        let (byte_count, sha256) = inspect_file(&response_path)?;
        Ok(V2ArtifactReceipt {
            path: response_path,
            byte_count,
            sha256,
            status: "success".into(),
            product_id: ProductId::GeneratedFilesV1,
        })
    }

    fn ensure_before_deadline(&self) -> Result<(), ClientError> {
        if self
            .deadline
            .is_some_and(|deadline| std::time::Instant::now() >= deadline)
        {
            return Err(ClientError::TimedOut);
        }
        Ok(())
    }

    fn session_directory(&self, job_id: Uuid) -> Result<PathBuf, ClientError> {
        let path = self
            .layout
            .v2_artifact_spools_dir()
            .join(job_id.to_string().to_lowercase());
        create_private_directory(&path)?;
        Ok(path)
    }

    fn response_directory(&self, job_id: Uuid) -> Result<PathBuf, ClientError> {
        let path = self
            .layout
            .v2_response_spools_dir()
            .join(job_id.to_string().to_lowercase());
        create_private_directory(&path)?;
        Ok(path)
    }
}

#[cfg(any(test, feature = "private-android-typescript"))]
fn manifest_fields(manifest: &ArtifactManifest) -> Result<Value, ClientError> {
    let mut fields = serde_json::to_value(manifest).map_err(|_| ClientError::UnexpectedMessage)?;
    fields["byte_count"] = json!(manifest.byte_count.to_string());
    Ok(fields)
}

#[cfg(any(test, feature = "private-android-typescript"))]
fn manifest_zone_known(manifest: &ArtifactManifest) -> bool {
    manifest
        .scoped_note_policy
        .as_ref()
        .is_some_and(|note| note.calendar_timezone.parse::<chrono_tz::Tz>().is_ok())
}

#[cfg(any(test, feature = "private-android-typescript"))]
fn manifest_journal_facts(
    journal: &ReceiverJournal,
    manifest: &ArtifactManifest,
) -> Result<Value, ClientError> {
    let (provider, format) = match &journal.request.product {
        v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
            provider_id,
            format,
            ..
        } => (Some(provider_id.as_str()), Some(format)),
        _ => (None, None),
    };
    let exact = match &journal.request.date_selection {
        v2::DateSelection::Exact {
            start_date,
            end_date,
        } => Some(json!({"start": start_date, "end": end_date})),
        v2::DateSelection::AllAvailable => None,
    };
    let saved = journal
        .manifests
        .get(&manifest.artifact_id)
        .map(manifest_fields)
        .transpose()?;
    Ok(json!({
        "job": journal.request.job_id,
        "product": journal.request.product.product_id(),
        "scopeVersion": journal.scoped_daily_note_version,
        "range": journal.accepted.resolved_range,
        "exact": exact,
        "provider": provider,
        "acceptedProvider": journal.accepted.provider_id,
        "format": format,
        "saved": saved,
    }))
}

fn manifest_destination_use(journal: &ReceiverJournal, artifact_id: Uuid) -> DestinationUse {
    if journal.commit_plans.contains_key(&artifact_id) {
        DestinationUse::RetainedManifest
    } else {
        DestinationUse::FreshManifest
    }
}

fn admit_manifest(
    manifest: &ArtifactManifest,
    journal: Option<&ReceiverJournal>,
) -> Result<(), ClientError> {
    let decision = validate_manifest_admission(manifest, journal);
    #[cfg(test)]
    manifest_admission_witness::observe(manifest, journal, &decision);
    decision
}

fn validate_manifest_admission(
    manifest: &ArtifactManifest,
    journal: Option<&ReceiverJournal>,
) -> Result<(), ClientError> {
    validate_manifest(manifest)?;
    let journal = journal.ok_or_else(|| invalid("v2 receiver is not prepared"))?;
    validate_note_manifest(manifest, journal)?;
    let maximum_manifests = maximum_manifests(journal.request.product.product_id());
    if manifest.job_id != journal.request.job_id
        || !manifest_matches_product(manifest, journal.request.product.product_id())
        || !manifest_matches_request(manifest, journal)
        || journal
            .manifests
            .get(&manifest.artifact_id)
            .is_some_and(|saved| saved != manifest)
        || (!journal.manifests.contains_key(&manifest.artifact_id)
            && journal.manifests.len() >= maximum_manifests)
    {
        return Err(invalid("artifact manifest changed or is incompatible"));
    }
    if let Some(relative_path) = &manifest.relative_path {
        validate_generated_relative_path(relative_path)?;
        if journal.manifests.values().any(|saved| {
            saved.artifact_id != manifest.artifact_id
                && saved
                    .relative_path
                    .as_ref()
                    .is_some_and(|path| generated_paths_conflict(path, relative_path))
        }) {
            return Err(invalid("generated artifact destination collision"));
        }
    }
    let other_bytes = journal
        .manifests
        .iter()
        .filter(|(artifact_id, _)| **artifact_id != manifest.artifact_id)
        .try_fold(0_u64, |total, (_, saved)| {
            total
                .checked_add(saved.byte_count)
                .ok_or_else(|| invalid("artifact manifest byte total overflow"))
        })?;
    ensure_job_bytes(
        other_bytes
            .checked_add(manifest.byte_count)
            .ok_or_else(|| invalid("artifact manifest byte total overflow"))?,
    )?;
    Ok(())
}

fn validate_manifest(manifest: &ArtifactManifest) -> Result<(), ClientError> {
    if let Some(policy) = &manifest.scoped_note_policy {
        if !policy.is_valid()
            || manifest.byte_count > MAXIMUM_SCOPED_NOTE_BYTES
            || manifest.kind != ArtifactKind::GeneratedFile
            || manifest.write_mode != Some(v2::FileWriteMode::MergeMarkdownPreservingPreamble)
            || manifest.media_type != "text/markdown; charset=utf-8"
            || manifest
                .relative_path
                .as_ref()
                .is_none_or(|path| !path.to_ascii_lowercase().ends_with(".md"))
        {
            return Err(invalid("scoped note policy is incompatible with artifact"));
        }
    }
    if manifest.job_id.is_nil()
        || manifest.artifact_id.is_nil()
        || manifest.byte_count == 0
        || manifest.media_type.is_empty()
        || manifest.media_type.len() > 128
        || manifest.schema.id.len() > 128
        || manifest
            .provider_id
            .as_ref()
            .is_some_and(|value| value.len() > 128)
        || manifest
            .relative_path
            .as_ref()
            .is_some_and(|value| value.len() > 4_096)
        || !is_sha256(&manifest.sha256)
        || manifest
            .logical_checksum_sha256
            .as_ref()
            .is_some_and(|digest| !is_sha256(digest))
    {
        return Err(invalid("artifact manifest is invalid"));
    }
    match manifest.kind {
        ArtifactKind::RawSnapshot => {
            if manifest.schema.id != "healthmd.raw-snapshot"
                || manifest.schema.major != 1
                || !matches!(
                    manifest.media_type.as_str(),
                    "application/vnd.healthmd.raw-snapshot+json" | "application/x-ndjson"
                )
                || manifest.relative_path.is_some()
                || manifest.write_mode.is_some()
                || manifest.logical_checksum_sha256.is_none()
                || !matches!(
                    manifest.snapshot_status.as_deref(),
                    Some("COMPLETE" | "PARTIAL")
                )
                || manifest.provider_id.as_deref().is_none_or(str::is_empty)
            {
                return Err(invalid("raw snapshot artifact manifest is invalid"));
            }
        }
        ArtifactKind::GeneratedFile => {
            if manifest.schema.id != "healthmd.generated-files"
                || manifest.schema.major != 1
                || !matches!(
                    manifest.media_type.as_str(),
                    "text/markdown; charset=utf-8"
                        | "application/json"
                        | "text/csv; charset=utf-8"
                        | "application/yaml; charset=utf-8"
                )
                || manifest.relative_path.is_none()
                || manifest.write_mode.is_none()
                || manifest.snapshot_status.is_some()
                || manifest.provider_id.is_some()
            {
                return Err(invalid("generated-file artifact manifest is invalid"));
            }
        }
        ArtifactKind::DailyRecords => {
            if manifest.schema.id != "healthmd.health_data" || manifest.schema.major != 4 {
                return Err(invalid("daily-record artifact manifest is invalid"));
            }
        }
    }
    Ok(())
}

fn validate_note_manifest(
    manifest: &ArtifactManifest,
    journal: &ReceiverJournal,
) -> Result<(), ClientError> {
    let Some(policy) = &manifest.scoped_note_policy else {
        return if journal.scoped_daily_note_version.is_some()
            && manifest.write_mode == Some(v2::FileWriteMode::MergeMarkdownPreservingPreamble)
        {
            Err(invalid("negotiated note manifest has no policy"))
        } else {
            Ok(())
        };
    };
    let range = &journal.accepted.resolved_range;
    if journal.scoped_daily_note_version != Some(1)
        || !policy.is_valid()
        || !matches!(
            policy.record_profile.as_str(),
            "android-frozen-v4" | "android-analytical-v5" | "android-sleep-v6"
        )
        || !is_source_date(&range.start_date)
        || !is_source_date(&range.end_date)
        || policy.owner_date < range.start_date
        || policy.owner_date > range.end_date
        || policy.calendar_timezone != range.time_zone_id
    {
        return Err(invalid(
            "scoped note policy does not match accepted authority",
        ));
    }
    if let v2::DateSelection::Exact {
        start_date,
        end_date,
    } = &journal.request.date_selection
    {
        if start_date != &range.start_date || end_date != &range.end_date {
            return Err(invalid("scoped note range does not match request"));
        }
    }
    Ok(())
}

fn manifest_matches_request(manifest: &ArtifactManifest, journal: &ReceiverJournal) -> bool {
    match &journal.request.product {
        v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
            provider_id,
            format,
            ..
        } => {
            let expected_media = match format {
                v2::RawSnapshotFormat::Json => "application/vnd.healthmd.raw-snapshot+json",
                v2::RawSnapshotFormat::Ndjson => "application/x-ndjson",
            };
            manifest.provider_id.as_deref() == Some(provider_id)
                && journal.accepted.provider_id.as_deref() == Some(provider_id)
                && manifest.media_type == expected_media
                && manifest.relative_path.is_none()
                && manifest.write_mode.is_none()
        }
        v2::ExportProduct::GeneratedFilesV1 { .. } => {
            manifest.provider_id.is_none()
                && manifest.logical_checksum_sha256.is_none()
                && manifest.snapshot_status.is_none()
                && manifest.relative_path.is_some()
                && manifest.write_mode.is_some()
        }
        v2::ExportProduct::AndroidDailyRecordsV1 { .. } => false,
    }
}

const fn manifest_matches_product(manifest: &ArtifactManifest, product: ProductId) -> bool {
    matches!(
        (manifest.kind, product),
        (
            ArtifactKind::RawSnapshot,
            ProductId::AndroidProviderNativeSnapshotV1
        ) | (ArtifactKind::GeneratedFile, ProductId::GeneratedFilesV1)
            | (ArtifactKind::DailyRecords, ProductId::AndroidDailyRecordsV1)
    )
}

const fn maximum_manifests(product: ProductId) -> usize {
    match product {
        ProductId::AndroidProviderNativeSnapshotV1 => 1,
        ProductId::GeneratedFilesV1 => 4_096,
        ProductId::AndroidDailyRecordsV1 => 0,
    }
}

fn validate_persisted_limits(
    layout: &StorageLayout,
    journal: &ReceiverJournal,
) -> Result<(), ClientError> {
    validate_journal_version(journal)?;
    if journal.scoped_daily_note_version.is_some()
        && journal.request.product.product_id() != ProductId::GeneratedFilesV1
    {
        return Err(invalid(
            "durable scoped note negotiation requires generated files",
        ));
    }
    if journal.manifests.len() > maximum_manifests(journal.request.product.product_id())
        || journal.commit_plans.len() > journal.manifests.len()
        || u64::try_from(journal.committed_partitions.len()).unwrap_or(u64::MAX)
            > MAXIMUM_PARTITIONS_PER_JOB
    {
        return Err(invalid("durable v2 journal exceeds receiver limits"));
    }
    let manifests: Vec<_> = journal.manifests.iter().collect();
    for (index, (artifact_id, manifest)) in manifests.iter().enumerate() {
        validate_manifest(manifest)?;
        validate_note_manifest(manifest, journal)?;
        if **artifact_id != manifest.artifact_id
            || !manifest_matches_product(manifest, journal.request.product.product_id())
            || !manifest_matches_request(manifest, journal)
        {
            return Err(invalid("durable v2 manifest is incompatible"));
        }
        if let Some(relative_path) = &manifest.relative_path {
            validate_generated_relative_path(relative_path)?;
            if manifests.iter().skip(index + 1).any(|(_, other)| {
                other
                    .relative_path
                    .as_ref()
                    .is_some_and(|other_path| generated_paths_conflict(relative_path, other_path))
            }) {
                return Err(invalid("durable generated destinations collide"));
            }
        }
    }
    for artifact_id in &journal.skipped_notes {
        let manifest = journal
            .manifests
            .get(artifact_id)
            .ok_or_else(|| invalid("skipped note has no artifact"))?;
        if journal.commit_plans.contains_key(artifact_id)
            || manifest
                .scoped_note_policy
                .as_ref()
                .is_none_or(|policy| policy.create_if_missing)
        {
            return Err(invalid("skipped note disposition is incompatible"));
        }
    }
    for (artifact_id, plan) in &journal.commit_plans {
        let manifest = journal
            .manifests
            .get(artifact_id)
            .ok_or_else(|| invalid("durable v2 commit plan has no manifest"))?;
        let expected_stage = layout
            .v2_artifact_spools_dir()
            .join(journal.request.job_id.to_string().to_lowercase())
            .join(format!("commit-{artifact_id}.stage"));
        if *artifact_id != plan.artifact_id
            || manifest.relative_path.as_deref() != Some(plan.relative_path.as_str())
            || Path::new(&plan.stage_path) != expected_stage
            || plan
                .before_sha256
                .as_ref()
                .is_some_and(|digest| !is_sha256(digest))
            || !is_sha256(&plan.after_sha256)
        {
            return Err(invalid("durable v2 commit plan is invalid"));
        }
    }
    let manifest_bytes = journal
        .manifests
        .values()
        .try_fold(0_u64, |total, manifest| {
            total
                .checked_add(manifest.byte_count)
                .ok_or_else(|| invalid("durable manifest byte total overflow"))
        })?;
    let partition_bytes =
        journal
            .committed_partitions
            .iter()
            .try_fold(0_u64, |total, partition| {
                total
                    .checked_add(partition.byte_count)
                    .ok_or_else(|| invalid("durable partition byte total overflow"))
            })?;
    ensure_job_bytes(manifest_bytes)?;
    ensure_job_bytes(partition_bytes)
}

fn validate_open(open: &TransferOpen, journal: &ReceiverJournal) -> Result<(), ClientError> {
    let descriptor = &open.partition;
    if open.session != journal.session
        || descriptor.index >= MAXIMUM_PARTITIONS_PER_JOB
        || descriptor.transfer_id.is_nil()
        || descriptor.artifact_id.is_nil()
        || descriptor.byte_count == 0
        || descriptor.byte_count > journal.session.partition_target_bytes
        || descriptor.chunk_count == 0
        || descriptor.chunk_count
            != descriptor
                .byte_count
                .div_ceil(u64::try_from(TRANSFER_FRAME_BYTES).expect("chunk limit fits u64"))
        || !is_sha256(&descriptor.sha256)
        || descriptor
            .previous_sha256
            .as_ref()
            .is_some_and(|digest| !is_sha256(digest))
        || !journal.manifests.contains_key(&descriptor.artifact_id)
        || journal.committed_partitions.iter().any(|saved| {
            saved.transfer_id == descriptor.transfer_id && saved.index != descriptor.index
        })
    {
        return Err(invalid("v2 transfer partition is invalid"));
    }
    let expected_previous = descriptor
        .index
        .checked_sub(1)
        .and_then(|index| usize::try_from(index).ok())
        .and_then(|index| journal.committed_partitions.get(index))
        .map(|partition| partition.sha256.as_str());
    if descriptor.previous_sha256.as_deref() != expected_previous {
        return Err(invalid("v2 partition digest chain changed"));
    }
    let expected_offset = journal
        .committed_partitions
        .iter()
        .filter(|partition| {
            partition.artifact_id == descriptor.artifact_id && partition.index < descriptor.index
        })
        .try_fold(0_u64, |total, partition| {
            total.checked_add(partition.byte_count)
        })
        .ok_or_else(|| invalid("artifact offset overflow"))?;
    let manifest = journal
        .manifests
        .get(&descriptor.artifact_id)
        .ok_or_else(|| invalid("partition artifact is missing"))?;
    if descriptor.artifact_offset != expected_offset
        || descriptor
            .artifact_offset
            .checked_add(descriptor.byte_count)
            .is_none_or(|end| end > manifest.byte_count)
    {
        return Err(invalid("v2 partition artifact range is invalid"));
    }
    Ok(())
}

fn assemble_artifact(
    layout: &StorageLayout,
    journal: &ReceiverJournal,
    manifest: &ArtifactManifest,
    deadline: Option<std::time::Instant>,
) -> Result<PathBuf, ClientError> {
    let directory = layout
        .v2_artifact_spools_dir()
        .join(journal.request.job_id.to_string().to_lowercase());
    let path = directory.join(format!("artifact-{}.bin", manifest.artifact_id));
    if path.exists() {
        let (bytes, digest) = inspect_file(&path)?;
        if bytes == manifest.byte_count && digest == manifest.sha256 {
            return Ok(path);
        }
    }
    let _storage_reservation =
        reserve_materialization_storage(&layout.root, &directory, manifest.byte_count)?;
    let mut output = private_file(&path)?;
    output.set_len(0).map_err(storage_error)?;
    for partition in journal
        .committed_partitions
        .iter()
        .filter(|partition| partition.artifact_id == manifest.artifact_id)
    {
        ensure_deadline(deadline)?;
        let mut input = File::open(partition_path(
            layout,
            journal.request.job_id,
            partition.index,
        )?)
        .map_err(storage_error)?;
        io::copy(&mut input, &mut output).map_err(storage_error)?;
    }
    output.sync_all().map_err(storage_error)?;
    let (bytes, digest) = inspect_file(&path)?;
    if bytes != manifest.byte_count || digest != manifest.sha256 {
        return Err(invalid("assembled v2 artifact digest mismatch"));
    }
    Ok(path)
}

fn validate_android_snapshot(
    path: &Path,
    artifact: &ArtifactManifest,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
    deadline: Option<std::time::Instant>,
) -> Result<(), ClientError> {
    if artifact.media_type == "application/x-ndjson" {
        validate_android_ndjson(path, artifact, request, accepted, deadline)
    } else {
        validate_android_json(path, artifact, request, accepted, deadline)
    }
}

#[allow(clippy::too_many_lines)]
fn validate_android_ndjson(
    path: &Path,
    artifact: &ArtifactManifest,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
    deadline: Option<std::time::Instant>,
) -> Result<(), ClientError> {
    let input = File::open(path).map_err(storage_error)?;
    let mut reader = BufReader::new(input);
    let mut line = String::new();
    let mut line_index = 0_u64;
    let mut saw_manifest = false;
    let mut header: Option<Value> = None;
    let mut manifest: Option<Value> = None;
    let mut logical = Sha256::new();
    let mut record_count = 0_u64;
    let mut issue_count = 0_u64;
    let mut type_counts = BTreeMap::<String, u64>::new();
    loop {
        ensure_deadline(deadline)?;
        line.clear();
        let count = reader
            .by_ref()
            .take(MAXIMUM_NDJSON_LINE_BYTES + 1)
            .read_line(&mut line)
            .map_err(storage_error)?;
        if count == 0 {
            break;
        }
        if u64::try_from(count).unwrap_or(u64::MAX) > MAXIMUM_NDJSON_LINE_BYTES
            || !line.ends_with('\n')
            || line.trim().is_empty()
            || saw_manifest
        {
            return Err(invalid("Android NDJSON snapshot framing is invalid"));
        }
        let envelope: BTreeMap<String, Box<RawValue>> =
            serde_json::from_str(line.trim_end_matches('\n'))
                .map_err(|_| invalid("Android NDJSON snapshot contains malformed JSON"))?;
        let kind = envelope
            .get("kind")
            .and_then(|raw| serde_json::from_str::<String>(raw.get()).ok())
            .ok_or_else(|| invalid("Android NDJSON item has no kind"))?;
        match (line_index, kind.as_str()) {
            (0, "header") if exact_raw_object_keys(&envelope, &["kind", "header"]) => {
                let item_raw = envelope
                    .get("header")
                    .ok_or_else(|| invalid("snapshot header is missing"))?;
                let item = parse_raw_value(item_raw, "Android snapshot header is malformed")?;
                update_logical_digest(&mut logical, "header", &normalized_logical_header(&item)?)?;
                header = Some(item);
            }
            (_, "record") if exact_raw_object_keys(&envelope, &["kind", "record"]) => {
                let record_raw = envelope
                    .get("record")
                    .ok_or_else(|| invalid("Android raw record is missing"))?;
                let record = parse_raw_value(record_raw, "Android raw record is malformed")?;
                validate_raw_record_with_raw(&record, record_raw)?;
                validate_route_policy(&record, request)?;
                update_logical_digest_raw(&mut logical, "record", record_raw)?;
                let wire_type = record
                    .get("wireType")
                    .and_then(Value::as_str)
                    .expect("validated raw record wire type");
                let count = type_counts.entry(wire_type.to_owned()).or_default();
                *count = count
                    .checked_add(1)
                    .ok_or_else(|| invalid("Android type count overflow"))?;
                record_count = record_count
                    .checked_add(1)
                    .ok_or_else(|| invalid("Android record count overflow"))?;
            }
            (_, "issue") if exact_raw_object_keys(&envelope, &["kind", "issue"]) => {
                let issue_raw = envelope
                    .get("issue")
                    .ok_or_else(|| invalid("Android raw issue is missing"))?;
                let issue = parse_raw_value(issue_raw, "Android raw issue is malformed")?;
                validate_raw_issue(&issue)?;
                update_logical_digest_raw(&mut logical, "issue", issue_raw)?;
                issue_count = issue_count
                    .checked_add(1)
                    .ok_or_else(|| invalid("Android issue count overflow"))?;
            }
            (_, "manifest") if exact_raw_object_keys(&envelope, &["kind", "manifest"]) => {
                let manifest_raw = envelope
                    .get("manifest")
                    .ok_or_else(|| invalid("snapshot manifest is missing"))?;
                manifest = Some(parse_raw_value(
                    manifest_raw,
                    "Android raw manifest is malformed",
                )?);
                saw_manifest = true;
            }
            _ => return Err(invalid("Android NDJSON snapshot item order is invalid")),
        }
        line_index = line_index
            .checked_add(1)
            .ok_or_else(|| invalid("Android NDJSON line count overflow"))?;
    }
    validate_snapshot_integrity(
        header
            .as_ref()
            .ok_or_else(|| invalid("snapshot header is missing"))?,
        manifest
            .as_ref()
            .ok_or_else(|| invalid("snapshot manifest is missing"))?,
        artifact,
        record_count,
        issue_count,
        logical,
        &type_counts,
        request,
        accepted,
    )
}

fn validate_android_json(
    path: &Path,
    artifact: &ArtifactManifest,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
    deadline: Option<std::time::Instant>,
) -> Result<(), ClientError> {
    if fs::metadata(path).map_err(storage_error)?.len() > MAXIMUM_IN_MEMORY_JSON_BYTES {
        return Err(invalid(
            "Android JSON snapshot exceeds the 64 MiB validation limit; request NDJSON",
        ));
    }
    ensure_deadline(deadline)?;
    let input = File::open(path).map_err(storage_error)?;
    let snapshot: BTreeMap<String, Box<RawValue>> = serde_json::from_reader(BufReader::new(input))
        .map_err(|_| invalid("Android JSON snapshot is malformed or incomplete"))?;
    ensure_deadline(deadline)?;
    if !exact_raw_object_keys(&snapshot, &["header", "records", "issues", "manifest"]) {
        return Err(invalid("Android JSON snapshot envelope is invalid"));
    }
    let header = parse_raw_value(
        snapshot
            .get("header")
            .ok_or_else(|| invalid("snapshot header is missing"))?,
        "Android snapshot header is malformed",
    )?;
    let records: Vec<Box<RawValue>> = serde_json::from_str(
        snapshot
            .get("records")
            .ok_or_else(|| invalid("Android snapshot records are invalid"))?
            .get(),
    )
    .map_err(|_| invalid("Android snapshot records are invalid"))?;
    let issues: Vec<Box<RawValue>> = serde_json::from_str(
        snapshot
            .get("issues")
            .ok_or_else(|| invalid("Android snapshot issues are invalid"))?
            .get(),
    )
    .map_err(|_| invalid("Android snapshot issues are invalid"))?;
    let manifest = parse_raw_value(
        snapshot
            .get("manifest")
            .ok_or_else(|| invalid("snapshot manifest is missing"))?,
        "Android raw manifest is malformed",
    )?;
    let mut logical = Sha256::new();
    let mut type_counts = BTreeMap::<String, u64>::new();
    update_logical_digest(&mut logical, "header", &normalized_logical_header(&header)?)?;
    for record_raw in &records {
        let record = parse_raw_value(record_raw, "Android raw record is malformed")?;
        validate_raw_record_with_raw(&record, record_raw)?;
        validate_route_policy(&record, request)?;
        update_logical_digest_raw(&mut logical, "record", record_raw)?;
        let wire_type = record
            .get("wireType")
            .and_then(Value::as_str)
            .expect("validated raw record wire type");
        let count = type_counts.entry(wire_type.to_owned()).or_default();
        *count = count
            .checked_add(1)
            .ok_or_else(|| invalid("Android type count overflow"))?;
    }
    for issue_raw in &issues {
        let issue = parse_raw_value(issue_raw, "Android raw issue is malformed")?;
        validate_raw_issue(&issue)?;
        update_logical_digest_raw(&mut logical, "issue", issue_raw)?;
    }
    validate_snapshot_integrity(
        &header,
        &manifest,
        artifact,
        u64::try_from(records.len()).map_err(|_| invalid("Android record count overflow"))?,
        u64::try_from(issues.len()).map_err(|_| invalid("Android issue count overflow"))?,
        logical,
        &type_counts,
        request,
        accepted,
    )
}

#[allow(clippy::too_many_arguments)]
fn validate_snapshot_integrity(
    header: &Value,
    manifest: &Value,
    artifact: &ArtifactManifest,
    record_count: u64,
    issue_count: u64,
    logical: Sha256,
    observed_type_counts: &BTreeMap<String, u64>,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
) -> Result<(), ClientError> {
    validate_snapshot_identity(header, manifest, artifact, request, accepted)?;
    validate_selected_health_connect_types(request, artifact, observed_type_counts)?;
    validate_selected_health_connect_reports(request, artifact, manifest)?;
    let manifest_record_count = manifest.get("recordCount").and_then(Value::as_u64);
    let manifest_issue_count = manifest.get("issueCount").and_then(Value::as_u64);
    let logical_sha256 = encode_hex(&logical.finalize());
    let declared_logical = manifest
        .get("logicalChecksumSha256")
        .and_then(Value::as_str);
    let snapshot_id_matches = header.get("snapshotId") == manifest.get("snapshotId");
    if manifest_record_count != Some(record_count)
        || manifest_issue_count != Some(issue_count)
        || declared_logical != Some(logical_sha256.as_str())
        || !snapshot_id_matches
    {
        return Err(invalid(
            "Android raw snapshot accounting or logical checksum is invalid",
        ));
    }
    let manifest_object = manifest
        .as_object()
        .ok_or_else(|| invalid("Android raw manifest is not an object"))?;
    for required in [
        "schema",
        "version",
        "snapshotId",
        "status",
        "completedAt",
        "recordCount",
        "issueCount",
        "duplicateCount",
        "identityCollisionCount",
        "typeCounts",
        "typeReports",
        "logicalChecksumSha256",
        "manifestChecksumSha256",
        "artifactChecksumSha256",
    ] {
        if !manifest_object.contains_key(required) {
            return Err(invalid("Android raw manifest is missing required metadata"));
        }
    }
    let declared_type_counts = manifest
        .get("typeCounts")
        .and_then(parse_type_counts)
        .ok_or_else(|| invalid("Android raw manifest type counts are invalid"))?;
    if &declared_type_counts != observed_type_counts {
        return Err(invalid(
            "Android raw manifest type counts do not match records",
        ));
    }
    let reported_type_counts = manifest
        .get("typeReports")
        .and_then(parse_report_record_counts)
        .ok_or_else(|| invalid("Android raw manifest type reports are invalid"))?;
    if &reported_type_counts != observed_type_counts {
        return Err(invalid("Android raw type reports do not match records"));
    }
    let declared_manifest = manifest
        .get("manifestChecksumSha256")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("Android raw manifest checksum is missing"))?;
    let mut checksum_value = manifest.clone();
    let checksum_object = checksum_value
        .as_object_mut()
        .ok_or_else(|| invalid("Android raw manifest is not an object"))?;
    checksum_object.remove("manifestChecksumSha256");
    checksum_object.remove("artifactChecksumSha256");
    let manifest_sha256 = sha256_hex(
        &canonical_json(&checksum_value)
            .map_err(|_| invalid("Android raw manifest canonicalization failed"))?,
    );
    if declared_manifest != manifest_sha256 {
        return Err(invalid("Android raw manifest checksum is invalid"));
    }
    Ok(())
}

fn validate_selected_health_connect_types(
    request: &v2::ExportRequest,
    artifact: &ArtifactManifest,
    observed: &BTreeMap<String, u64>,
) -> Result<(), ClientError> {
    let v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
        scope:
            v2::RawSnapshotScope::SelectedRecordTypes {
                selected_metric_ids,
            },
        ..
    } = &request.product
    else {
        return Ok(());
    };
    if artifact.provider_id.as_deref() != Some("health_connect") {
        return Ok(());
    }
    if observed
        .keys()
        .any(|wire_type| !health_connect_wire_is_selected(wire_type, selected_metric_ids))
    {
        return Err(invalid(
            "Android raw snapshot contains an out-of-scope record type",
        ));
    }
    Ok(())
}

fn validate_selected_health_connect_reports(
    request: &v2::ExportRequest,
    artifact: &ArtifactManifest,
    manifest: &Value,
) -> Result<(), ClientError> {
    let v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
        scope:
            v2::RawSnapshotScope::SelectedRecordTypes {
                selected_metric_ids,
            },
        ..
    } = &request.product
    else {
        return Ok(());
    };
    if artifact.provider_id.as_deref() != Some("health_connect") {
        return Ok(());
    }
    let reports = manifest
        .get("typeReports")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("Android raw type reports are invalid"))?;
    for report in reports {
        let object = report
            .as_object()
            .ok_or_else(|| invalid("Android raw type report is invalid"))?;
        let wire_type = object
            .get("wireType")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid("Android raw type report wire type is invalid"))?;
        let status = object
            .get("status")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid("Android raw type report status is invalid"))?;
        if health_connect_wire_is_selected(wire_type, selected_metric_ids)
            == (status == "not_selected")
        {
            return Err(invalid("Android raw type report selection is inconsistent"));
        }
    }
    Ok(())
}

#[allow(clippy::too_many_lines)]
fn health_connect_wire_is_selected(wire_type: &str, selected: &[String]) -> bool {
    let metrics: &[&str] = match wire_type {
        "steps" => &["steps"],
        "heart_rate" => &["avg_hr", "min_hr", "max_hr"],
        "sleep_session" => &[
            "sleep_total",
            "sleep_deep",
            "sleep_rem",
            "sleep_light",
            "sleep_awake",
            "sleep_in_bed",
        ],
        "exercise_session" => &[
            "exercise_minutes",
            "cycling_distance",
            "swimming_distance",
            "swimming_strokes",
            "wheelchair_distance",
            "downhill_snow_distance",
            "walking_hr",
            "running_speed",
            "running_power",
            "workouts",
        ],
        "distance" => &[
            "distance",
            "cycling_distance",
            "swimming_distance",
            "wheelchair_distance",
            "downhill_snow_distance",
        ],
        "active_calories_burned" => &["active_calories"],
        "total_calories_burned" => &["total_calories"],
        "basal_metabolic_rate" => &["basal_calories"],
        "blood_pressure" => &["bp_systolic", "bp_diastolic"],
        "blood_glucose" => &["blood_glucose"],
        "body_fat" => &["body_fat"],
        "body_temperature" => &["body_temp"],
        "height" => &["height", "bmi"],
        "weight" => &["weight", "bmi"],
        "oxygen_saturation" => &["blood_oxygen"],
        "respiratory_rate" => &["respiratory_rate"],
        "heart_rate_variability_rmssd" => &["hrv"],
        "nutrition" => &[
            "dietary_energy",
            "protein",
            "carbs",
            "fat",
            "saturated_fat",
            "monounsaturated_fat",
            "polyunsaturated_fat",
            "unsaturated_fat",
            "trans_fat",
            "fiber",
            "sugar",
            "sodium",
            "potassium",
            "calcium",
            "iron",
            "magnesium",
            "zinc",
            "phosphorus",
            "iodine",
            "selenium",
            "copper",
            "manganese",
            "chromium",
            "molybdenum",
            "chloride",
            "vitamin_a",
            "vitamin_b6",
            "vitamin_b12",
            "vitamin_c",
            "vitamin_d",
            "vitamin_e",
            "vitamin_k",
            "thiamin",
            "riboflavin",
            "niacin",
            "folate",
            "folic_acid",
            "pantothenic_acid",
            "biotin",
            "cholesterol",
            "caffeine",
            "energy_from_fat",
            "nutrition_meals",
        ],
        "hydration" => &["water"],
        "floors_climbed" => &["flights_climbed"],
        "lean_body_mass" => &["lean_mass"],
        "resting_heart_rate" => &["resting_hr"],
        "speed" => &["walking_speed", "running_speed"],
        "vo2_max" => &["vo2_max"],
        "elevation_gained" => &["elevation_gained"],
        "wheelchair_pushes" => &["wheelchair_pushes"],
        "power" => &["power_avg", "power_max", "running_power"],
        "basal_body_temperature" => &["basal_body_temp"],
        "body_water_mass" => &["body_water_mass"],
        "bone_mass" => &["bone_mass"],
        "skin_temperature" => &["skin_temperature"],
        "cervical_mucus" => &["cervical_mucus"],
        "intermenstrual_bleeding" => &["intermenstrual_bleeding"],
        "menstruation_flow" => &["menstrual_flow"],
        "menstruation_period" => &["menstruation_periods", "menstruation_period_days"],
        "ovulation_test" => &["ovulation_test"],
        "sexual_activity" => &["sexual_activity"],
        "cycling_pedaling_cadence" => &["cycling_cadence"],
        "steps_cadence" => &["steps_cadence"],
        "mindfulness_session" => &["mindful_minutes", "mindful_sessions"],
        "planned_exercise_session" => &["planned_workouts"],
        "activity_intensity" => &["activity_intensity_minutes"],
        "medical_resource" => &["medical_resources"],
        _ => return false,
    };
    metrics
        .iter()
        .any(|metric| selected.iter().any(|value| value == metric))
}

fn parse_type_counts(value: &Value) -> Option<BTreeMap<String, u64>> {
    let values = value.as_array()?;
    let mut counts = BTreeMap::new();
    let mut previous: Option<&str> = None;
    for value in values {
        let object = value.as_object()?;
        if object.len() != 2 || !object.contains_key("wireType") || !object.contains_key("count") {
            return None;
        }
        let wire_type = object.get("wireType")?.as_str()?;
        if previous.is_some_and(|saved| saved >= wire_type) {
            return None;
        }
        let count = object.get("count")?.as_u64()?;
        counts.insert(wire_type.to_owned(), count);
        previous = Some(wire_type);
    }
    Some(counts)
}

fn parse_report_record_counts(value: &Value) -> Option<BTreeMap<String, u64>> {
    let values = value.as_array()?;
    let mut counts = BTreeMap::<String, u64>::new();
    let mut previous: Option<&str> = None;
    for value in values {
        let object = value.as_object()?;
        for required in [
            "typeKey",
            "wireType",
            "status",
            "recordCount",
            "issueCount",
            "permission",
            "feature",
            "rangeBehavior",
            "message",
        ] {
            if !object.contains_key(required) {
                return None;
            }
        }
        let type_key = object.get("typeKey")?.as_str()?;
        if previous.is_some_and(|saved| saved >= type_key) {
            return None;
        }
        previous = Some(type_key);
        let status = object.get("status")?.as_str()?;
        if !matches!(
            status,
            "exported"
                | "not_selected"
                | "permission_not_granted"
                | "feature_unavailable"
                | "history_permission_missing"
                | "read_error"
                | "unsupported_by_provider"
        ) {
            return None;
        }
        let wire_type = object.get("wireType")?.as_str()?;
        let count = object.get("recordCount")?.as_u64()?;
        let issue_count = object.get("issueCount")?.as_u64()?;
        if status != "exported" && count != 0 {
            return None;
        }
        if status == "not_selected" && issue_count != 0 {
            return None;
        }
        if !matches!(
            object.get("rangeBehavior")?.as_str()?,
            "instant" | "overlap" | "unbounded_non_temporal"
        ) {
            return None;
        }
        for optional in ["permission", "feature", "message"] {
            let value = object.get(optional)?;
            if !value.is_null() && value.as_str().is_none() {
                return None;
            }
        }
        let total = counts.entry(wire_type.to_owned()).or_default();
        *total = total.checked_add(count)?;
    }
    counts.retain(|_, count| *count != 0);
    Some(counts)
}

fn encode_hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::new(), |mut output, byte| {
        write!(output, "{byte:02x}").expect("writing to a string succeeds");
        output
    })
}

fn update_logical_digest(
    digest: &mut Sha256,
    kind: &str,
    value: &Value,
) -> Result<(), ClientError> {
    let canonical =
        canonical_json(value).map_err(|_| invalid("Android raw item canonicalization failed"))?;
    update_logical_digest_bytes(digest, kind, &canonical);
    Ok(())
}

fn update_logical_digest_raw(
    digest: &mut Sha256,
    kind: &str,
    value: &RawValue,
) -> Result<(), ClientError> {
    let canonical = canonical_raw_json(value)
        .map_err(|_| invalid("Android raw item canonicalization failed"))?;
    update_logical_digest_bytes(digest, kind, &canonical);
    Ok(())
}

fn update_logical_digest_bytes(digest: &mut Sha256, kind: &str, canonical: &[u8]) {
    digest.update(kind.as_bytes());
    digest.update([0]);
    digest.update(canonical);
    digest.update(b"\n");
}

fn normalized_logical_header(header: &Value) -> Result<Value, ClientError> {
    let mut normalized = header.clone();
    normalized
        .get_mut("request")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| invalid("Android raw request metadata is invalid"))?
        .insert("format".into(), Value::String("JSON".into()));
    Ok(normalized)
}

fn parse_raw_value(raw: &RawValue, message: &str) -> Result<Value, ClientError> {
    serde_json::from_str(raw.get()).map_err(|_| invalid(message))
}

fn exact_raw_object_keys(value: &BTreeMap<String, Box<RawValue>>, expected: &[&str]) -> bool {
    value.len() == expected.len() && expected.iter().all(|key| value.contains_key(*key))
}

// Android's Kotlin JSON encoder and Rust's serde_json can serialize the same finite
// Double with different lexical spellings (for example, `1.0E-6` versus `1e-6`).
// RawValue keeps those number tokens intact while the surrounding object/array structure
// is canonicalized. This is required for the v1 record and logical checksums.
fn canonical_raw_json(raw: &RawValue) -> Result<Vec<u8>, serde_json::Error> {
    let text = raw.get().trim();
    match text.as_bytes().first().copied() {
        Some(b'{') => {
            let object: BTreeMap<String, Box<RawValue>> = serde_json::from_str(text)?;
            canonical_raw_object(&object, None)
        }
        Some(b'[') => {
            let values: Vec<Box<RawValue>> = serde_json::from_str(text)?;
            let mut output = Vec::with_capacity(text.len());
            output.push(b'[');
            for (index, value) in values.iter().enumerate() {
                if index != 0 {
                    output.push(b',');
                }
                output.extend(canonical_raw_json(value)?);
            }
            output.push(b']');
            Ok(output)
        }
        Some(b'"') => {
            let value: String = serde_json::from_str(text)?;
            serde_json::to_vec(&value)
        }
        Some(_) => {
            let _: Value = serde_json::from_str(text)?;
            Ok(text.as_bytes().to_vec())
        }
        None => {
            let _: Value = serde_json::from_str(text)?;
            Ok(Vec::new())
        }
    }
}

fn canonical_raw_object(
    object: &BTreeMap<String, Box<RawValue>>,
    omitted_key: Option<&str>,
) -> Result<Vec<u8>, serde_json::Error> {
    let mut output = Vec::new();
    output.push(b'{');
    let mut first = true;
    for (key, value) in object {
        if omitted_key == Some(key.as_str()) {
            continue;
        }
        if !first {
            output.push(b',');
        }
        first = false;
        output.extend(serde_json::to_vec(key)?);
        output.push(b':');
        output.extend(canonical_raw_json(value)?);
    }
    output.push(b'}');
    Ok(output)
}

fn canonical_raw_object_without(
    raw: &RawValue,
    omitted_key: &str,
) -> Result<Vec<u8>, serde_json::Error> {
    let object: BTreeMap<String, Box<RawValue>> = serde_json::from_str(raw.get())?;
    canonical_raw_object(&object, Some(omitted_key))
}

fn validate_raw_record_with_raw(value: &Value, raw: &RawValue) -> Result<(), ClientError> {
    validate_raw_record_inner(value, Some(raw))
}

fn validate_raw_record_inner(value: &Value, raw: Option<&RawValue>) -> Result<(), ClientError> {
    let object = value
        .as_object()
        .ok_or_else(|| invalid("Android raw record is not an object"))?;
    for required in [
        "wireType",
        "nativeIdentity",
        "recordKind",
        "source",
        "startTime",
        "endTime",
        "startZoneOffsetSeconds",
        "endZoneOffsetSeconds",
        "metadata",
        "fields",
        "providerPayload",
        "hash",
    ] {
        if !object.contains_key(required) {
            return Err(invalid("Android raw record is missing required metadata"));
        }
    }
    let record_kind = object.get("recordKind").and_then(Value::as_str);
    let declared_hash = object.get("hash").and_then(Value::as_str);
    if object.get("wireType").and_then(Value::as_str).is_none()
        || object
            .get("nativeIdentity")
            .and_then(Value::as_str)
            .is_none()
        || !matches!(
            record_kind,
            Some("health_connect_record" | "provider_payload")
        )
        || object.get("source").and_then(Value::as_object).is_none()
        || object.get("fields").and_then(Value::as_object).is_none()
        || declared_hash.is_none_or(|digest| !is_sha256(digest))
    {
        return Err(invalid("Android raw record metadata has invalid types"));
    }
    let expected_hash = if record_kind == Some("provider_payload") {
        let payload = object
            .get("providerPayload")
            .and_then(Value::as_object)
            .ok_or_else(|| invalid("Android provider payload metadata is invalid"))?;
        let response_bytes = payload
            .get("responseBytesBase64")
            .and_then(Value::as_str)
            .and_then(|encoded| STANDARD.decode(encoded).ok())
            .ok_or_else(|| invalid("Android provider payload bytes are invalid"))?;
        let response_sha256 = sha256_hex(&response_bytes);
        if payload.get("responseSha256").and_then(Value::as_str) != Some(response_sha256.as_str()) {
            return Err(invalid("Android provider payload checksum is invalid"));
        }
        response_sha256
    } else {
        let canonical = if let Some(raw) = raw {
            canonical_raw_object_without(raw, "hash")
                .map_err(|_| invalid("Android raw record canonicalization failed"))?
        } else {
            let mut unhashed = value.clone();
            unhashed
                .as_object_mut()
                .expect("validated record object")
                .remove("hash");
            canonical_json(&unhashed)
                .map_err(|_| invalid("Android raw record canonicalization failed"))?
        };
        sha256_hex(&canonical)
    };
    if declared_hash != Some(expected_hash.as_str()) {
        return Err(invalid("Android raw record checksum is invalid"));
    }
    Ok(())
}

fn validate_route_policy(record: &Value, request: &v2::ExportRequest) -> Result<(), ClientError> {
    let routes_allowed = matches!(
        request.product,
        v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
            include_exercise_routes: true,
            ..
        }
    );
    let contains_route = record.get("wireType").and_then(Value::as_str) == Some("exercise_session")
        && record
            .get("fields")
            .and_then(Value::as_object)
            .is_some_and(|fields| fields.contains_key("route"));
    if !routes_allowed && contains_route {
        return Err(invalid(
            "Android raw snapshot violates the exercise-route policy",
        ));
    }
    Ok(())
}

fn validate_raw_issue(value: &Value) -> Result<(), ClientError> {
    let object = value
        .as_object()
        .ok_or_else(|| invalid("Android raw issue is not an object"))?;
    for required in ["code", "message", "severity", "recordType", "retryable"] {
        if !object.contains_key(required) {
            return Err(invalid("Android raw issue is missing required metadata"));
        }
    }
    if object.get("code").and_then(Value::as_str).is_none()
        || object.get("message").and_then(Value::as_str).is_none()
        || !matches!(
            object.get("severity").and_then(Value::as_str),
            Some("INFO" | "WARNING" | "ERROR")
        )
        || object.get("retryable").and_then(Value::as_bool).is_none()
    {
        return Err(invalid("Android raw issue metadata has invalid types"));
    }
    Ok(())
}

fn validate_snapshot_identity(
    header: &Value,
    manifest: &Value,
    artifact: &ArtifactManifest,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
) -> Result<(), ClientError> {
    let schema = header.get("schema").and_then(Value::as_str);
    let version = header.get("version").and_then(Value::as_u64);
    let provider = header
        .pointer("/capabilities/providerId")
        .and_then(Value::as_str);
    let manifest_schema = manifest.get("schema").and_then(Value::as_str);
    let manifest_version = manifest.get("version").and_then(Value::as_u64);
    let status = manifest.get("status").and_then(Value::as_str);
    let logical = manifest
        .get("logicalChecksumSha256")
        .and_then(Value::as_str);
    let raw_request = header.get("request").and_then(Value::as_object);
    let calendar_zone = raw_request
        .and_then(|value| value.get("calendarZoneId"))
        .and_then(Value::as_str);
    let start_date = raw_request
        .and_then(|value| value.get("startTime"))
        .and_then(|value| raw_instant_date(value, calendar_zone?));
    let end_date = raw_request
        .and_then(|value| value.get("endTime"))
        .and_then(|value| raw_exclusive_end_date(value, calendar_zone?));
    let (expected_format, expected_scope, expected_metrics, expected_routes) =
        match &request.product {
            v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
                format,
                scope,
                include_exercise_routes,
                ..
            } => {
                let format = match format {
                    v2::RawSnapshotFormat::Json => "JSON",
                    v2::RawSnapshotFormat::Ndjson => "NDJSON",
                };
                let (scope, metrics) = match scope {
                    v2::RawSnapshotScope::AllAuthorizedSupportedData => {
                        ("ALL_AUTHORIZED_SUPPORTED_DATA", Vec::new())
                    }
                    v2::RawSnapshotScope::SelectedRecordTypes {
                        selected_metric_ids,
                    } => ("SELECTED_RECORD_TYPES", selected_metric_ids.clone()),
                };
                (format, scope, metrics, *include_exercise_routes)
            }
            _ => return Err(invalid("Android raw request product changed")),
        };
    let embedded_metrics = raw_request
        .and_then(|value| value.get("selectedMetricIds"))
        .and_then(Value::as_array)
        .and_then(|values| {
            values
                .iter()
                .map(Value::as_str)
                .map(|value| value.map(ToOwned::to_owned))
                .collect::<Option<Vec<_>>>()
        });
    if schema != Some("healthmd.raw-snapshot")
        || version != Some(1)
        || manifest_schema != Some("healthmd.raw-snapshot.manifest")
        || manifest_version != Some(1)
        || provider != artifact.provider_id.as_deref()
        || status != artifact.snapshot_status.as_deref()
        || logical != artifact.logical_checksum_sha256.as_deref()
        || logical.is_none_or(|digest| !is_sha256(digest))
        || accepted.provider_id.as_deref() != artifact.provider_id.as_deref()
        || calendar_zone != Some(accepted.resolved_range.time_zone_id.as_str())
        || raw_request
            .and_then(|value| value.get("format"))
            .and_then(Value::as_str)
            != Some(expected_format)
        || raw_request
            .and_then(|value| value.get("scope"))
            .and_then(Value::as_str)
            != Some(expected_scope)
        || embedded_metrics.as_deref() != Some(expected_metrics.as_slice())
        || raw_request
            .and_then(|value| value.get("includeExerciseRoutes"))
            .and_then(Value::as_bool)
            != Some(expected_routes)
        || start_date.as_deref() != Some(accepted.resolved_range.start_date.as_str())
        || end_date.as_deref() != Some(accepted.resolved_range.end_date.as_str())
    {
        return Err(invalid(
            "Android raw snapshot identity does not match its manifest",
        ));
    }
    Ok(())
}

fn raw_instant(value: &Value) -> Option<chrono::DateTime<Utc>> {
    let object = value.as_object()?;
    let epoch = object.get("epochSecond").and_then(|value| {
        value
            .as_str()
            .and_then(|text| text.parse::<i64>().ok())
            .or_else(|| value.as_i64())
    })?;
    let nano = object.get("nano")?.as_u64()?;
    chrono::DateTime::from_timestamp(epoch, u32::try_from(nano).ok()?)
}

fn raw_instant_date(value: &Value, zone: &str) -> Option<String> {
    let zone = zone.parse::<chrono_tz::Tz>().ok()?;
    raw_instant(value).map(|instant| instant.with_timezone(&zone).date_naive().to_string())
}

fn raw_exclusive_end_date(value: &Value, zone: &str) -> Option<String> {
    let zone = zone.parse::<chrono_tz::Tz>().ok()?;
    raw_instant(value)
        .and_then(|instant| instant.checked_sub_signed(chrono::Duration::nanoseconds(1)))
        .map(|instant| instant.with_timezone(&zone).date_naive().to_string())
}

#[cfg(any(test, feature = "private-android-typescript"))]
fn retained_session_for_comparison(
    directory: &Path,
) -> Result<Option<ReceiverJournal>, ClientError> {
    fn metadata(path: &Path) -> Result<Option<fs::Metadata>, ClientError> {
        match fs::symlink_metadata(path) {
            Ok(value) if !crate::limits::unsafe_metadata(&value) => Ok(Some(value)),
            Ok(_) => Err(invalid("v2 session comparison path is unsafe")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(storage_error(error)),
        }
    }

    let Some(dir) = metadata(directory)? else {
        return Ok(None);
    };
    if !dir.is_dir() {
        return Err(invalid("v2 session comparison path is unsafe"));
    }
    let path = directory.join("receiver-journal.json");
    let Some(file) = metadata(&path)? else {
        return Ok(None);
    };
    if !file.is_file() {
        return Err(invalid("v2 session comparison path is unsafe"));
    }
    load_journal(&path).map(Some)
}

fn load_journal(path: &Path) -> Result<ReceiverJournal, ClientError> {
    let journal = serde_json::from_slice(&read_bounded(
        path,
        MAXIMUM_DURABLE_JSON_BYTES,
        "v2 journal exceeds the durable metadata limit",
    )?)
    .map_err(|_| invalid("v2 receiver journal is malformed"))?;
    validate_journal_version(&journal)?;
    Ok(journal)
}

fn validate_journal_version(journal: &ReceiverJournal) -> Result<(), ClientError> {
    if !matches!(journal.scoped_daily_note_version, None | Some(1))
        || (journal.scoped_daily_note_version.is_none() && !journal.skipped_notes.is_empty())
    {
        return Err(invalid("durable scoped note version is unsupported"));
    }
    let expected = JOURNAL_VERSION + u16::from(journal.scoped_daily_note_version.is_some());
    if journal.version == expected {
        return Ok(());
    }
    if journal.scoped_daily_note_version.is_some()
        || journal.version != LEGACY_JOURNAL_VERSION
        || journal.commit_plans.keys().any(|artifact_id| {
            journal.manifests.get(artifact_id).is_some_and(|manifest| {
                manifest.write_mode == Some(v2::FileWriteMode::MergeMarkdownPreservingPreamble)
            })
        })
    {
        return Err(invalid("durable v2 merger version is unsupported"));
    }
    Ok(())
}

fn save_journal(layout: &StorageLayout, journal: &ReceiverJournal) -> Result<(), ClientError> {
    save_json(
        &layout.root,
        &layout
            .v2_artifact_spools_dir()
            .join(journal.request.job_id.to_string().to_lowercase())
            .join("receiver-journal.json"),
        journal,
    )
}

fn save_json<T: Serialize>(storage_root: &Path, path: &Path, value: &T) -> Result<(), ClientError> {
    let bytes = canonical_json(value).map_err(|_| invalid("JSON encoding failed"))?;
    let byte_count = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    if byte_count > MAXIMUM_DURABLE_JSON_BYTES {
        return Err(invalid("durable JSON exceeds the metadata limit"));
    }
    let directory = path
        .parent()
        .ok_or_else(|| invalid("durable path has no parent"))?;
    create_private_directory(directory)?;
    let _storage_reservation = reserve_private_storage(storage_root, directory, byte_count)?;
    atomic_private_replace(path, &bytes)
}

fn partition_path(
    layout: &StorageLayout,
    job_id: Uuid,
    index: u64,
) -> Result<PathBuf, ClientError> {
    if index >= MAXIMUM_PARTITIONS_PER_JOB {
        return Err(invalid("partition index exceeds the receiver limit"));
    }
    Ok(layout
        .v2_artifact_spools_dir()
        .join(job_id.to_string().to_lowercase())
        .join(format!("partition-{index:08}.bin")))
}

fn partition_matches(path: &Path, descriptor: &v2::TransferPartition) -> Result<bool, ClientError> {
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

fn inspect_file(path: &Path) -> Result<(u64, String), ClientError> {
    let mut input = File::open(path).map_err(storage_error)?;
    let mut hasher = Sha256::new();
    let bytes = io::copy(&mut input, &mut HashWriter(&mut hasher)).map_err(storage_error)?;
    Ok((bytes, format!("{:x}", hasher.finalize())))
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
    let parent = path
        .parent()
        .ok_or_else(|| invalid("private file path has no parent"))?;
    create_private_directory(parent)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    options.open(path).map_err(storage_error)
}

fn atomic_private_replace(path: &Path, bytes: &[u8]) -> Result<(), ClientError> {
    let directory = path
        .parent()
        .ok_or_else(|| invalid("durable path has no parent"))?;
    create_private_directory(directory)?;
    let mut temporary = NamedTempFile::new_in(directory).map_err(storage_error)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(storage_error)?;
    }
    temporary.write_all(bytes).map_err(storage_error)?;
    temporary.as_file().sync_all().map_err(storage_error)?;
    temporary
        .persist(path)
        .map_err(|error| storage_error(error.error))?;
    sync_directory(directory).map_err(storage_error)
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

fn ensure_deadline(deadline: Option<std::time::Instant>) -> Result<(), ClientError> {
    if deadline.is_some_and(|deadline| std::time::Instant::now() >= deadline) {
        return Err(ClientError::TimedOut);
    }
    Ok(())
}

fn invalid(message: &str) -> ClientError {
    ClientError::InvalidTransfer(message.into())
}

#[allow(clippy::needless_pass_by_value)]
fn storage_error(error: io::Error) -> ClientError {
    ClientError::Storage(error.to_string())
}

#[cfg(test)]
pub(crate) use tests::{
    RawSnapshotFixture, kotlin_direct_raw_fixture, partial_raw_resume_fixture,
    raw_snapshot_fixture, raw_snapshot_fixture_with_format, selected_raw_resume_fixture,
    write_large_raw_resume_fixture,
};

#[cfg(test)]
mod tests {
    use chrono::{Duration, Timelike as _};
    use healthmd_protocol::{
        encoding::SwiftUuid,
        models::TransferChunk,
        transfer::encode_binary_chunk,
        v2::{
            ArtifactSchema, DateSelection, ExportProduct, PeerBinding, RawSnapshotFormat,
            RawSnapshotScope, ResolvedRange,
        },
    };
    use tempfile::TempDir;

    use super::*;
    use crate::v2_job::V2JobRecord;

    #[cfg(unix)]
    #[test]
    fn synthetic_raw_copy_interruption_releases_lease_and_preserves_two_segments() {
        use std::time::{Duration as StdDuration, Instant};
        use tokio_util::sync::CancellationToken;

        let temporary = TempDir::new().unwrap();
        let layout = StorageLayout {
            root: temporary.path().join("data"),
        };
        let _jobs = V2JobStore::new(layout.clone()).unwrap();
        let directory = layout
            .v2_artifact_spools_dir()
            .join(Uuid::new_v4().to_string());
        fs::create_dir(&directory).unwrap();
        let first = vec![0x41_u8; 70_000];
        let second = vec![0x42_u8; 70_000];
        let expected = [first.as_slice(), second.as_slice()].concat();
        let source = RawSnapshotCopySource {
            storage_root: layout.root.clone(),
            directory: directory.clone(),
            segments: [first.as_slice(), second.as_slice()]
                .into_iter()
                .enumerate()
                .map(|(index, bytes)| {
                    let path = directory.join(format!("partition-{index:08}.bin"));
                    fs::write(&path, bytes).unwrap();
                    RawSnapshotSegment {
                        path,
                        offset: (index * 70_000) as u64,
                        byte_count: bytes.len() as u64,
                        sha256: sha256_hex(bytes),
                    }
                })
                .collect(),
            byte_count: expected.len() as u64,
            sha256: sha256_hex(&expected),
        };
        let reservations = layout.root.join(".storage-reservations");
        let assert_clean = || {
            assert_eq!(fs::read_dir(&reservations).unwrap().count(), 0);
            assert_eq!(fs::read_dir(&directory).unwrap().count(), 2);
            assert_eq!(fs::read(&source.segments[0].path).unwrap(), first);
            assert_eq!(fs::read(&source.segments[1].path).unwrap(), second);
        };
        for cancel in [true, false] {
            let token = CancellationToken::new();
            let mut deadline = Instant::now() + StdDuration::from_secs(5);
            let mut copied_at_interrupt = None;
            let result = source.copy_while(source.byte_count, |copied| {
                if copied > 0 {
                    assert_eq!(fs::read_dir(&reservations).unwrap().count(), 1);
                    copied_at_interrupt = Some(copied);
                    if cancel {
                        token.cancel();
                    } else {
                        deadline = Instant::now();
                    }
                }
                RawSnapshotCopySource::active(deadline, &token)
            });
            assert!(result.is_none());
            assert_eq!(copied_at_interrupt, Some(65_536));
            assert_clean();
        }
        let (mut copy, lease) = source
            .copy_to_reserved_file(
                Instant::now() + StdDuration::from_secs(5),
                source.byte_count,
                &CancellationToken::new(),
            )
            .unwrap();
        let mut actual = Vec::new();
        copy.read_to_end(&mut actual).unwrap();
        assert_eq!(actual, expected);
        assert_eq!(fs::read_dir(&reservations).unwrap().count(), 1);
        drop((copy, lease));
        assert_clean();
    }

    #[test]
    #[allow(clippy::too_many_lines)]
    fn android_raw_snapshot_validator_accepts_scientific_number_lexemes() {
        let temporary = TempDir::new().unwrap();
        let now = Utc::now().with_nanosecond(0).unwrap();
        let source_id = Uuid::new_v4();
        let job_id = Uuid::new_v4();
        let snapshot_id = "0123456789abcdef0123456789abcdef";
        let unhashed_record = r#"{"endTime":null,"endZoneOffsetSeconds":null,"fields":{"quantity":{"number":1.0E-6}},"metadata":null,"nativeIdentity":"nutrition:1","providerPayload":null,"recordKind":"health_connect_record","source":{},"startTime":null,"startZoneOffsetSeconds":null,"wireType":"nutrition"}"#;
        let record_hash = sha256_hex(unhashed_record.as_bytes());
        let record = format!(
            r#"{{"endTime":null,"endZoneOffsetSeconds":null,"fields":{{"quantity":{{"number":1.0E-6}}}},"hash":"{record_hash}","metadata":null,"nativeIdentity":"nutrition:1","providerPayload":null,"recordKind":"health_connect_record","source":{{}},"startTime":null,"startZoneOffsetSeconds":null,"wireType":"nutrition"}}"#
        );

        for (format, format_name, media_type, ndjson) in [
            (
                RawSnapshotFormat::Json,
                "JSON",
                "application/vnd.healthmd.raw-snapshot+json",
                false,
            ),
            (
                RawSnapshotFormat::Ndjson,
                "NDJSON",
                "application/x-ndjson",
                true,
            ),
        ] {
            let header = json!({
                "schema": "healthmd.raw-snapshot",
                "version": 1,
                "snapshotId": snapshot_id,
                "createdAt": {"epochSecond": "1784764800", "nano": 0},
                "request": {
                    "format": format_name,
                    "scope": "ALL_AUTHORIZED_SUPPORTED_DATA",
                    "startTime": {"epochSecond": "1782864000", "nano": 0},
                    "endTime": {"epochSecond": "1782950400", "nano": 0},
                    "selectedMetricIds": [],
                    "pageSize": 1000,
                    "includeExerciseRoutes": false,
                    "calendarZoneId": "UTC"
                },
                "capabilities": {
                    "sdkVersion": "test",
                    "available": true,
                    "providerId": "health_connect",
                    "fidelityLevel": "HEALTH_CONNECT_API_PROJECTED",
                    "grantedPermissions": [],
                    "availableFeatures": [],
                    "historicalReadGranted": true,
                    "nonTransactional": true,
                    "preservesSourceUnits": false,
                    "preservesUnknownSdkFields": false
                }
            });
            let raw_record: Box<RawValue> = serde_json::from_str(&record).unwrap();
            let mut logical = Sha256::new();
            update_logical_digest(
                &mut logical,
                "header",
                &normalized_logical_header(&header).unwrap(),
            )
            .unwrap();
            update_logical_digest_raw(&mut logical, "record", &raw_record).unwrap();
            let logical_checksum = encode_hex(&logical.finalize());
            let mut raw_manifest = json!({
                "schema": "healthmd.raw-snapshot.manifest",
                "version": 1,
                "snapshotId": snapshot_id,
                "status": "COMPLETE",
                "completedAt": {"epochSecond": "1784764801", "nano": 0},
                "recordCount": 1,
                "issueCount": 0,
                "duplicateCount": 0,
                "identityCollisionCount": 0,
                "typeCounts": [{"wireType": "nutrition", "count": 1}],
                "typeReports": [{
                    "typeKey": "nutrition",
                    "wireType": "nutrition",
                    "status": "exported",
                    "recordCount": 1,
                    "issueCount": 0,
                    "permission": null,
                    "feature": null,
                    "rangeBehavior": "overlap",
                    "message": null
                }],
                "logicalChecksumSha256": logical_checksum
            });
            let manifest_checksum = sha256_hex(&canonical_json(&raw_manifest).unwrap());
            let manifest_object = raw_manifest.as_object_mut().unwrap();
            manifest_object.insert("manifestChecksumSha256".into(), json!(manifest_checksum));
            manifest_object.insert("artifactChecksumSha256".into(), Value::Null);
            let header_text = String::from_utf8(serde_json::to_vec(&header).unwrap()).unwrap();
            let manifest_text = String::from_utf8(canonical_json(&raw_manifest).unwrap()).unwrap();
            let snapshot = if ndjson {
                format!(
                    "{{\"header\":{header_text},\"kind\":\"header\"}}\n{{\"kind\":\"record\",\"record\":{record}}}\n{{\"kind\":\"manifest\",\"manifest\":{manifest_text}}}\n"
                )
            } else {
                format!(
                    r#"{{"header":{header_text},"records":[{record}],"issues":[],"manifest":{manifest_text}}}"#
                )
            };
            let path = temporary.path().join(if ndjson {
                "snapshot.ndjson"
            } else {
                "snapshot.json"
            });
            fs::write(&path, snapshot.as_bytes()).unwrap();
            let request = v2::ExportRequest {
                job_id,
                created_at: now,
                expires_at: now + Duration::days(7),
                source_installation_id: source_id,
                date_selection: DateSelection::Exact {
                    start_date: "2026-07-01".into(),
                    end_date: "2026-07-01".into(),
                },
                product: ExportProduct::AndroidProviderNativeSnapshotV1 {
                    provider_id: "health_connect".into(),
                    format,
                    scope: RawSnapshotScope::AllAuthorizedSupportedData,
                    include_exercise_routes: false,
                },
                destination: None,
            };
            let accepted = v2::ExportAccepted {
                job_id,
                accepted_at: now,
                peer_binding: PeerBinding {
                    source_installation_id: source_id,
                    destination_installation_id: Uuid::new_v4(),
                },
                product_id: ProductId::AndroidProviderNativeSnapshotV1,
                resolved_range: ResolvedRange {
                    start_date: "2026-07-01".into(),
                    end_date: "2026-07-01".into(),
                    time_zone_id: "UTC".into(),
                },
                provider_id: Some("health_connect".into()),
                settings_snapshot_sha256: None,
                request_fingerprint: v2::request_fingerprint(&request).unwrap(),
            };
            let bytes = fs::read(&path).unwrap();
            let artifact = ArtifactManifest {
                scoped_note_policy: None,
                job_id,
                artifact_id: Uuid::new_v4(),
                kind: ArtifactKind::RawSnapshot,
                schema: ArtifactSchema {
                    id: "healthmd.raw-snapshot".into(),
                    major: 1,
                },
                media_type: media_type.into(),
                byte_count: u64::try_from(bytes.len()).unwrap(),
                sha256: sha256_hex(&bytes),
                logical_checksum_sha256: Some(logical_checksum),
                relative_path: None,
                write_mode: None,
                snapshot_status: Some("COMPLETE".into()),
                provider_id: Some("health_connect".into()),
            };
            validate_android_snapshot(&path, &artifact, &request, &accepted, None).unwrap();
        }
    }

    pub(crate) struct RawSnapshotFixture {
        pub(crate) request: v2::ExportRequest,
        pub(crate) accepted: v2::ExportAccepted,
        pub(crate) session: TransferSession,
        pub(crate) manifest: ArtifactManifest,
        pub(crate) partition: v2::TransferPartition,
        pub(crate) frame: Vec<u8>,
        pub(crate) complete: TransferPartitionComplete,
        pub(crate) finalize: TransferFinalize,
        pub(crate) snapshot: Vec<u8>,
    }

    pub(crate) fn raw_snapshot_fixture(
        now: chrono::DateTime<Utc>,
        source_id: Uuid,
        destination_id: Uuid,
        job_id: Uuid,
    ) -> RawSnapshotFixture {
        raw_snapshot_fixture_with_format(
            now,
            source_id,
            destination_id,
            job_id,
            RawSnapshotFormat::Json,
        )
    }

    pub(crate) fn raw_snapshot_fixture_with_format(
        now: chrono::DateTime<Utc>,
        source_id: Uuid,
        destination_id: Uuid,
        job_id: Uuid,
        format: RawSnapshotFormat,
    ) -> RawSnapshotFixture {
        build_raw_snapshot_fixture(
            now,
            source_id,
            destination_id,
            job_id,
            format,
            RawFixtureShape::AllAuthorized,
        )
    }

    pub(crate) fn selected_raw_resume_fixture(
        now: chrono::DateTime<Utc>,
        source_id: Uuid,
        destination_id: Uuid,
        job_id: Uuid,
        format: RawSnapshotFormat,
    ) -> RawSnapshotFixture {
        build_raw_snapshot_fixture(
            now,
            source_id,
            destination_id,
            job_id,
            format,
            RawFixtureShape::Selected,
        )
    }

    pub(crate) fn partial_raw_resume_fixture(
        now: chrono::DateTime<Utc>,
        source_id: Uuid,
        destination_id: Uuid,
        job_id: Uuid,
        format: RawSnapshotFormat,
    ) -> RawSnapshotFixture {
        build_raw_snapshot_fixture(
            now,
            source_id,
            destination_id,
            job_id,
            format,
            RawFixtureShape::Partial,
        )
    }

    enum RawFixtureShape {
        AllAuthorized,
        Selected,
        Partial,
    }

    #[allow(clippy::too_many_lines)]
    fn build_raw_snapshot_fixture(
        now: chrono::DateTime<Utc>,
        source_id: Uuid,
        destination_id: Uuid,
        job_id: Uuid,
        format: RawSnapshotFormat,
        shape: RawFixtureShape,
    ) -> RawSnapshotFixture {
        let format_name = match format {
            RawSnapshotFormat::Json => "JSON",
            RawSnapshotFormat::Ndjson => "NDJSON",
        };
        let selected = matches!(shape, RawFixtureShape::Selected);
        let partial = matches!(shape, RawFixtureShape::Partial);
        let status = if partial { "PARTIAL" } else { "COMPLETE" };
        let snapshot_id = "0123456789abcdef0123456789abcdef";
        let (scope, scope_name, selected_metrics) = if selected {
            (
                RawSnapshotScope::SelectedRecordTypes {
                    selected_metric_ids: vec!["steps".into()],
                },
                "SELECTED_RECORD_TYPES",
                vec!["steps"],
            )
        } else {
            (
                RawSnapshotScope::AllAuthorizedSupportedData,
                "ALL_AUTHORIZED_SUPPORTED_DATA",
                Vec::new(),
            )
        };
        let header = json!({
            "schema": "healthmd.raw-snapshot",
            "version": 1,
            "snapshotId": snapshot_id,
            "createdAt": {"epochSecond": "1784764800", "nano": 0},
            "request": {
                "format": format_name,
                "scope": scope_name,
                "startTime": {"epochSecond": "1782864000", "nano": 0},
                "endTime": {"epochSecond": "1782950400", "nano": 0},
                "selectedMetricIds": selected_metrics,
                "pageSize": 1000,
                "includeExerciseRoutes": false,
                "calendarZoneId": "UTC"
            },
            "capabilities": {
                "sdkVersion": "test",
                "available": true,
                "providerId": "health_connect",
                "fidelityLevel": "HEALTH_CONNECT_API_PROJECTED",
                "grantedPermissions": [],
                "availableFeatures": [],
                "historicalReadGranted": true,
                "nonTransactional": true,
                "preservesSourceUnits": false,
                "preservesUnknownSdkFields": false
            }
        });
        let mut logical = Sha256::new();
        update_logical_digest(
            &mut logical,
            "header",
            &normalized_logical_header(&header).unwrap(),
        )
        .unwrap();
        let mut records = Vec::new();
        let mut issues = Vec::new();
        let mut type_counts = Vec::new();
        let mut type_reports = Vec::new();
        if selected || partial {
            let mut record = json!({
                "wireType":"steps", "nativeIdentity":"synthetic-resume", "recordKind":"health_connect_record",
                "source":{}, "startTime":null, "endTime":null, "startZoneOffsetSeconds":null,
                "endZoneOffsetSeconds":null, "metadata":null, "fields":{}, "providerPayload":null
            });
            record["hash"] = json!(sha256_hex(&canonical_json(&record).unwrap()));
            update_logical_digest(&mut logical, "record", &record).unwrap();
            records.push(record);
            type_counts.push(json!({"wireType":"steps","count":1}));
            let (weight_status, weight_issues) = if partial {
                ("read_error", 1)
            } else {
                ("not_selected", 0)
            };
            for (wire, status, record_count, issue_count) in [
                ("steps", "exported", 1, 0),
                ("weight", weight_status, 0, weight_issues),
            ] {
                type_reports.push(json!({
                    "typeKey":wire, "wireType":wire, "status":status, "recordCount":record_count,
                    "issueCount":issue_count, "permission":null, "feature":null, "message":null, "rangeBehavior":"overlap"
                }));
            }
        }
        if partial {
            let issue = json!({
                "code":"synthetic_provider_read_error",
                "message":"Synthetic weight provider read interrupted",
                "severity":"ERROR", "recordType":"weight", "retryable":true
            });
            update_logical_digest(&mut logical, "issue", &issue).unwrap();
            issues.push(issue);
        }
        let logical_checksum = encode_hex(&logical.finalize());
        let mut raw_manifest = json!({
            "schema": "healthmd.raw-snapshot.manifest",
            "version": 1,
            "snapshotId": snapshot_id,
            "status": status,
            "completedAt": {"epochSecond": "1784764801", "nano": 0},
            "recordCount": records.len(),
            "issueCount": issues.len(),
            "duplicateCount": 0,
            "identityCollisionCount": 0,
            "typeCounts": type_counts,
            "typeReports": type_reports,
            "logicalChecksumSha256": logical_checksum
        });
        let manifest_checksum = sha256_hex(&canonical_json(&raw_manifest).unwrap());
        let manifest_object = raw_manifest.as_object_mut().unwrap();
        manifest_object.insert("manifestChecksumSha256".into(), json!(manifest_checksum));
        manifest_object.insert("artifactChecksumSha256".into(), Value::Null);
        let snapshot = match format {
            RawSnapshotFormat::Json => serde_json::to_vec(&json!({
                "header": header,
                "records": records,
                "issues": issues,
                "manifest": raw_manifest
            }))
            .unwrap(),
            RawSnapshotFormat::Ndjson => {
                use std::fmt::Write as _;

                let mut bytes = String::new();
                writeln!(bytes, "{}", json!({"kind":"header","header":header})).unwrap();
                for record in records {
                    writeln!(bytes, "{}", json!({"kind":"record","record":record})).unwrap();
                }
                for issue in issues {
                    writeln!(bytes, "{}", json!({"kind":"issue","issue":issue})).unwrap();
                }
                writeln!(
                    bytes,
                    "{}",
                    json!({"kind":"manifest","manifest":raw_manifest})
                )
                .unwrap();
                bytes.into_bytes()
            }
        };
        raw_snapshot_transport_fixture(
            now,
            source_id,
            destination_id,
            job_id,
            format,
            scope,
            status,
            logical_checksum,
            snapshot,
        )
    }

    pub(crate) fn kotlin_direct_raw_fixture(
        now: chrono::DateTime<Utc>,
        source_id: Uuid,
        destination_id: Uuid,
        job_id: Uuid,
        format: RawSnapshotFormat,
    ) -> RawSnapshotFixture {
        let snapshot = match format {
            RawSnapshotFormat::Json => include_bytes!("../../../../../packages/healthmd-typescript/tests/fixtures/android-direct-raw-snapshot-v1/partial.json").as_slice(),
            RawSnapshotFormat::Ndjson => include_bytes!("../../../../../packages/healthmd-typescript/tests/fixtures/android-direct-raw-snapshot-v1/partial.ndjson").as_slice(),
        };
        raw_snapshot_transport_fixture(
            now,
            source_id,
            destination_id,
            job_id,
            format,
            RawSnapshotScope::SelectedRecordTypes {
                selected_metric_ids: vec!["steps".into(), "weight".into()],
            },
            "PARTIAL",
            "3179e6a82aaed32a543e10c08e4f16144499a3bcdd3dc9e8276396a8a269ac47".into(),
            snapshot.to_vec(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn raw_snapshot_transport_fixture(
        now: chrono::DateTime<Utc>,
        source_id: Uuid,
        destination_id: Uuid,
        job_id: Uuid,
        format: RawSnapshotFormat,
        scope: RawSnapshotScope,
        status: &str,
        logical_checksum: String,
        snapshot: Vec<u8>,
    ) -> RawSnapshotFixture {
        let media_type = match format {
            RawSnapshotFormat::Json => "application/vnd.healthmd.raw-snapshot+json",
            RawSnapshotFormat::Ndjson => "application/x-ndjson",
        };
        let request = v2::ExportRequest {
            job_id,
            created_at: now,
            expires_at: now + Duration::days(7),
            source_installation_id: source_id,
            date_selection: DateSelection::Exact {
                start_date: "2026-07-01".into(),
                end_date: "2026-07-01".into(),
            },
            product: ExportProduct::AndroidProviderNativeSnapshotV1 {
                provider_id: "health_connect".into(),
                format,
                scope,
                include_exercise_routes: false,
            },
            destination: None,
        };
        let fingerprint = v2::request_fingerprint(&request).unwrap();
        let binding = PeerBinding {
            source_installation_id: source_id,
            destination_installation_id: destination_id,
        };
        let accepted = v2::ExportAccepted {
            job_id,
            accepted_at: now,
            peer_binding: binding.clone(),
            product_id: ProductId::AndroidProviderNativeSnapshotV1,
            resolved_range: ResolvedRange {
                start_date: "2026-07-01".into(),
                end_date: "2026-07-01".into(),
                time_zone_id: "UTC".into(),
            },
            provider_id: Some("health_connect".into()),
            settings_snapshot_sha256: None,
            request_fingerprint: fingerprint.clone(),
        };
        let session = TransferSession {
            session_id: Uuid::new_v4(),
            job_id,
            request_fingerprint: fingerprint.clone(),
            peer_binding: binding,
            partition_target_bytes: 32 * 1_024 * 1_024,
            created_at: now,
        };
        let artifact_id = Uuid::new_v4();
        let artifact_sha = sha256_hex(&snapshot);
        let manifest = ArtifactManifest {
            scoped_note_policy: None,
            job_id,
            artifact_id,
            kind: ArtifactKind::RawSnapshot,
            schema: ArtifactSchema {
                id: "healthmd.raw-snapshot".into(),
                major: 1,
            },
            media_type: media_type.into(),
            byte_count: u64::try_from(snapshot.len()).unwrap(),
            sha256: artifact_sha.clone(),
            logical_checksum_sha256: Some(logical_checksum),
            relative_path: None,
            write_mode: None,
            snapshot_status: Some(status.into()),
            provider_id: Some("health_connect".into()),
        };
        let transfer_id = Uuid::new_v4();
        let partition = v2::TransferPartition {
            index: 0,
            transfer_id,
            artifact_id,
            artifact_offset: 0,
            byte_count: u64::try_from(snapshot.len()).unwrap(),
            chunk_count: 1,
            sha256: artifact_sha.clone(),
            previous_sha256: None,
        };

        let frame = encode_binary_chunk(&TransferChunk {
            transfer_id: SwiftUuid(transfer_id),
            sequence: 1,
            data: snapshot.clone(),
            sha256: artifact_sha.clone(),
        })
        .unwrap();
        let complete = TransferPartitionComplete {
            session_id: session.session_id,
            job_id,
            partition_index: 0,
            transfer_id,
            partition_sha256: artifact_sha.clone(),
        };
        let finalize = TransferFinalize {
            session_id: session.session_id,
            job_id,
            request_fingerprint: fingerprint,
            total_partitions: 1,
            total_bytes: u64::try_from(snapshot.len()).unwrap(),
            final_partition_sha256: Some(artifact_sha),
        };
        RawSnapshotFixture {
            request,
            accepted,
            session,
            manifest,
            partition,
            frame,
            complete,
            finalize,
            snapshot,
        }
    }

    #[test]
    fn android_raw_snapshot_validates_the_exact_kotlin_direct_capture() {
        let fixtures = [
            (
                RawSnapshotFormat::Json,
                "c31e5c89c607a572310cde42e0a302a858da513e217306c225353a5b1192a830",
            ),
            (
                RawSnapshotFormat::Ndjson,
                "c1a620646617af4bd2138064c257ebf07bc7cfc2a1f1eeb0f4e1b50bbd311a66",
            ),
        ];
        let directory = TempDir::new().unwrap();
        let artifact_path = directory.path().join("synthetic-direct-snapshot");
        for (format, physical_sha) in fixtures {
            let RawSnapshotFixture {
                request,
                mut accepted,
                manifest,
                snapshot,
                ..
            } = kotlin_direct_raw_fixture(
                Utc::now().with_nanosecond(0).unwrap(),
                Uuid::new_v4(),
                Uuid::new_v4(),
                Uuid::new_v4(),
                format,
            );
            assert_eq!(sha256_hex(&snapshot), physical_sha);
            fs::write(&artifact_path, &snapshot).unwrap();
            validate_android_snapshot(&artifact_path, &manifest, &request, &accepted, None)
                .expect("native Kotlin snapshot must match the retained Direct request");
            accepted.resolved_range.end_date = "2026-07-02".into();
            assert!(
                validate_android_snapshot(&artifact_path, &manifest, &request, &accepted, None)
                    .is_err()
            );
        }
    }

    #[test]
    pub(super) fn android_raw_snapshot_transfer_is_durable_and_validated() {
        for format in [RawSnapshotFormat::Json, RawSnapshotFormat::Ndjson] {
            exercise_android_raw_snapshot_transfer(format);
        }
    }

    fn exercise_android_raw_snapshot_transfer(
        format: RawSnapshotFormat,
    ) -> (Vec<u8>, String, String) {
        let temporary = TempDir::new().unwrap();
        let layout = StorageLayout {
            root: temporary.path().join("data"),
        };
        let jobs = V2JobStore::new(layout.clone()).unwrap();
        let job_id = Uuid::new_v4();
        let RawSnapshotFixture {
            request,
            accepted,
            session,
            manifest,
            partition,
            frame,
            complete,
            finalize,
            snapshot,
        } = raw_snapshot_fixture_with_format(
            Utc::now().with_nanosecond(0).unwrap(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            job_id,
            format,
        );
        let logical_sha256 = manifest.logical_checksum_sha256.clone().unwrap();
        jobs.save(&V2JobRecord::new(request.clone(), None)).unwrap();

        let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        receiver
            .prepare(request.clone(), accepted.clone(), session.clone())
            .unwrap();
        receiver.store_manifest(manifest.clone()).unwrap();
        fs::write(partition_path(&layout, job_id, 0).unwrap(), b"orphan").unwrap();
        assert_eq!(
            receiver
                .disposition(TransferOpen {
                    session: session.clone(),
                    partition: partition.clone(),
                })
                .unwrap()
                .disposition,
            TransferDispositionKind::Needed
        );
        receiver.receive_binary_frame(&frame).unwrap();
        receiver.commit_partition(&complete).unwrap();

        fs::write(partition_path(&layout, job_id, 0).unwrap(), b"corrupt").unwrap();
        let mut resumed = V2ArtifactReceiver::new(layout, jobs.clone());
        resumed.prepare(request, accepted, session.clone()).unwrap();
        resumed.store_manifest(manifest).unwrap();
        assert_eq!(
            resumed
                .disposition(TransferOpen {
                    session: session.clone(),
                    partition,
                })
                .unwrap()
                .disposition,
            TransferDispositionKind::Needed
        );
        resumed.receive_binary_frame(&frame).unwrap();
        resumed.commit_partition(&complete).unwrap();
        receiver = resumed;

        let acknowledgement = receiver.finalize(&finalize).unwrap();
        assert!(acknowledgement.accepted);
        assert!(receiver.finalize(&finalize).unwrap().accepted);
        receiver.acknowledge_completion(job_id).unwrap();
        let receipt = receiver.receipt(job_id).unwrap();
        let published_bytes = fs::read(&receipt.path).unwrap();
        assert_eq!(published_bytes, snapshot);
        assert_eq!(jobs.load(job_id).unwrap().state, JobState::Completed);

        let external = temporary.path().join("same-digest-external.json");
        fs::copy(&receipt.path, &external).unwrap();
        let mut redirected = jobs.load(job_id).unwrap();
        redirected.response_artifact.as_mut().unwrap().path = external.to_string_lossy().into();
        jobs.save(&redirected).unwrap();
        assert!(receiver.receipt(job_id).is_err());
        (published_bytes, receipt.sha256, logical_sha256)
    }

    /// Re-sign the synthetic checksums independently so the test reaches metadata admission.
    #[cfg(unix)]
    fn encode_raw_metadata_fixture(
        document: &mut Value,
        format: RawSnapshotFormat,
        artifact: &mut ArtifactManifest,
        issue_first: bool,
    ) -> Vec<u8> {
        for item in document["records"].as_array_mut().unwrap() {
            let record = item.as_object_mut().unwrap();
            record.remove("hash");
            let record_hash = sha256_hex(&canonical_json(&Value::Object(record.clone())).unwrap());
            record.insert("hash".into(), json!(record_hash));
        }

        let mut logical = Sha256::new();
        let header = normalized_logical_header(&document["header"]).unwrap();
        update_logical_digest(&mut logical, "header", &header).unwrap();
        let record = ("record", "records");
        let issue = ("issue", "issues");
        let items = if issue_first {
            [issue, record]
        } else {
            [record, issue]
        };
        for (kind, key) in items {
            for item in document[key].as_array().unwrap() {
                update_logical_digest(&mut logical, kind, item).unwrap();
            }
        }
        let logical = encode_hex(&logical.finalize());
        artifact.logical_checksum_sha256 = Some(logical.clone());
        let manifest = document["manifest"].as_object_mut().unwrap();
        manifest.insert("logicalChecksumSha256".into(), json!(logical));
        manifest.remove("manifestChecksumSha256");
        manifest.remove("artifactChecksumSha256");
        let checksum = sha256_hex(&canonical_json(&Value::Object(manifest.clone())).unwrap());
        manifest.insert("manifestChecksumSha256".into(), json!(checksum));
        manifest.insert("artifactChecksumSha256".into(), Value::Null);

        let bytes = match format {
            RawSnapshotFormat::Json => serde_json::to_vec(document).unwrap(),
            RawSnapshotFormat::Ndjson => {
                use std::fmt::Write as _;

                let mut lines = String::new();
                writeln!(
                    lines,
                    "{}",
                    json!({"kind":"header","header":document["header"]})
                )
                .unwrap();
                for (kind, key) in items {
                    for item in document[key].as_array().unwrap() {
                        writeln!(lines, "{}", json!({"kind":kind,(kind):item})).unwrap();
                    }
                }
                writeln!(
                    lines,
                    "{}",
                    json!({"kind":"manifest","manifest":document["manifest"]})
                )
                .unwrap();
                lines.into_bytes()
            }
        };
        artifact.byte_count = u64::try_from(bytes.len()).unwrap();
        artifact.sha256 = sha256_hex(&bytes);
        bytes
    }

    #[cfg(unix)]
    fn raw_metadata_fixture_document(fixture: &RawSnapshotFixture) -> Value {
        let mut document: Value = serde_json::from_slice(&fixture.snapshot).unwrap();
        document["records"] = json!([{
            "wireType":"steps", "nativeIdentity":"synthetic", "recordKind":"health_connect_record",
            "source":{}, "startTime":null, "endTime":null, "startZoneOffsetSeconds":null,
            "endZoneOffsetSeconds":null, "metadata":null, "fields":{}, "providerPayload":null
        }]);
        document["issues"] = json!([{
            "code":"synthetic", "message":"Synthetic notification", "severity":"INFO",
            "recordType":null, "retryable":false
        }]);
        let manifest = &mut document["manifest"];
        manifest["recordCount"] = json!(1);
        manifest["issueCount"] = json!(1);
        manifest["typeCounts"] = json!([{"wireType":"steps","count":1}]);
        manifest["typeReports"] = json!([{
            "typeKey":"steps", "wireType":"steps", "status":"exported", "recordCount":1,
            "issueCount":0, "permission":null, "feature":null, "message":null, "rangeBehavior":"overlap"
        }]);

        document
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires an explicitly pinned offline Node runtime and preview"]
    async fn synthetic_android_raw_metadata_matches_native_validator() {
        use crate::direct::{PrivateAndroidRunner, measure_test_pins};
        use tokio::time::Instant;

        let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
        let package =
            PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
        let pins = measure_test_pins(&node, &package).unwrap();
        let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
        let temporary = TempDir::new().unwrap();
        let path = temporary.path().join("synthetic-raw");
        let source = Uuid::new_v4();
        let owner = Uuid::new_v4();
        let job = Uuid::new_v4();
        let fixture =
            |format| raw_snapshot_fixture_with_format(Utc::now(), source, owner, job, format);
        let mut document = raw_metadata_fixture_document(&fixture(RawSnapshotFormat::Json));

        for (format, format_name, future) in [
            (RawSnapshotFormat::Json, "JSON", false),
            (RawSnapshotFormat::Ndjson, "NDJSON", false),
            (RawSnapshotFormat::Ndjson, "NDJSON", true),
        ] {
            let mut fixture = fixture(format);
            let embedded = &mut document["header"]["request"];
            embedded["format"] = json!(format_name);
            if format == RawSnapshotFormat::Ndjson {
                let (date, start, exclusive_end) = if future {
                    ("2110-06-30", 4_433_547_600_i64, "+04433634000")
                } else {
                    ("2026-03-08", 1_772_946_000_i64, "+01773028800")
                };
                fixture.accepted.resolved_range = ResolvedRange {
                    start_date: date.into(),
                    end_date: date.into(),
                    time_zone_id: "America/New_York".into(),
                };
                fixture.request.date_selection = DateSelection::Exact {
                    start_date: date.into(),
                    end_date: date.into(),
                };
                fixture.accepted.request_fingerprint =
                    v2::request_fingerprint(&fixture.request).unwrap();
                embedded["calendarZoneId"] = json!("America/New_York");
                embedded["startTime"]["epochSecond"] = json!(start);
                embedded["endTime"]["epochSecond"] = json!(exclusive_end);
            }
            let identity_error = Some("Android raw snapshot identity does not match its manifest");
            for (key, replacement, error) in [
                ("/manifest/typeReports/0/recordCount", json!(1), None),
                ("/header/request/endTime/nano", json!(1), identity_error),
                (
                    "/header/request/startTime/nano",
                    json!(1_000_000_000),
                    identity_error,
                ),
                (
                    "/header/request/includeExerciseRoutes",
                    json!(true),
                    identity_error,
                ),
                (
                    "/header/request/calendarZoneId",
                    json!("Asia/Kathmandu"),
                    identity_error,
                ),
                (
                    "/header/capabilities/providerId",
                    json!("other"),
                    identity_error,
                ),
                (
                    "/header/request/selectedMetricIds",
                    json!(["steps"]),
                    identity_error,
                ),
                ("/manifest/status", json!("PARTIAL"), identity_error),
                (
                    "/header/request/scope",
                    json!("SELECTED_RECORD_TYPES"),
                    identity_error,
                ),
                ("artifact.logical", json!("1".repeat(64)), identity_error),
                (
                    "/records/0",
                    json!({
                        "wireType":"exercise_session", "nativeIdentity":"synthetic", "recordKind":"health_connect_record",
                        "source":{}, "startTime":null, "endTime":null, "startZoneOffsetSeconds":null,
                        "endZoneOffsetSeconds":null, "metadata":null, "fields":{"route":null}, "providerPayload":null
                    }),
                    Some("Android raw snapshot violates the exercise-route policy"),
                ),
                (
                    "/manifest/typeReports/0/recordCount",
                    json!(0),
                    Some("Android raw type reports do not match records"),
                ),
                (
                    "/manifest/typeReports/0/rangeBehavior",
                    json!("invalid"),
                    Some("Android raw manifest type reports are invalid"),
                ),
                (
                    "/issues/0/retryable",
                    json!(null),
                    Some("Android raw issue metadata has invalid types"),
                ),
                (
                    "/records/0/nativeIdentity",
                    json!(null),
                    Some("Android raw record metadata has invalid types"),
                ),
            ] {
                if future && error.is_some() {
                    continue;
                }
                let mut changed = document.clone();
                if key != "artifact.logical" {
                    *changed.pointer_mut(key).unwrap() = replacement.clone();
                }
                let mut artifact = fixture.manifest.clone();
                let bytes = encode_raw_metadata_fixture(&mut changed, format, &mut artifact, false);
                if key == "artifact.logical" {
                    artifact.logical_checksum_sha256 =
                        Some(replacement.as_str().unwrap().to_owned());
                }
                fs::write(&path, &bytes).unwrap();
                let native = validate_android_snapshot(
                    &path,
                    &artifact,
                    &fixture.request,
                    &fixture.accepted,
                    None,
                );
                let binding = RawSnapshotBinding::from_admission(
                    &fixture.request,
                    &fixture.accepted,
                    &artifact,
                )
                .expect("retained synthetic admission");
                let preview = runner
                    .compare_synthetic_raw_snapshot(
                        &bytes,
                        format,
                        &artifact.sha256,
                        Some(&binding),
                        Instant::now() + std::time::Duration::from_secs(15),
                    )
                    .await;
                if let Some(expected) = error {
                    assert!(
                        matches!(native, Err(ClientError::InvalidTransfer(reason)) if reason == expected),
                        "{format_name} {key}"
                    );
                    assert!(preview.is_err(), "{format_name} {key}");
                } else {
                    native.unwrap();
                    assert_eq!(preview.unwrap(), artifact.logical_checksum_sha256.unwrap());
                }
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires an explicitly pinned offline Node runtime and preview"]
    #[allow(clippy::too_many_lines)] // Keep the differential cases next to their wire setup.
    async fn synthetic_android_raw_selection_matches_native_validator() {
        use crate::direct::{PrivateAndroidRunner, measure_test_pins};
        use tokio::time::Instant;

        let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
        let package =
            PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
        let pins = measure_test_pins(&node, &package).unwrap();
        let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
        let temporary = TempDir::new().unwrap();
        let path = temporary.path().join("synthetic-raw-selection");
        let base_document = raw_metadata_fixture_document(&raw_snapshot_fixture(
            Utc::now(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        ));
        let record_scope = Some("Android raw snapshot contains an out-of-scope record type");
        let report_scope = Some("Android raw type report selection is inconsistent");
        for format in [RawSnapshotFormat::Json, RawSnapshotFormat::Ndjson] {
            for (metric, wire, report_wire, status, provider, error) in [
                (
                    "bmi",
                    "height",
                    "weight",
                    "permission_not_granted",
                    "health_connect",
                    None,
                ),
                (
                    "running_speed",
                    "speed",
                    "exercise_session",
                    "not_selected",
                    "health_connect",
                    report_scope,
                ),
                (
                    "bmi",
                    "weight",
                    "steps",
                    "not_selected",
                    "health_connect",
                    None,
                ),
                (
                    "bmi",
                    "weight",
                    "steps",
                    "read_error",
                    "health_connect",
                    report_scope,
                ),
                (
                    "bmi",
                    "steps",
                    "weight",
                    "not_selected",
                    "health_connect",
                    record_scope,
                ),
                (
                    "medical_resources",
                    "medical_resource",
                    "medical_resource",
                    "feature_unavailable",
                    "health_connect",
                    None,
                ),
                (
                    "medical_resources",
                    "medical_resource/conditions",
                    "steps",
                    "not_selected",
                    "health_connect",
                    record_scope,
                ),
                (
                    "bmi",
                    "steps",
                    "weight",
                    "not_selected",
                    "other_provider",
                    None,
                ),
            ] {
                let mut fixture = raw_snapshot_fixture_with_format(
                    Utc::now(),
                    Uuid::new_v4(),
                    Uuid::new_v4(),
                    Uuid::new_v4(),
                    format,
                );
                fixture.request.product = v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
                    provider_id: provider.into(),
                    format,
                    scope: v2::RawSnapshotScope::SelectedRecordTypes {
                        selected_metric_ids: vec![metric.into()],
                    },
                    include_exercise_routes: false,
                };
                fixture.accepted.provider_id = Some(provider.into());
                fixture.accepted.request_fingerprint =
                    v2::request_fingerprint(&fixture.request).unwrap();
                fixture.manifest.provider_id = Some(provider.into());
                let mut document = base_document.clone();
                if format == RawSnapshotFormat::Ndjson {
                    document["header"]["request"]["format"] = json!("NDJSON");
                }
                document["header"]["request"]["scope"] = json!("SELECTED_RECORD_TYPES");
                document["header"]["request"]["selectedMetricIds"] = json!([metric]);
                document["header"]["capabilities"]["providerId"] = json!(provider);
                document["records"][0]["wireType"] = json!(wire);
                let manifest = &mut document["manifest"];
                manifest["typeCounts"][0]["wireType"] = json!(wire);
                // Different report keys may share a wire type, even when one emits no records.
                let mut report = manifest["typeReports"][0].clone();
                manifest["typeReports"][0]["wireType"] = json!(wire);
                manifest["typeReports"][0]["typeKey"] = json!("a");
                report["typeKey"] = json!("b");
                report["wireType"] = json!(report_wire);
                report["recordCount"] = json!(0);
                report["status"] = json!(status);
                manifest["typeReports"].as_array_mut().unwrap().push(report);
                let bytes = encode_raw_metadata_fixture(
                    &mut document,
                    format,
                    &mut fixture.manifest,
                    false,
                );
                fs::write(&path, &bytes).unwrap();
                let native = validate_android_snapshot(
                    &path,
                    &fixture.manifest,
                    &fixture.request,
                    &fixture.accepted,
                    None,
                );
                let binding = RawSnapshotBinding::from_admission(
                    &fixture.request,
                    &fixture.accepted,
                    &fixture.manifest,
                )
                .expect("retained synthetic selection");
                let preview = runner
                    .compare_synthetic_raw_snapshot(
                        &bytes,
                        format,
                        &fixture.manifest.sha256,
                        Some(&binding),
                        Instant::now() + std::time::Duration::from_secs(15),
                    )
                    .await;
                if let Some(expected) = error {
                    assert!(
                        matches!(native, Err(ClientError::InvalidTransfer(reason)) if reason == expected),
                        "{format:?} {metric} {wire} {report_wire} {status}"
                    );
                    assert!(
                        preview.is_err(),
                        "{format:?} {metric} {wire} {report_wire} {status}"
                    );
                } else {
                    native.unwrap();
                    assert_eq!(
                        preview.unwrap(),
                        fixture.manifest.logical_checksum_sha256.unwrap()
                    );
                }
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires an explicitly pinned offline Node runtime and preview"]
    #[allow(clippy::too_many_lines)]
    async fn synthetic_android_raw_receiver_grammar_matches_native_validator() {
        use crate::direct::{PrivateAndroidRunner, measure_test_pins};
        use tokio::time::Instant;

        let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
        let package =
            PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
        let pins = measure_test_pins(&node, &package).unwrap();
        let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
        let temporary = TempDir::new().unwrap();
        let path = temporary.path().join("synthetic-native-grammar");
        let now = Utc::now();
        let source = Uuid::new_v4();
        let owner = Uuid::new_v4();
        let job = Uuid::new_v4();
        let mut base =
            raw_metadata_fixture_document(&raw_snapshot_fixture(now, source, owner, job));
        base["header"]["syntheticDecimal"] = json!(125.0);
        base["manifest"]["syntheticDecimal"] = json!(125.0);
        for (format, format_name) in [
            (RawSnapshotFormat::Json, "JSON"),
            (RawSnapshotFormat::Ndjson, "NDJSON"),
        ] {
            let fixture = raw_snapshot_fixture_with_format(now, source, owner, job, format);
            base["header"]["request"]["format"] = json!(format_name);
            for case in [
                "repeated",
                "numbers",
                "embedded",
                "extra",
                "interleaved",
                "wrong_order_digest",
            ] {
                if format == RawSnapshotFormat::Json
                    && matches!(case, "interleaved" | "wrong_order_digest")
                {
                    continue;
                }
                let mut artifact = fixture.manifest.clone();
                let bytes = encode_raw_metadata_fixture(
                    &mut base.clone(),
                    format,
                    &mut artifact,
                    case == "interleaved",
                );
                let mut wire = String::from_utf8(bytes).unwrap();
                match case {
                    "repeated" => wire.insert_str(
                        1,
                        if format == RawSnapshotFormat::Json {
                            "\"header\":null,"
                        } else {
                            "\"kind\":\"prior\","
                        },
                    ),
                    "numbers" => {
                        assert_eq!(wire.matches("125.0").count(), 2);
                        wire = wire.replace("125.0", "1.25E+2");
                    }
                    "embedded" => {
                        wire = wire.replace(
                            "\"artifactChecksumSha256\":null",
                            "\"artifactChecksumSha256\":{\"reserved\":true}",
                        )
                    }
                    "extra" => wire.insert_str(1, "\"foreign\":null,"),
                    "interleaved" => {}
                    "wrong_order_digest" => {
                        let lines = wire.split_inclusive('\n').collect::<Vec<_>>();
                        wire = [lines[0], lines[2], lines[1], lines[3]].concat();
                    }
                    _ => unreachable!(),
                }
                artifact.byte_count = u64::try_from(wire.len()).unwrap();
                artifact.sha256 = sha256_hex(wire.as_bytes());
                fs::write(&path, &wire).unwrap();
                let native = validate_android_snapshot(
                    &path,
                    &artifact,
                    &fixture.request,
                    &fixture.accepted,
                    None,
                );
                let binding = RawSnapshotBinding::from_admission(
                    &fixture.request,
                    &fixture.accepted,
                    &artifact,
                )
                .unwrap();
                let candidate = runner
                    .compare_synthetic_raw_snapshot(
                        wire.as_bytes(),
                        format,
                        &artifact.sha256,
                        Some(&binding),
                        Instant::now() + std::time::Duration::from_secs(15),
                    )
                    .await;
                if matches!(case, "extra" | "wrong_order_digest") {
                    assert!(native.is_err(), "{format_name} {case}");
                    assert!(candidate.is_err(), "{format_name} {case}");
                } else {
                    native.unwrap_or_else(|error| panic!("{format_name} {case}: {error}"));
                    assert_eq!(
                        candidate.unwrap_or_else(|error| panic!("{format_name} {case}: {error}")),
                        artifact.logical_checksum_sha256.unwrap(),
                    );
                }
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires an explicitly pinned offline Node runtime and preview"]
    #[allow(clippy::too_many_lines)]
    async fn synthetic_android_raw_receiver_identity_matches_native_validator() {
        use crate::direct::{PrivateAndroidRunner, measure_test_pins};
        use tokio::time::Instant;

        let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
        let package =
            PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
        let pins = measure_test_pins(&node, &package).unwrap();
        let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
        let temporary = TempDir::new().unwrap();
        let path = temporary.path().join("synthetic-native-identity");
        let now = Utc::now();
        let source = Uuid::new_v4();
        let owner = Uuid::new_v4();
        let job = Uuid::new_v4();
        let mut base =
            raw_metadata_fixture_document(&raw_snapshot_fixture(now, source, owner, job));
        for (format, format_name) in [
            (RawSnapshotFormat::Json, "JSON"),
            (RawSnapshotFormat::Ndjson, "NDJSON"),
        ] {
            let fixture = raw_snapshot_fixture_with_format(now, source, owner, job, format);
            base["header"]["request"]["format"] = json!(format_name);
            for (label, header, final_id, accepted) in [
                ("null", Value::Null, Value::Null, true),
                ("empty", json!(""), json!(""), true),
                (
                    "signed_zero",
                    json!({"x":[-0.0, {"y":7.0}]}),
                    json!({"x":[0.0, {"y":7.0}]}),
                    true,
                ),
                ("integer_vs_float", json!([1]), json!([1.0]), false),
                ("array_order", json!([1, 2]), json!([2, 1]), false),
                ("crossed_null", Value::Null, json!(""), false),
                ("missing_manifest_id", Value::Null, Value::Null, false),
                ("wire_types", Value::Null, Value::Null, true),
            ] {
                let mut document = base.clone();
                document["header"]["snapshotId"] = header;
                document["manifest"]["snapshotId"] = final_id;
                if label == "missing_manifest_id" {
                    document["manifest"]
                        .as_object_mut()
                        .unwrap()
                        .remove("snapshotId");
                }
                if label == "wire_types" {
                    let record = document["records"][0].clone();
                    let report = document["manifest"]["typeReports"][0].clone();
                    let mut records = Vec::new();
                    let mut counts = Vec::new();
                    let mut reports = Vec::new();
                    let wire_names = [String::new(), "w".repeat(257)]
                        .into_iter()
                        .chain((0..4095).map(|index| format!("z{index:04}")));
                    for (index, wire) in wire_names.enumerate() {
                        let mut item = record.clone();
                        item["wireType"] = json!(wire);
                        records.push(item);
                        counts.push(json!({"wireType":wire,"count":1}));
                        let mut row = report.clone();
                        row["typeKey"] = json!(format!("synthetic{index:04}"));
                        row["wireType"] = json!(wire);
                        reports.push(row);
                    }
                    assert_eq!(records.len(), 4097);
                    document["manifest"]["recordCount"] = json!(records.len());
                    document["manifest"]["typeCounts"] = json!(counts);
                    document["manifest"]["typeReports"] = json!(reports);
                    document["records"] = json!(records);
                }
                let mut artifact = fixture.manifest.clone();
                let bytes =
                    encode_raw_metadata_fixture(&mut document, format, &mut artifact, false);
                fs::write(&path, &bytes).unwrap();
                let native = validate_android_snapshot(
                    &path,
                    &artifact,
                    &fixture.request,
                    &fixture.accepted,
                    None,
                );
                let binding = RawSnapshotBinding::from_admission(
                    &fixture.request,
                    &fixture.accepted,
                    &artifact,
                )
                .unwrap();
                let candidate = runner
                    .compare_synthetic_raw_snapshot(
                        &bytes,
                        format,
                        &artifact.sha256,
                        Some(&binding),
                        Instant::now() + std::time::Duration::from_secs(45),
                    )
                    .await;
                assert_eq!(native.is_ok(), accepted, "{format_name} {label}");
                if accepted {
                    assert_eq!(
                        candidate.unwrap_or_else(|error| panic!("{format_name} {label}: {error}")),
                        artifact.logical_checksum_sha256.unwrap(),
                    );
                } else {
                    assert!(
                        matches!(candidate, Err(ClientError::UnexpectedMessage)),
                        "{format_name} {label}: {candidate:?}"
                    );
                }
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires an explicitly pinned offline Node runtime and preview"]
    async fn synthetic_android_raw_receiver_framing_matches_native_validator() {
        use crate::direct::{PrivateAndroidRunner, measure_test_pins};
        use tokio::time::Instant;

        let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
        let package =
            PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
        let pins = measure_test_pins(&node, &package).unwrap();
        let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
        let temporary = TempDir::new().unwrap();
        let path = temporary.path().join("synthetic-native-framing");
        let now = Utc::now();
        let source = Uuid::new_v4();
        let owner = Uuid::new_v4();
        let job = Uuid::new_v4();
        let base = raw_metadata_fixture_document(&raw_snapshot_fixture(now, source, owner, job));

        for (format, format_name) in [
            (RawSnapshotFormat::Json, "JSON"),
            (RawSnapshotFormat::Ndjson, "NDJSON"),
        ] {
            let fixture = raw_snapshot_fixture_with_format(now, source, owner, job, format);
            for (label, nested, displaced, accepted) in [
                ("payload_limit", 126, None, true),
                ("payload_over_limit", 127, None, false),
                (
                    "displaced_scalar",
                    0,
                    Some(r#"{"values":[1e999,"\uD800","λ"]}"#),
                    true,
                ),
                ("displaced_syntax", 0, Some(r#"{"values":[0,]}"#), false),
            ] {
                let mut document = base.clone();
                document["header"]["request"]["format"] = json!(format_name);
                if nested != 0 {
                    let mut value = Value::Null;
                    for _ in 0..nested {
                        value = Value::Array(vec![value]);
                    }
                    document["header"]["syntheticDepth"] = value.clone();
                    document["manifest"]["syntheticDepth"] = value.clone();
                    document["records"][0]["syntheticDepth"] = value.clone();
                    document["issues"][0]["syntheticDepth"] = value;
                }
                let mut artifact = fixture.manifest.clone();
                let mut bytes =
                    encode_raw_metadata_fixture(&mut document, format, &mut artifact, false);
                if let Some(displaced) = displaced {
                    bytes = String::from_utf8(bytes)
                        .unwrap()
                        .replacen(
                            r#""header":"#,
                            &format!(r#""hea\u0064er":{displaced},"header":"#),
                            1,
                        )
                        .into_bytes();
                }
                if label == "payload_limit" {
                    let skipped = format!("{}0{}", "[".repeat(4200), "]".repeat(4200));
                    bytes = String::from_utf8(bytes)
                        .unwrap()
                        .replacen(
                            r#""header":"#,
                            &format!(r#""header":{skipped},"header":"#),
                            1,
                        )
                        .into_bytes();
                }
                artifact.byte_count = u64::try_from(bytes.len()).unwrap();
                artifact.sha256 = sha256_hex(&bytes);
                fs::write(&path, &bytes).unwrap();
                let native = validate_android_snapshot(
                    &path,
                    &artifact,
                    &fixture.request,
                    &fixture.accepted,
                    None,
                );
                assert_eq!(
                    native.is_ok(),
                    accepted,
                    "{format_name} {label}: {native:?}"
                );
                let binding = RawSnapshotBinding::from_admission(
                    &fixture.request,
                    &fixture.accepted,
                    &artifact,
                )
                .unwrap();
                let candidate = runner
                    .compare_synthetic_raw_snapshot(
                        &bytes,
                        format,
                        &artifact.sha256,
                        Some(&binding),
                        Instant::now() + std::time::Duration::from_secs(45),
                    )
                    .await;
                if accepted {
                    assert_eq!(
                        candidate.unwrap_or_else(|error| panic!("{format_name} {label}: {error}")),
                        artifact.logical_checksum_sha256.unwrap(),
                    );
                } else {
                    assert!(
                        matches!(candidate, Err(ClientError::UnexpectedMessage)),
                        "{format_name} {label}: {candidate:?}"
                    );
                }
            }
        }
    }

    pub(crate) fn write_large_raw_resume_fixture(path: &Path, fixture: &mut RawSnapshotFixture) {
        use std::io::BufWriter;

        // The wire contains small synthetic issue objects and whitespace. Neither verifier
        // needs to assemble the entire artifact in memory to compute its exact digest.
        let mut frames = fixture.snapshot.split(|byte| *byte == b'\n');
        let header: Value = serde_json::from_slice(frames.next().unwrap()).unwrap();
        let manifest: Value = serde_json::from_slice(frames.next().unwrap()).unwrap();
        let issue = json!({
            "code":"synthetic", "message":"Synthetic notification", "severity":"INFO",
            "recordType":null, "retryable":false
        });
        let mut line = serde_json::to_vec(&json!({"kind":"issue","issue":issue})).unwrap();
        line.resize(65_535, b' ');
        line.push(b'\n');
        let issue_count = 1_025;
        let mut logical = Sha256::new();
        update_logical_digest(
            &mut logical,
            "header",
            &normalized_logical_header(&header["header"]).unwrap(),
        )
        .unwrap();
        let mut file = BufWriter::new(File::create(path).unwrap());
        writeln!(file, "{header}").unwrap();
        for _ in 0..issue_count {
            file.write_all(&line).unwrap();
            update_logical_digest(&mut logical, "issue", &issue).unwrap();
        }
        let logical = encode_hex(&logical.finalize());
        let mut raw_manifest = manifest["manifest"].as_object().unwrap().clone();
        raw_manifest.remove("manifestChecksumSha256");
        raw_manifest.remove("artifactChecksumSha256");
        raw_manifest.insert("logicalChecksumSha256".into(), json!(logical));
        raw_manifest.insert("issueCount".into(), json!(issue_count));
        let checksum = sha256_hex(&canonical_json(&Value::Object(raw_manifest.clone())).unwrap());
        raw_manifest.insert("manifestChecksumSha256".into(), json!(checksum));
        raw_manifest.insert("artifactChecksumSha256".into(), Value::Null);
        writeln!(
            file,
            "{}",
            json!({"kind":"manifest","manifest":raw_manifest})
        )
        .unwrap();
        file.into_inner().unwrap();

        let (byte_count, digest) = inspect_file(path).unwrap();
        assert!(byte_count > MAXIMUM_IN_MEMORY_JSON_BYTES);
        fixture.manifest.byte_count = byte_count;
        fixture.manifest.sha256 = digest;
        fixture.manifest.logical_checksum_sha256 = Some(logical);
        fixture.finalize.total_bytes = byte_count;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires an explicitly pinned offline Node runtime and preview"]
    #[allow(clippy::too_many_lines)]
    async fn synthetic_android_raw_receiver_streams_ndjson_past_the_json_limit() {
        use crate::{
            direct::{PrivateAndroidRunner, measure_test_pins},
            limits::MAXIMUM_JOB_BYTES,
        };
        use tokio::time::Instant;

        let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
        let package =
            PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
        let pins = measure_test_pins(&node, &package).unwrap();
        let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
        let temporary = TempDir::new().unwrap();
        let path = temporary.path().join("synthetic-large.ndjson");
        let format = RawSnapshotFormat::Ndjson;
        let mut fixture = raw_snapshot_fixture_with_format(
            Utc::now(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            format,
        );

        write_large_raw_resume_fixture(&path, &mut fixture);
        let byte_count = fixture.manifest.byte_count;
        let logical = fixture.manifest.logical_checksum_sha256.clone().unwrap();
        validate_android_snapshot(
            &path,
            &fixture.manifest,
            &fixture.request,
            &fixture.accepted,
            None,
        )
        .unwrap();
        let binding = RawSnapshotBinding::from_admission(
            &fixture.request,
            &fixture.accepted,
            &fixture.manifest,
        )
        .unwrap();
        let preview = runner
            .compare_synthetic_raw_snapshot_stream(
                tokio::fs::File::open(&path).await.unwrap(),
                byte_count,
                format,
                &fixture.manifest.sha256,
                Some(&binding),
                Instant::now() + std::time::Duration::from_secs(180),
            )
            .await
            .unwrap();
        assert_eq!(preview, logical);
        println!("Bound NDJSON streamed {byte_count} exact synthetic bytes");

        for (format, context, limit) in [
            (
                RawSnapshotFormat::Json,
                Some(&binding),
                MAXIMUM_IN_MEMORY_JSON_BYTES,
            ),
            (
                RawSnapshotFormat::Ndjson,
                None,
                MAXIMUM_IN_MEMORY_JSON_BYTES,
            ),
            (RawSnapshotFormat::Ndjson, Some(&binding), MAXIMUM_JOB_BYTES),
        ] {
            assert!(matches!(
                runner
                    .compare_synthetic_raw_snapshot_stream(
                        &b""[..],
                        limit + 1,
                        format,
                        &fixture.manifest.sha256,
                        context,
                        Instant::now() + std::time::Duration::from_secs(15),
                    )
                    .await,
                Err(ClientError::FrameTooLarge)
            ));
        }
        for declared in [fixture.snapshot.len() - 1, fixture.snapshot.len() + 1] {
            assert!(matches!(
                runner
                    .compare_synthetic_raw_snapshot_stream(
                        fixture.snapshot.as_slice(),
                        declared as u64,
                        RawSnapshotFormat::Ndjson,
                        &fixture.manifest.sha256,
                        Some(&binding),
                        Instant::now() + std::time::Duration::from_secs(15),
                    )
                    .await,
                Err(ClientError::UnexpectedMessage)
            ));
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires an explicitly pinned offline Node runtime and preview"]
    async fn synthetic_android_raw_snapshot_compares_after_native_receipt() {
        use crate::direct::{PrivateAndroidRunner, measure_test_pins};
        use std::time::Duration;
        use tokio::time::Instant;

        let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
        let package =
            PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
        let pins = measure_test_pins(&node, &package).unwrap();
        let runner = PrivateAndroidRunner::from_installation(&node, &package, pins).unwrap();
        for format in [RawSnapshotFormat::Json, RawSnapshotFormat::Ndjson] {
            let (bytes, artifact_sha256, logical_sha256) =
                exercise_android_raw_snapshot_transfer(format);
            assert_eq!(
                runner
                    .compare_synthetic_raw_snapshot(
                        &bytes,
                        format,
                        &artifact_sha256,
                        None,
                        Instant::now() + Duration::from_secs(15),
                    )
                    .await
                    .unwrap(),
                logical_sha256,
            );
            let truncated = &bytes[..bytes.len() - 1];
            assert!(
                runner
                    .compare_synthetic_raw_snapshot(
                        truncated,
                        format,
                        &artifact_sha256,
                        None,
                        Instant::now() + Duration::from_secs(15),
                    )
                    .await
                    .is_err()
            );
        }
    }

    #[test]
    fn android_generated_file_transfer_commits_with_v2_destination_binding() {
        assert!(
            check_generated_file_transfer(false, crate::test_support::NoteCase::Legacy).is_some()
        );
    }

    #[test]
    fn android_scoped_note_transfer_survives_restart_and_rejects_legacy_stages() {
        assert!(
            check_generated_file_transfer(true, crate::test_support::NoteCase::Legacy).is_some()
        );
    }

    #[test]
    fn android_negotiated_notes_freeze_skips_and_bind_resume_authority() {
        use crate::test_support::NoteCase;
        for case in [
            NoteCase::Existing,
            NoteCase::SkipMissing,
            NoteCase::CreateMissing,
            NoteCase::RejectCapture,
        ] {
            assert_eq!(
                check_generated_file_transfer(true, case).is_none(),
                case == NoteCase::RejectCapture,
            );
        }
    }

    #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
    #[tokio::test]
    #[ignore = "requires a pinned offline Node preview or a protected native Windows slot"]
    async fn synthetic_android_generated_file_receipts_match_native() {
        use crate::test_support::NoteCase;

        let runner = generated_file_projection_runner();
        for (label, scoped, case, written, skipped) in [
            (
                "legacy",
                false,
                NoteCase::Legacy,
                &["daily.md"][..],
                &[][..],
            ),
            (
                "existing",
                true,
                NoteCase::Existing,
                &["daily.md"][..],
                &[][..],
            ),
            (
                "create missing",
                true,
                NoteCase::CreateMissing,
                &["daily.md"][..],
                &[][..],
            ),
            (
                "skip missing",
                true,
                NoteCase::SkipMissing,
                &[][..],
                &["daily.md"][..],
            ),
        ] {
            let (destination, job_id, native) =
                check_generated_file_transfer(scoped, case).unwrap();
            let candidate = project_generated_file(
                &runner,
                "generatedFileReceipt",
                "direct_generated_file_receipt",
                json!({
                    "jobId": job_id,
                    "destinationPath": destination,
                    "writtenPaths": written,
                    "skippedPaths": skipped,
                }),
            )
            .await;
            #[cfg(unix)]
            let expected = json!({"receipt": String::from_utf8(native).unwrap()});
            #[cfg(windows)]
            let expected =
                json!({"receiptBytes": native.len(), "receiptSha256": sha256_hex(&native)});
            assert_eq!(candidate, expected, "{label}");
        }
    }

    #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
    #[tokio::test]
    #[ignore = "requires a pinned offline Node preview or a protected native Windows slot"]
    async fn synthetic_android_generated_file_commit_replay_matches_native() {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Reply {
            action: GeneratedFileCommitAction,
        }

        let runner = generated_file_projection_runner();
        let before = sha256_hex(b"original file");
        let after = sha256_hex(b"durable stage");
        let other = sha256_hex(b"owner edit");
        for (before, current, expected) in [
            (None, None, GeneratedFileCommitAction::InstallStage),
            (
                None,
                Some(after.as_str()),
                GeneratedFileCommitAction::AlreadyInstalled,
            ),
            (
                None,
                Some(other.as_str()),
                GeneratedFileCommitAction::DestinationChanged,
            ),
            (
                Some(before.as_str()),
                Some(before.as_str()),
                GeneratedFileCommitAction::InstallStage,
            ),
            (
                Some(before.as_str()),
                None,
                GeneratedFileCommitAction::DestinationChanged,
            ),
            (
                Some(before.as_str()),
                Some(other.as_str()),
                GeneratedFileCommitAction::DestinationChanged,
            ),
            (
                Some(before.as_str()),
                Some(after.as_str()),
                GeneratedFileCommitAction::AlreadyInstalled,
            ),
            (
                Some(after.as_str()),
                Some(after.as_str()),
                GeneratedFileCommitAction::AlreadyInstalled,
            ),
        ] {
            let native = generated_file_commit_action(before, &after, current);
            assert_eq!(native, expected);
            let candidate = project_generated_file(
                &runner,
                "generatedFileCommit",
                "direct_generated_file_commit",
                json!({
                    "beforeSha256": before,
                    "afterSha256": after,
                    "currentSha256": current,
                }),
            )
            .await;
            let candidate: Reply = serde_json::from_value(candidate).unwrap();
            assert_eq!(candidate.action, native);
        }
    }

    #[cfg(unix)]
    pub(super) use crate::direct::PrivateAndroidRunner as GeneratedFileProjectionRunner;
    #[cfg(all(windows, target_arch = "x86_64"))]
    pub(super) use crate::direct::PrivateExportResultRunner as GeneratedFileProjectionRunner;

    #[cfg(unix)]
    fn generated_file_projection_runner() -> GeneratedFileProjectionRunner {
        let node = PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_NODE").unwrap());
        let package =
            PathBuf::from(std::env::var_os("HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE").unwrap());
        let pins = crate::direct::measure_test_pins(&node, &package).unwrap();
        GeneratedFileProjectionRunner::from_installation(&node, &package, pins).unwrap()
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    fn generated_file_projection_runner() -> GeneratedFileProjectionRunner {
        let slot = PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
        let archive = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
        let manifest = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
        GeneratedFileProjectionRunner::from_installed_slot(&slot, &archive, &manifest).unwrap()
    }

    #[cfg(unix)]
    async fn project_generated_file(
        runner: &GeneratedFileProjectionRunner,
        unix_role: &str,
        _windows_role: &str,
        input: Value,
    ) -> Value {
        use tokio::time::{Instant, timeout_at};
        let deadline = Instant::now() + std::time::Duration::from_secs(15);
        timeout_at(
            deadline,
            runner.replay_synthetic_generated_file_projection(
                json!({"version": 1, (unix_role): input}),
                deadline,
            ),
        )
        .await
        .unwrap()
        .unwrap()
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    async fn project_generated_file(
        runner: &GeneratedFileProjectionRunner,
        _unix_role: &str,
        windows_role: &str,
        input: Value,
    ) -> Value {
        runner
            .replay(
                json!({"version": 1, "role": windows_role, "input": input}),
                tokio::time::Instant::now() + std::time::Duration::from_secs(30),
                std::time::Duration::from_secs(10),
                &tokio_util::sync::CancellationToken::new(),
            )
            .await
            .unwrap()
    }

    #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
    #[tokio::test]
    #[ignore = "emits a synthetic native oracle or qualifies a protected Windows slot"]
    async fn synthetic_retained_path_admission_matches_reopened_native_journal() {
        let temporary = TempDir::new().unwrap();
        let target = temporary.path().join("destination");
        fs::create_dir(&target).unwrap();
        let layout = StorageLayout {
            root: temporary.path().join("data"),
        };
        let jobs = V2JobStore::new(layout.clone()).unwrap();
        let job = Uuid::from_u128(101);
        let mut fixture = raw_snapshot_fixture(
            Utc::now().with_nanosecond(0).unwrap(),
            Uuid::from_u128(102),
            Uuid::from_u128(103),
            job,
        );
        fixture.request.product = ExportProduct::GeneratedFilesV1 {
            settings_policy: v2::SettingsPolicy::SavedDeviceSettings,
            profile_reference: None,
        };
        fixture.request.destination = Some(v2::DestinationBinding {
            binding_sha256: GeneratedDestination::open(&target)
                .unwrap()
                .binding_sha256()
                .unwrap(),
            display_name: "synthetic".into(),
        });
        let fingerprint = v2::request_fingerprint(&fixture.request).unwrap();
        fixture.session.request_fingerprint.clone_from(&fingerprint);
        fixture.accepted.request_fingerprint = fingerprint;
        fixture.accepted.product_id = ProductId::GeneratedFilesV1;
        fixture.accepted.provider_id = None;
        fixture.accepted.settings_snapshot_sha256 = Some("2".repeat(64));
        fixture.manifest.kind = ArtifactKind::GeneratedFile;
        fixture.manifest.schema.id = "healthmd.generated-files".into();
        fixture.manifest.media_type = "text/markdown; charset=utf-8".into();
        fixture.manifest.write_mode = Some(v2::FileWriteMode::Overwrite);
        fixture.manifest.provider_id = None;
        fixture.manifest.logical_checksum_sha256 = None;
        fixture.manifest.snapshot_status = None;
        jobs.save(&V2JobRecord::new(
            fixture.request.clone(),
            Some(target.to_string_lossy().into()),
        ))
        .unwrap();
        let reopen = || {
            let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
            receiver
                .prepare(
                    fixture.request.clone(),
                    fixture.accepted.clone(),
                    fixture.session.clone(),
                )
                .unwrap();
            receiver
        };
        let declaration = |id, path: String| {
            let mut manifest = fixture.manifest.clone();
            manifest.artifact_id = Uuid::from_u128(id);
            manifest.relative_path = Some(path);
            manifest
        };
        let mut receiver = reopen();
        for id in 1..=33 {
            receiver
                .store_manifest(declaration(id, format!("fill/{id}.md")))
                .unwrap();
        }
        receiver
            .store_manifest(declaration(34, "Café.md".into()))
            .unwrap();
        receiver
            .store_manifest(declaration(35, "Archive/leaf.md".into()))
            .unwrap();
        drop(receiver);
        let journal = layout
            .v2_artifact_spools_dir()
            .join(job.to_string())
            .join("receiver-journal.json");
        #[cfg(all(windows, target_arch = "x86_64"))]
        let runner = generated_file_projection_runner();
        #[cfg(unix)]
        let mut results = Vec::new();
        for (id, path, admitted) in [
            (34, "Café.md", true),
            (34, "Cafe\u{301}.md", false),
            (99, "CAFE\u{301}.MD", false),
            (99, "ARCHIVE", false),
            (99, "CAFE\u{301}.md/new.md", false),
            (99, "COM¹.md", false),
            (99, "missing.md:stream", false),
            (99, "Archive/nearby.md", true),
        ] {
            let mut receiver = reopen();
            let retained: Vec<_> = [0, 32]
                .into_iter()
                .flat_map(|offset| {
                    receiver
                        .generated_path_page(offset)
                        .unwrap()
                        .into_iter()
                        .map(|(id, path)| (id, path.to_owned()))
                })
                .collect();
            assert_eq!(retained.len(), 35);
            assert_eq!(retained[33].1, "Café.md");
            let before = fs::read(&journal).unwrap();
            #[cfg(all(windows, target_arch = "x86_64"))]
            {
                let result = runner
                    .replay_synthetic_generated_path_admission(
                        (Uuid::from_u128(id), path),
                        &retained,
                        tokio::time::Instant::now() + std::time::Duration::from_secs(30),
                    )
                    .await
                    .unwrap();
                assert_eq!(result, json!({"admitted": admitted}));
                assert_eq!(fs::read(&journal).unwrap(), before);
            }
            let native = receiver
                .store_manifest(declaration(id, path.into()))
                .is_ok();
            assert_eq!(native, admitted);
            if !admitted {
                assert_eq!(fs::read(&journal).unwrap(), before);
            }
            assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
            #[cfg(unix)]
            results.push(
                json!({"candidate": [Uuid::from_u128(id).to_string(), path.to_owned()],
                                "retained": retained, "expected": {"admitted": native}}),
            );
        }
        #[cfg(unix)]
        {
            let oracle = PathBuf::from(std::env::var_os("HEALTHMD_GENERATED_PATH_ORACLE").unwrap());
            let file = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(oracle)
                .unwrap();
            serde_json::to_writer(file, &results).unwrap();
        }
    }

    #[allow(clippy::too_many_lines)]
    pub(super) fn check_generated_file_transfer(
        scoped: bool,
        case: crate::test_support::NoteCase,
    ) -> Option<(PathBuf, Uuid, Vec<u8>)> {
        use crate::test_support::NoteCase;
        let negotiated = case != NoteCase::Legacy;
        let missing = matches!(
            case,
            NoteCase::SkipMissing | NoteCase::CreateMissing | NoteCase::RejectCapture
        );
        let version = negotiated.then_some(1);
        let temporary = TempDir::new().unwrap();
        let destination_path = temporary.path().join("destination");
        fs::create_dir(&destination_path).unwrap();
        let existing = if scoped {
            crate::test_support::personal_journal()
        } else {
            "old".into()
        };
        if !missing {
            fs::write(destination_path.join("daily.md"), &existing).unwrap();
        }
        let destination = GeneratedDestination::open(&destination_path).unwrap();
        let layout = StorageLayout {
            root: temporary.path().join("data"),
        };
        let jobs = V2JobStore::new(layout.clone()).unwrap();
        let now = Utc::now().with_nanosecond(0).unwrap();
        let source_id = Uuid::new_v4();
        let destination_id = Uuid::new_v4();
        let job_id = Uuid::new_v4();
        let request = v2::ExportRequest {
            job_id,
            created_at: now,
            expires_at: now + Duration::days(7),
            source_installation_id: source_id,
            date_selection: DateSelection::Exact {
                start_date: "2026-07-23".into(),
                end_date: "2026-07-23".into(),
            },
            product: ExportProduct::GeneratedFilesV1 {
                settings_policy: v2::SettingsPolicy::SavedDeviceSettings,
                profile_reference: None,
            },
            destination: Some(v2::DestinationBinding {
                binding_sha256: destination.binding_sha256().unwrap(),
                display_name: "destination".into(),
            }),
        };
        jobs.save(&V2JobRecord::new(
            request.clone(),
            Some(destination_path.to_string_lossy().into()),
        ))
        .unwrap();
        let fingerprint = v2::request_fingerprint(&request).unwrap();
        let binding = PeerBinding {
            source_installation_id: source_id,
            destination_installation_id: destination_id,
        };
        let accepted = v2::ExportAccepted {
            job_id,
            accepted_at: now,
            peer_binding: binding.clone(),
            product_id: ProductId::GeneratedFilesV1,
            resolved_range: ResolvedRange {
                start_date: "2026-07-23".into(),
                end_date: "2026-07-23".into(),
                time_zone_id: "UTC".into(),
            },
            provider_id: None,
            settings_snapshot_sha256: Some("2".repeat(64)),
            request_fingerprint: fingerprint.clone(),
        };
        let session = TransferSession {
            session_id: Uuid::new_v4(),
            job_id,
            request_fingerprint: fingerprint.clone(),
            peer_binding: binding,
            partition_target_bytes: 32 * 1_024 * 1_024,
            created_at: now,
        };
        let data = if scoped {
            {
                let patch = crate::test_support::scoped_note_patch(true);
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
            crate::markdown::merge_personal_note(
                if missing { "" } else { &existing },
                std::str::from_utf8(&data).unwrap(),
            )
            .unwrap()
            .into_bytes()
        } else {
            b"old\nfresh".to_vec()
        };
        let digest = sha256_hex(&data);
        let artifact_id = Uuid::new_v4();
        let manifest = ArtifactManifest {
            scoped_note_policy: negotiated.then(|| {
                healthmd_protocol::notes::ScopedDailyNotePolicy {
                    version: 1,
                    record_profile: "android-sleep-v6".into(),
                    owner_date: "2026-07-23".into(),
                    calendar_timezone: "UTC".into(),
                    create_if_missing: case == NoteCase::CreateMissing,
                    inject_sections: true,
                }
            }),
            job_id,
            artifact_id,
            kind: ArtifactKind::GeneratedFile,
            schema: ArtifactSchema {
                id: "healthmd.generated-files".into(),
                major: 1,
            },
            media_type: "text/markdown; charset=utf-8".into(),
            byte_count: u64::try_from(data.len()).unwrap(),
            sha256: digest.clone(),
            logical_checksum_sha256: None,
            relative_path: Some("daily.md".into()),
            write_mode: Some(if scoped {
                v2::FileWriteMode::MergeMarkdownPreservingPreamble
            } else {
                v2::FileWriteMode::Append
            }),
            snapshot_status: None,
            provider_id: None,
        };
        let transfer_id = Uuid::new_v4();
        let partition = v2::TransferPartition {
            index: 0,
            transfer_id,
            artifact_id,
            artifact_offset: 0,
            byte_count: u64::try_from(data.len()).unwrap(),
            chunk_count: 1,
            sha256: digest.clone(),
            previous_sha256: None,
        };
        let mut receiver = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
        assert!(receiver.configure_scoped_daily_notes(Some(2)).is_err());
        receiver.configure_scoped_daily_notes(version).unwrap();
        receiver
            .prepare(request.clone(), accepted.clone(), session.clone())
            .unwrap();
        let mut unnegotiated = manifest.clone();
        unnegotiated.scoped_note_policy = Some(healthmd_protocol::notes::ScopedDailyNotePolicy {
            version: if negotiated { 2 } else { 1 },
            record_profile: "android-sleep-v6".into(),
            owner_date: "2026-07-23".into(),
            calendar_timezone: "UTC".into(),
            create_if_missing: false,
            inject_sections: true,
        });
        assert!(receiver.store_manifest(unnegotiated).is_err());
        if !scoped {
            let target = destination_path.join("daily.md");
            let oversized = b"unrelated existing synthetic note";
            fs::write(&target, oversized).unwrap();
            assert!(matches!(
                receiver.store_manifest(manifest.clone()),
                Err(ClientError::InvalidTransfer(reason))
                    if reason == "existing destination exceeds bounded stage amplification"
            ));
            assert_eq!(fs::read(&target).unwrap(), oversized);
            fs::write(target, &existing).unwrap();
        }
        #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
        if destination_binding::witness::active() {
            destination_identity::Refusal::new(&receiver, &destination_path, job_id)
                .check(|| receiver.store_manifest(manifest.clone()));
        }
        receiver.store_manifest(manifest.clone()).unwrap();
        if manifest_admission_witness::active() {
            let journal = receiver
                .session_directory(job_id)
                .unwrap()
                .join("receiver-journal.json");
            let before = fs::read(&journal).unwrap();
            let mut collision = manifest.clone();
            collision.artifact_id = Uuid::new_v4();
            collision.relative_path = Some("DAILY.MD".into());
            assert!(matches!(receiver.store_manifest(collision),
                Err(ClientError::InvalidTransfer(reason)) if reason == "generated artifact destination collision"));
            assert_eq!(fs::read(journal).unwrap(), before);
        }
        receiver
            .disposition(TransferOpen {
                session: session.clone(),
                partition,
            })
            .unwrap();
        receiver
            .receive_binary_frame(
                &encode_binary_chunk(&TransferChunk {
                    transfer_id: SwiftUuid(transfer_id),
                    sequence: 1,
                    data: data.clone(),
                    sha256: digest.clone(),
                })
                .unwrap(),
            )
            .unwrap();
        receiver
            .commit_partition(&TransferPartitionComplete {
                session_id: session.session_id,
                job_id,
                partition_index: 0,
                transfer_id,
                partition_sha256: digest.clone(),
            })
            .unwrap();
        let finalize = TransferFinalize {
            session_id: session.session_id,
            job_id,
            request_fingerprint: fingerprint,
            total_partitions: 1,
            total_bytes: u64::try_from(data.len()).unwrap(),
            final_partition_sha256: Some(digest),
        };
        assert!(receiver.configure_scoped_daily_notes(version).is_err());
        if negotiated {
            let original_range = receiver
                .journal
                .as_ref()
                .unwrap()
                .accepted
                .resolved_range
                .clone();
            receiver
                .journal
                .as_mut()
                .unwrap()
                .accepted
                .resolved_range
                .end_date = "2026-07-24".into();
            let mut outside_request = manifest.clone();
            outside_request.artifact_id = Uuid::new_v4();
            outside_request.relative_path = Some("outside-request.md".into());
            outside_request
                .scoped_note_policy
                .as_mut()
                .unwrap()
                .owner_date = "2026-07-24".into();
            assert!(
                matches!(receiver.store_manifest(outside_request), Err(ClientError::InvalidTransfer(message))
                if message == "scoped note range does not match request")
            );
            receiver.journal.as_mut().unwrap().accepted.resolved_range = original_range;
            let mut no_capability = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
            assert!(
                no_capability
                    .prepare(request.clone(), accepted.clone(), session.clone())
                    .is_err()
            );
            for field in [
                "profile", "date", "clock", "policy", "mode", "media", "size",
            ] {
                let mut changed = manifest.clone();
                changed.artifact_id = Uuid::new_v4();
                changed.relative_path = Some(format!("invalid-{field}.md"));
                match field {
                    "profile" => {
                        changed.scoped_note_policy.as_mut().unwrap().record_profile =
                            "apple-v11".into();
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
                    "mode" => changed.write_mode = Some(v2::FileWriteMode::Overwrite),
                    "media" => changed.media_type = "application/json".into(),
                    "size" => changed.byte_count = MAXIMUM_SCOPED_NOTE_BYTES + 1,
                    _ => unreachable!(),
                }
                assert!(receiver.store_manifest(changed).is_err());
            }
        }
        if case == NoteCase::RejectCapture {
            let error = receiver.finalize(&finalize).unwrap_err();
            assert!(matches!(error, ClientError::InvalidTransfer(ref message)
                if message == "scoped daily note does not match its accepted policy"));
            assert!(!destination_path.join("daily.md").exists());
            let path = receiver
                .session_directory(job_id)
                .unwrap()
                .join("receiver-journal.json");
            let journal = load_journal(&path).unwrap();
            assert!(journal.skipped_notes.is_empty());
            assert!(journal.commit_plans.is_empty());
            return None;
        }
        if case == NoteCase::SkipMissing {
            let mut interrupted = receiver.journal.clone().unwrap();
            receiver
                .finalize_generated_files(&mut interrupted, |_, _, _| {})
                .unwrap();
            assert!(interrupted.skipped_notes.contains(&artifact_id));
            assert!(interrupted.commit_plans.is_empty());
            assert!(!destination_path.join("daily.md").exists());
            assert!(
                !receiver
                    .session_directory(job_id)
                    .unwrap()
                    .join(format!("commit-{artifact_id}.stage"))
                    .exists()
            );
            for corruption in ["unknown_id", "create", "version", "missing_version", "plan"] {
                let mut changed = interrupted.clone();
                match corruption {
                    "unknown_id" => {
                        changed.skipped_notes.insert(Uuid::new_v4());
                    }
                    "create" => {
                        changed
                            .manifests
                            .get_mut(&artifact_id)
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
                            artifact_id,
                            CommitPlan {
                                artifact_id,
                                relative_path: "daily.md".into(),
                                before_sha256: None,
                                after_sha256: manifest.sha256.clone(),
                                stage_path: receiver
                                    .session_directory(job_id)
                                    .unwrap()
                                    .join(format!("commit-{artifact_id}.stage"))
                                    .to_string_lossy()
                                    .into(),
                                committed: true,
                            },
                        );
                    }
                    _ => unreachable!(),
                }
                save_journal(&layout, &changed).unwrap();
                let mut rejected = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
                rejected.configure_scoped_daily_notes(version).unwrap();
                assert!(
                    rejected
                        .prepare(request.clone(), accepted.clone(), session.clone())
                        .is_err()
                );
                assert!(!destination_path.join("daily.md").exists());
            }
            save_journal(&layout, &interrupted).unwrap();
            fs::write(destination_path.join("daily.md"), b"Created after skip").unwrap();
            let mut reopened = V2ArtifactReceiver::new(layout.clone(), jobs.clone());
            reopened.configure_scoped_daily_notes(version).unwrap();
            reopened
                .prepare(request.clone(), accepted.clone(), session.clone())
                .unwrap();
            let partition = partition_path(&layout, job_id, 0).unwrap();
            let saved_bytes = fs::read(&partition).unwrap();
            fs::write(&partition, b"corrupt").unwrap();
            let source = reopened
                .session_directory(job_id)
                .unwrap()
                .join(format!("artifact-{artifact_id}.bin"));
            fs::write(source, b"corrupt").unwrap();
            assert!(reopened.finalize(&finalize).is_err());
            assert_eq!(
                fs::read(destination_path.join("daily.md")).unwrap(),
                b"Created after skip"
            );
            fs::write(&partition, saved_bytes).unwrap();
            assert!(reopened.finalize(&finalize).is_err());
            reopened.prepare(request, accepted, session).unwrap();
            let (acknowledgement, observations) = reopened.finalize_for_runner(&finalize).unwrap();
            assert_eq!(
                observations,
                Some(json!({"manifestCount": 1, "skippedCount": 1, "rows": []}))
            );
            assert_eq!(
                reopened.published_finalization(job_id).unwrap()["skippedArtifacts"],
                json!([artifact_id])
            );
            let receipt = reopened.receipt(job_id).unwrap();
            let payload: Value = serde_json::from_slice(&fs::read(&receipt.path).unwrap()).unwrap();
            assert_eq!(payload["files_written"], 0);
            assert_eq!(payload["relative_paths"], json!([]));
            assert_eq!(payload["skipped_relative_paths"], json!(["daily.md"]));
            assert_eq!(reopened.finalize(&finalize).unwrap(), acknowledgement);
            assert_eq!(
                fs::read(destination_path.join("daily.md")).unwrap(),
                b"Created after skip"
            );
            reopened.acknowledge_completion(job_id).unwrap();
            assert_eq!(
                V2ArtifactReceiver::new(layout, jobs)
                    .receipt(job_id)
                    .unwrap(),
                receipt
            );
            return Some((
                destination.root().to_owned(),
                job_id,
                fs::read(receipt.path).unwrap(),
            ));
        }
        #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
        if destination_binding::witness::active() {
            destination_identity::Refusal::new(&receiver, &destination_path, job_id)
                .check(|| receiver.finalize(&finalize));
            receiver
                .prepare(request.clone(), accepted.clone(), session.clone())
                .unwrap();
        }
        let _acknowledgement = receiver.finalize(&finalize).unwrap();
        assert_eq!(
            fs::read(destination_path.join("daily.md")).unwrap(),
            expected
        );
        #[cfg(any(unix, all(windows, target_arch = "x86_64")))]
        if destination_binding::witness::active() {
            let journal_path = receiver
                .session_directory(job_id)
                .unwrap()
                .join("receiver-journal.json");
            let saved = load_journal(&journal_path).unwrap();
            let plan = &saved.commit_plans[&artifact_id];
            let stage = PathBuf::from(&plan.stage_path);
            let stage_bytes = fs::read(&stage).unwrap();
            let receipt = receiver.receipt(job_id).unwrap();
            destination_identity::Refusal::new(&receiver, &destination_path, job_id)
                .check(|| receiver.store_manifest(manifest.clone()));
            receiver.store_manifest(manifest.clone()).unwrap();
            assert_eq!(
                load_journal(&journal_path).unwrap().commit_plans,
                saved.commit_plans
            );
            destination_identity::Refusal::new(&receiver, &destination_path, job_id)
                .check(|| receiver.finalize(&finalize));
            receiver
                .prepare(request.clone(), accepted.clone(), session.clone())
                .unwrap();
            let action = std::cell::Cell::new(None);
            let retry = SYNTHETIC_GENERATED_FILE_ACTION.sync_scope((job_id, action), || {
                let acknowledgement = receiver.finalize(&finalize).unwrap();
                SYNTHETIC_GENERATED_FILE_ACTION.with(|(_, observed)| {
                    assert_eq!(
                        observed.get(),
                        Some(GeneratedFileCommitAction::AlreadyInstalled)
                    );
                });
                acknowledgement
            });
            assert_eq!(retry, _acknowledgement);
            assert_eq!(receiver.receipt(job_id).unwrap(), receipt);
            assert_eq!(fs::read(stage).unwrap(), stage_bytes);
            assert_eq!(
                fs::read(destination_path.join("daily.md")).unwrap(),
                expected
            );
        }
        if !scoped {
            let path = receiver
                .session_directory(job_id)
                .unwrap()
                .join("receiver-journal.json");
            let mut saved = load_journal(&path).unwrap();
            let plans = saved.commit_plans.clone();
            saved.version = LEGACY_JOURNAL_VERSION;
            save_journal(&receiver.layout, &saved).unwrap();
            let mut reopened = V2ArtifactReceiver::new(receiver.layout.clone(), jobs.clone());
            reopened.configure_scoped_daily_notes(Some(1)).unwrap();
            reopened
                .prepare(saved.request, saved.accepted, saved.session)
                .unwrap();
            let upgraded = load_journal(&path).unwrap();
            assert_eq!(upgraded.version, JOURNAL_VERSION);
            assert_eq!(upgraded.commit_plans, plans);
            assert_eq!(
                fs::read(destination_path.join("daily.md")).unwrap(),
                expected
            );
        }
        if scoped {
            let path = receiver
                .session_directory(job_id)
                .unwrap()
                .join("receiver-journal.json");
            let original = load_journal(&path).unwrap();
            for committed in [false, true] {
                let mut saved = original.clone();
                saved.commit_plans.get_mut(&artifact_id).unwrap().committed = committed;
                saved.version = LEGACY_JOURNAL_VERSION;
                save_journal(&receiver.layout, &saved).unwrap();
                let mut reopened = V2ArtifactReceiver::new(receiver.layout.clone(), jobs.clone());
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
                assert_eq!(
                    fs::read(destination_path.join("daily.md")).unwrap(),
                    expected
                );
            }
            let mut saved = original.clone();
            saved.commit_plans.get_mut(&artifact_id).unwrap().committed = false;
            save_journal(&receiver.layout, &saved).unwrap();
            let target = destination_path.join("daily.md");
            let stage = Path::new(&saved.commit_plans[&artifact_id].stage_path);
            let stage_bytes = fs::read(stage).unwrap();
            let original_ack_digest = receiver.receipt(job_id).unwrap().sha256;
            fs::File::options()
                .write(true)
                .open(&target)
                .unwrap()
                .set_times(
                    fs::FileTimes::new()
                        .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(60)),
                )
                .unwrap();
            let installed_at = fs::metadata(&target).unwrap().modified().unwrap();
            let mut cold = V2ArtifactReceiver::new(receiver.layout.clone(), jobs.clone());
            cold.configure_scoped_daily_notes(version).unwrap();
            cold.prepare(
                saved.request.clone(),
                saved.accepted.clone(),
                saved.session.clone(),
            )
            .unwrap();
            fs::write(stage, b"changed after stage creation").unwrap();
            assert!(matches!(
                cold.finalize(&finalize),
                Err(ClientError::InvalidTransfer(reason)) if reason == "durable v2 commit stage digest changed"
            ));
            assert!(!load_journal(&path).unwrap().commit_plans[&artifact_id].committed);
            assert_eq!(
                fs::metadata(&target).unwrap().modified().unwrap(),
                installed_at
            );
            fs::write(stage, stage_bytes).unwrap();
            cold.prepare(
                saved.request.clone(),
                saved.accepted.clone(),
                saved.session.clone(),
            )
            .unwrap();
            let acknowledgement = cold.finalize(&finalize).unwrap();
            assert_eq!(
                acknowledgement.response_sha256.as_deref(),
                Some(original_ack_digest.as_str())
            );
            assert!(load_journal(&path).unwrap().commit_plans[&artifact_id].committed);
            assert_eq!(
                fs::metadata(&target).unwrap().modified().unwrap(),
                installed_at
            );
            assert_eq!(fs::read(&target).unwrap(), expected);

            save_journal(&receiver.layout, &saved).unwrap();
            if missing {
                fs::remove_file(destination_path.join("daily.md")).unwrap();
            } else {
                fs::write(destination_path.join("daily.md"), &existing).unwrap();
            }
            let mut reopened = V2ArtifactReceiver::new(receiver.layout.clone(), jobs.clone());
            reopened.configure_scoped_daily_notes(version).unwrap();
            reopened
                .prepare(saved.request, saved.accepted, saved.session)
                .unwrap();
            reopened.finalize(&finalize).unwrap();
            assert_eq!(
                fs::read(destination_path.join("daily.md")).unwrap(),
                expected
            );
            let receipt = reopened.receipt(job_id).unwrap();
            let payload: Value = serde_json::from_slice(&fs::read(receipt.path).unwrap()).unwrap();
            assert_eq!(payload["files_written"], 1);
            fs::write(destination_path.join("daily.md"), b"changed by owner").unwrap();
            assert!(matches!(
                reopened.finalize(&finalize),
                Err(ClientError::InvalidTransfer(reason)) if reason == "generated destination changed before commit"
            ));
            assert_eq!(
                fs::read(destination_path.join("daily.md")).unwrap(),
                b"changed by owner"
            );
        }
        if !scoped {
            receiver.store_manifest(manifest.clone()).unwrap();
            let mut changed = manifest;
            changed.sha256 = "0".repeat(64);
            assert!(receiver.store_manifest(changed).is_err());
            assert_eq!(
                fs::read(destination_path.join("daily.md")).unwrap(),
                expected
            );
        }
        receiver.acknowledge_completion(job_id).unwrap();
        assert_eq!(jobs.load(job_id).unwrap().state, JobState::Completed);
        let receipt = receiver.receipt(job_id).unwrap();
        Some((
            destination.root().to_owned(),
            job_id,
            fs::read(receipt.path).unwrap(),
        ))
    }

    #[test]
    fn android_raw_record_validation_preserves_android_number_lexemes() {
        let unhashed = r#"{"endTime":null,"endZoneOffsetSeconds":null,"fields":{"quantity":{"number":1.0E-6}},"metadata":null,"nativeIdentity":"nutrition:1","providerPayload":null,"recordKind":"health_connect_record","source":{},"startTime":null,"startZoneOffsetSeconds":null,"wireType":"nutrition"}"#;
        let hash = sha256_hex(unhashed.as_bytes());
        let raw = format!(
            r#"{{"endTime":null,"endZoneOffsetSeconds":null,"fields":{{"quantity":{{"number":1.0E-6}}}},"hash":"{hash}","metadata":null,"nativeIdentity":"nutrition:1","providerPayload":null,"recordKind":"health_connect_record","source":{{}},"startTime":null,"startZoneOffsetSeconds":null,"wireType":"nutrition"}}"#
        );
        let raw: Box<RawValue> = serde_json::from_str(&raw).unwrap();
        let value = parse_raw_value(&raw, "record fixture is malformed").unwrap();

        assert!(validate_raw_record_inner(&value, None).is_err());
        validate_raw_record_with_raw(&value, &raw).unwrap();
        assert_eq!(
            canonical_raw_object_without(&raw, "hash").unwrap(),
            unhashed.as_bytes()
        );
        assert_ne!(canonical_json(&value).unwrap(), unhashed.as_bytes());
    }

    #[test]
    fn raw_snapshot_validation_rejects_placeholder_records_and_issues() {
        assert!(validate_raw_record_inner(&Value::Null, None).is_err());
        assert!(validate_raw_record_inner(&json!({"wireType": "StepsRecord"}), None).is_err());
        assert!(validate_raw_issue(&json!({"code": "read_error"})).is_err());
    }

    #[test]
    fn generated_relative_paths_reject_aliases_and_traversal() {
        assert!(validate_generated_relative_path("../private.json").is_err());
        assert!(validate_generated_relative_path("folder\\private.json").is_err());
        assert!(validate_generated_relative_path("folder//private.json").is_err());
        assert!(validate_generated_relative_path("folder/./private.json").is_err());
        assert!(validate_generated_relative_path("CON.json").is_err());
        assert!(validate_generated_relative_path("folder/health.md").is_ok());
    }
}
