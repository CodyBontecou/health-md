//! Agent Data ingestion protocol v1 — the local Rust half.
//!
//! Implements the settled ingestion semantics of
//! `packages/contracts/agent-data/v1/contract.md` against the `SQLite` store:
//! strict upload-manifest validation mirroring `agent-data-ingest.schema.json`
//! (unknown-field rejection, bounds, formats), artifact-byte integrity
//! verification, health-free receipts exactly matching
//! `agent-ingest-response.schema.json`, and atomic, non-destructive promotion
//! into owner-date partitions.
//!
//! Rejection codes are the four stable v1 classes: `truncated`,
//! `checksum_invalid`, `manifest_incomplete`, and `transient`. The
//! `transient` mapping documented in `apps/cli/docs/agent-data.md` is
//! local-file-only for `healthmd data ingest`: it is produced when the
//! artifact file cannot be read as bytes at dispatch time. The ingestion
//! gateway (`healthmd data ingest-serve`, `ingest_http.rs`) adds exactly one
//! surface divergence through [`IngestSurface`]: an unfinalized partial
//! upload is the retryable `transient` class for the gateway reading, while
//! the local classification stays `manifest_incomplete`. Every other
//! validation, integrity, promotion, and receipt path is shared.

use std::path::{Path, PathBuf};

use chrono::{NaiveDate, Utc};
use rusqlite::{Connection, OptionalExtension as _, params};
use serde::Deserialize;
use serde_json::{Value, json};

use super::DataStoreOpenError;
use super::data_backend::{
    self, ArtifactEntry, ArtifactSchema, PhysicalFormat, RecordEntry, sha256_hex,
};
use super::data_sqlite;

/// Schema identity of the upload manifest contract.
pub(super) const INGEST_MANIFEST_SCHEMA: &str = "healthmd.agent_data_ingest";
/// Schema identity of the health-free receipt contract.
pub(super) const INGEST_RESPONSE_SCHEMA: &str = "healthmd.agent_ingest_response";
/// Concrete version of both ingestion contracts.
pub(super) const INGEST_SCHEMA_VERSION: u64 = 1;
/// Upload bound shared with the read model's JSON artifact bound (64 MiB).
const MAXIMUM_UPLOAD_BYTES: u64 = 67_108_864;
/// Bound for the `covered_owner_dates` list of a finalized partial upload.
const MAXIMUM_COVERED_OWNER_DATES: usize = 400;
/// Local bound for the manifest document itself; a valid manifest is tiny.
pub(super) const MAXIMUM_MANIFEST_BYTES: u64 = 1_048_576;
/// Byte bound for scanning one framed manifest line (the manifest document
/// bound plus its terminating newline), shared with the gateway framing
/// parser in `ingest_http.rs`.
pub(super) const INGEST_MANIFEST_LINE_BOUND_BYTES: usize = 1_048_577;
/// Identifier length bound mirroring the manifest schema's `maxLength`.
const MAXIMUM_IDENTIFIER_CHARS: usize = 128;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ArtifactKind {
    HealthDataDaily,
    ExternalProviderDaily,
    RawSnapshot,
    RawChanges,
}

impl ArtifactKind {
    const fn requires_complete(self) -> bool {
        matches!(self, Self::RawSnapshot | Self::RawChanges)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Platform {
    Apple,
    Android,
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum Completeness {
    Complete,
    Partial { covered_owner_dates: Vec<String> },
}

impl Completeness {
    const fn type_text(&self) -> &'static str {
        match self {
            Self::Complete => "complete",
            Self::Partial { .. } => "partial",
        }
    }

    fn to_json(&self) -> Value {
        match self {
            Self::Complete => json!({"type": "complete"}),
            Self::Partial {
                covered_owner_dates,
            } => json!({
                "type": "partial",
                "finalized": true,
                "covered_owner_dates": covered_owner_dates
            }),
        }
    }
}

/// Strict wire form of `agent-data-ingest.schema.json` v1.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ManifestWire {
    schema: String,
    schema_version: u64,
    artifact_kind: ArtifactKindWire,
    platform: PlatformWire,
    artifact_schema: String,
    artifact_schema_version: u64,
    owner_date: String,
    physical_format: PhysicalFormatWire,
    media_type: String,
    byte_count: u64,
    sha256: String,
    /// Optional, strictly informational declared record count
    /// (`agent-data-ingest.schema.json`: integer, minimum 1). Ingestion
    /// attaches no v1 semantics to it; the stored index derives from the
    /// verified bytes alone.
    record_count: Option<u64>,
    completeness: CompletenessWire,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ArtifactKindWire {
    HealthDataDaily,
    ExternalProviderDaily,
    RawSnapshot,
    RawChanges,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum PlatformWire {
    Apple,
    Android,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum PhysicalFormatWire {
    Json,
    Ndjson,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum CompletenessWire {
    Complete,
    Partial {
        finalized: bool,
        covered_owner_dates: Vec<String>,
    },
}

/// A validated upload manifest.
#[derive(Debug)]
pub(super) struct IngestManifest {
    artifact_kind: ArtifactKind,
    #[allow(dead_code)]
    platform: Platform,
    artifact_schema: String,
    artifact_schema_version: u64,
    owner_date: String,
    physical_format: PhysicalFormat,
    media_type: String,
    byte_count: u64,
    sha256: String,
    /// Informational declared record count; never cross-checked against the
    /// artifact bytes (v1 attaches no semantics to a disagreeing count).
    #[allow(dead_code)]
    record_count: Option<u64>,
    completeness: Completeness,
}

impl IngestManifest {
    /// Strictly decode and validate one manifest value.
    ///
    /// Mirrors the JSON schema the way the read model validates its contracts:
    /// unknown fields are rejected, every bound and format is enforced, and any
    /// failure leaves the manifest structurally incomplete or unidentifiable.
    fn from_value(value: Value) -> Result<Self, ()> {
        // serde's internally tagged enums cannot reject unknown variant fields,
        // so the completeness grammar is enforced on the raw object as well.
        enforce_completeness_grammar(value.get("completeness"))?;
        let wire: ManifestWire = serde_json::from_value(value).map_err(|_| ())?;
        if wire.schema != INGEST_MANIFEST_SCHEMA || wire.schema_version != INGEST_SCHEMA_VERSION {
            return Err(());
        }
        let completeness = match wire.completeness {
            CompletenessWire::Complete => Completeness::Complete,
            CompletenessWire::Partial {
                finalized: false,
                covered_owner_dates: _,
            } => return Err(()),
            CompletenessWire::Partial {
                finalized: true,
                covered_owner_dates,
            } => Completeness::Partial {
                covered_owner_dates,
            },
        };
        let manifest = Self {
            artifact_kind: match wire.artifact_kind {
                ArtifactKindWire::HealthDataDaily => ArtifactKind::HealthDataDaily,
                ArtifactKindWire::ExternalProviderDaily => ArtifactKind::ExternalProviderDaily,
                ArtifactKindWire::RawSnapshot => ArtifactKind::RawSnapshot,
                ArtifactKindWire::RawChanges => ArtifactKind::RawChanges,
            },
            platform: match wire.platform {
                PlatformWire::Apple => Platform::Apple,
                PlatformWire::Android => Platform::Android,
            },
            artifact_schema: wire.artifact_schema,
            artifact_schema_version: wire.artifact_schema_version,
            owner_date: wire.owner_date,
            physical_format: match wire.physical_format {
                PhysicalFormatWire::Json => PhysicalFormat::Json,
                PhysicalFormatWire::Ndjson => PhysicalFormat::Ndjson,
            },
            media_type: wire.media_type,
            byte_count: wire.byte_count,
            sha256: wire.sha256,
            record_count: wire.record_count,
            completeness,
        };
        manifest.validate()?;
        Ok(manifest)
    }

    fn validate(&self) -> Result<(), ()> {
        if self.artifact_schema.is_empty()
            || self.artifact_schema.chars().count() > MAXIMUM_IDENTIFIER_CHARS
        {
            return Err(());
        }
        if self.artifact_schema_version == 0 {
            return Err(());
        }
        if !is_strict_date(&self.owner_date) {
            return Err(());
        }
        if self.media_type.is_empty() || self.media_type.chars().count() > MAXIMUM_IDENTIFIER_CHARS
        {
            return Err(());
        }
        if self.byte_count == 0 || self.byte_count > MAXIMUM_UPLOAD_BYTES {
            return Err(());
        }
        if !is_lowercase_sha256(&self.sha256) {
            return Err(());
        }
        if self.record_count.is_some_and(|count| count == 0) {
            return Err(());
        }
        if let Completeness::Partial {
            covered_owner_dates,
        } = &self.completeness
        {
            if covered_owner_dates.is_empty()
                || covered_owner_dates.len() > MAXIMUM_COVERED_OWNER_DATES
            {
                return Err(());
            }
            let mut seen = std::collections::BTreeSet::new();
            for date in covered_owner_dates {
                if !is_strict_date(date) || !seen.insert(date.clone()) {
                    return Err(());
                }
            }
        }
        if self.artifact_kind.requires_complete()
            && !matches!(self.completeness, Completeness::Complete)
        {
            return Err(());
        }
        Ok(())
    }
}

/// Reject any completeness object whose key set differs from the documented
/// grammar (`{"type"}` or `{"type", "finalized", "covered_owner_dates"}`).
fn enforce_completeness_grammar(completeness: Option<&Value>) -> Result<(), ()> {
    let Some(object) = completeness.and_then(Value::as_object) else {
        return Err(());
    };
    match object.get("type").and_then(Value::as_str) {
        Some("complete") => {
            if object.len() != 1 {
                return Err(());
            }
        }
        Some("partial") => {
            if object.len() != 3
                || !object.contains_key("finalized")
                || !object.contains_key("covered_owner_dates")
            {
                return Err(());
            }
        }
        _ => return Err(()),
    }
    Ok(())
}

fn is_lowercase_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_strict_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| matches!(index, 4 | 7) || byte.is_ascii_digit())
        && NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok()
}

/// The four stable v1 rejection classes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Rejection {
    Truncated,
    Transient,
    ChecksumInvalid,
    ManifestIncomplete,
}

impl Rejection {
    const fn code(self) -> &'static str {
        match self {
            Self::Truncated => "truncated",
            Self::Transient => "transient",
            Self::ChecksumInvalid => "checksum_invalid",
            Self::ManifestIncomplete => "manifest_incomplete",
        }
    }
}

/// The surface one upload arrives through.
///
/// The single behavioral difference between surfaces is the
/// unfinalized-partial completeness shape: the strict manifest grammar
/// rejects it on every surface (the schema stays frozen — `finalized`
/// remains `const: true`), but the surfaces CLASSIFY the rejection
/// differently. This is the only seam between the local CLI command and the
/// ingestion gateway; every other validation, integrity, promotion, and
/// receipt path is shared byte-for-byte.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum IngestSurface {
    /// `healthmd data ingest`: an unfinalized partial is a strict-grammar
    /// violation rejected as `manifest_incomplete` (the unchanged cycle-2
    /// local classification).
    LocalCli,
    /// `healthmd data ingest-serve`: an unfinalized partial is the retryable
    /// `transient` class — the gateway reading of an upload that is still in
    /// progress on the phone.
    Gateway,
}

/// Detect the unfinalized-partial shape BEFORE strict schema/grammar
/// validation (case 5 of the frozen gateway transport mapping).
///
/// The shape is a manifest object whose `completeness` is an object with
/// `type` equal to `"partial"` and `finalized` equal to JSON `false`. A
/// missing or non-boolean `finalized` is NOT this shape: it is a grammar
/// violation and stays `manifest_incomplete` on every surface, because it
/// identifies a structurally incomplete manifest document rather than an
/// explicitly unfinalized upload.
pub(super) fn unfinalized_partial_shape(value: &Value) -> bool {
    value
        .get("completeness")
        .and_then(Value::as_object)
        .is_some_and(|completeness| {
            completeness.get("type").and_then(Value::as_str) == Some("partial")
                && completeness.get("finalized") == Some(&Value::Bool(false))
        })
}

/// Classify one manifest document under a surface's rejection policy.
///
/// The gateway's unfinalized-partial shape (detected before strict
/// validation) classifies as `transient`; every other rejected shape
/// classifies as `manifest_incomplete` on both surfaces, and every accepted
/// manifest is identical on both surfaces.
pub(super) fn validated_manifest(
    value: Value,
    surface: IngestSurface,
) -> Result<IngestManifest, Rejection> {
    if matches!(surface, IngestSurface::Gateway) && unfinalized_partial_shape(&value) {
        return Err(Rejection::Transient);
    }
    IngestManifest::from_value(value).map_err(|()| Rejection::ManifestIncomplete)
}

/// Ingest one manifest-described artifact upload into the `SQLite` store.
///
/// Rejected uploads are protocol outcomes and are returned as receipts; only
/// an unusable store or invalid argument paths surface as errors, because no
/// receipt could be produced for them.
///
/// # Errors
///
/// Returns a [`DataStoreOpenError`] with a health-free reason when the
/// argument paths or the database are unusable.
pub(super) fn ingest_upload_observed(
    database: &Path,
    manifest_path: &Path,
    artifact_path: &Path,
    observe: Option<&IngestObserver>,
    promotion: Option<&dyn IngestPromotionObserver>,
) -> Result<Value, DataStoreOpenError> {
    let database = validated_ingest_database_path(database, manifest_path, artifact_path)?;
    if !manifest_path.is_absolute() {
        return Err(DataStoreOpenError::new(
            "the Agent Data manifest path must be absolute",
        ));
    }
    if !artifact_path.is_absolute() {
        return Err(DataStoreOpenError::new(
            "the Agent Data artifact path must be absolute",
        ));
    }
    let mut connection = data_sqlite::open_read_write(&database)?;
    data_sqlite::migrate(&mut connection)?;

    let Some(manifest_bytes) = read_manifest_bytes(manifest_path) else {
        return Ok(rejected_receipt(Rejection::ManifestIncomplete, None));
    };
    let manifest = serde_json::from_slice::<Value>(&manifest_bytes)
        .ok()
        .and_then(|value| validated_manifest(value, IngestSurface::LocalCli).ok());
    let Some(manifest) = manifest else {
        return Ok(manifest_refusal(
            &manifest_bytes,
            IngestSurface::LocalCli,
            Rejection::ManifestIncomplete,
            observe,
        ));
    };

    let emit = |count, digest, receipt: Value| {
        if let Some(observe) = observe {
            observe(IngestObservation {
                surface: "local",
                manifest: &manifest_bytes,
                declared_artifact_sha256: Some(&manifest.sha256),
                measured_artifact_sha256: digest,
                artifact_byte_count: count,
                partition: receipt.get("partition"),
                receipt: &receipt,
            });
        }
        receipt
    };
    let partition = || partition_view(&connection, &manifest.owner_date);
    let bytes = match read_artifact_bytes(artifact_path, manifest.byte_count) {
        ArtifactRead::Bytes(bytes) => bytes,
        ArtifactRead::Transient => {
            return Ok(emit(
                None,
                None,
                rejected_receipt(Rejection::Transient, partition()?),
            ));
        }
        ArtifactRead::Truncated(count) => {
            return Ok(emit(
                Some(count),
                None,
                rejected_receipt(Rejection::Truncated, partition()?),
            ));
        }
    };
    let digest = sha256_hex(&bytes);
    let count = Some(bytes.len() as u64);
    if digest != manifest.sha256 {
        return Ok(emit(
            count,
            Some(&digest),
            rejected_receipt(Rejection::ChecksumInvalid, partition()?),
        ));
    }

    let artifact_format = data_backend::physical_format_from_extension(
        artifact_path.extension().and_then(|value| value.to_str()),
    );
    promote_verified_upload(
        &mut connection,
        &manifest,
        &manifest_bytes,
        &bytes,
        artifact_format,
        promotion,
    )?;
    let partition = partition_view_of_revision(&connection, &manifest)?
        .ok_or_else(|| DataStoreOpenError::new("the Agent Data ingest could not be completed"))?;
    Ok(emit(
        count,
        Some(&digest),
        accepted_receipt(&manifest, partition),
    ))
}

fn accepted_receipt(manifest: &IngestManifest, partition: Value) -> Value {
    json!({
        "schema": INGEST_RESPONSE_SCHEMA,
        "schema_version": INGEST_SCHEMA_VERSION,
        "outcome": "accepted",
        "stored": {
            "revision_id": manifest.sha256,
            "byte_count": manifest.byte_count,
            "completeness": manifest.completeness.to_json()
        },
        "partition": partition
    })
}

/// Verified upload facts and the recovered partition view for the private ingest comparator.
#[doc(hidden)]
pub struct IngestObservation<'a> {
    pub surface: &'static str,
    pub manifest: &'a [u8],
    pub declared_artifact_sha256: Option<&'a str>,
    pub measured_artifact_sha256: Option<&'a str>,
    pub artifact_byte_count: Option<u64>,
    pub partition: Option<&'a Value>,
    pub receipt: &'a Value,
}

pub(super) type IngestObserver = dyn for<'a> Fn(IngestObservation<'a>) + Send + Sync;

/// Planner family selected from the validated ingest manifest.
#[doc(hidden)]
#[derive(Clone, Copy)]
pub enum IngestIndexFamily {
    Raw,
    Daily,
}

/// Optional private comparison of committed revision metadata.
#[doc(hidden)]
pub trait IngestPromotionObserver: Send + Sync {
    fn admits_manifest(&self, manifest: &[u8]) -> bool;
    fn committed(&self, manifest: &[u8], preimage: &Value, outcome: &Value);
    fn admits_index(
        &self,
        _family: IngestIndexFamily,
        _manifest: &[u8],
        _source_format: &str,
    ) -> bool {
        false
    }
    fn index_committed(
        &self,
        _family: IngestIndexFamily,
        _manifest: &[u8],
        _bytes: &[u8],
        _source_format: &str,
        _outcome: &Value,
    ) {
    }
}

struct PromotionWitness {
    preimage: Value,
    outcome: Value,
}

fn promote_verified_upload(
    connection: &mut Connection,
    manifest: &IngestManifest,
    manifest_bytes: &[u8],
    bytes: &[u8],
    artifact_format: Option<PhysicalFormat>,
    observer: Option<&dyn IngestPromotionObserver>,
) -> Result<(), DataStoreOpenError> {
    let family = if manifest.artifact_kind.requires_complete() {
        IngestIndexFamily::Raw
    } else {
        IngestIndexFamily::Daily
    };
    let source_format = match artifact_format {
        Some(PhysicalFormat::Json) => "json",
        Some(PhysicalFormat::Ndjson) => "ndjson",
        None => "unsupported",
    };
    let (revisions, capture_index) = observer.map_or((false, false), |observer| {
        (
            observer.admits_manifest(manifest_bytes),
            bytes.len() <= 4 * 1_048_576
                && observer.admits_index(family, manifest_bytes, source_format),
        )
    });
    let (revision, index) = promote(
        connection,
        manifest,
        bytes,
        artifact_format,
        revisions,
        capture_index,
    )?;
    if let Some(observer) = observer {
        if let Some(witness) = revision {
            observer.committed(manifest_bytes, &witness.preimage, &witness.outcome);
        }
        if let Some(witness) = index {
            observer.index_committed(family, manifest_bytes, bytes, source_format, &witness);
        }
    }
    Ok(())
}

/// Dispatch one framed gateway upload against the same `SQLite` store.
///
/// The gateway fronts the store `healthmd data ingest` uses: per request it
/// re-opens and re-migrates the database, classifies the manifest under the
/// gateway surface policy, verifies the artifact bytes, and promotes accepted
/// bytes through the identical atomic path. The function is infallible at the
/// protocol level: every failure mode maps to one health-free receipt, with
/// any server-side read/dispatch failure classified as the retryable
/// `transient` (case 6 of the frozen gateway transport mapping).
pub(super) fn ingest_gateway_upload(
    database: &Path,
    manifest_line: &[u8],
    artifact_bytes: &[u8],
    observe: Option<&IngestObserver>,
    promotion: Option<&dyn IngestPromotionObserver>,
) -> Value {
    let Ok(manifest_value) = serde_json::from_slice::<Value>(manifest_line) else {
        // An unparseable manifest line is unidentifiable (case 4).
        return manifest_refusal(
            manifest_line,
            IngestSurface::Gateway,
            Rejection::ManifestIncomplete,
            observe,
        );
    };
    let manifest = match validated_manifest(manifest_value, IngestSurface::Gateway) {
        Ok(manifest) => manifest,
        // Case 5 (unfinalized partial) classifies as `transient` before the
        // strict grammar runs; every other rejected shape (case 4) carries no
        // partition view because the manifest never validated.
        Err(rejection) => {
            return manifest_refusal(manifest_line, IngestSurface::Gateway, rejection, observe);
        }
    };
    let Some(mut connection) = open_gateway_connection(database) else {
        return rejected_receipt(Rejection::Transient, None);
    };
    let actual_count = artifact_bytes.len() as u64;
    let measured_digest = (actual_count == manifest.byte_count).then(|| sha256_hex(artifact_bytes));
    let rejection = match measured_digest.as_deref() {
        None => Some(Rejection::Truncated),
        Some(digest) if digest != manifest.sha256 => Some(Rejection::ChecksumInvalid),
        Some(_) => None,
    };
    if let Some(rejection) = rejection {
        let receipt =
            receipt_or_transient(rejection, partition_view(&connection, &manifest.owner_date));
        if let Some(observe) = observe
            && receipt.pointer("/rejection/code").and_then(Value::as_str) == Some(rejection.code())
        {
            observe(IngestObservation {
                surface: "gateway",
                manifest: manifest_line,
                declared_artifact_sha256: Some(&manifest.sha256),
                measured_artifact_sha256: measured_digest.as_deref(),
                artifact_byte_count: Some(actual_count),
                partition: receipt.get("partition"),
                receipt: &receipt,
            });
        }
        return receipt;
    }
    let promoted = promote_verified_upload(
        &mut connection,
        &manifest,
        manifest_line,
        artifact_bytes,
        Some(manifest.physical_format),
        promotion,
    )
    .and_then(|()| partition_view_of_revision(&connection, &manifest));
    match promoted {
        Ok(Some(partition)) => {
            let receipt = accepted_receipt(&manifest, partition);
            if let Some(observe) = observe {
                observe(IngestObservation {
                    surface: "gateway",
                    manifest: manifest_line,
                    declared_artifact_sha256: Some(&manifest.sha256),
                    measured_artifact_sha256: measured_digest.as_deref(),
                    artifact_byte_count: Some(actual_count),
                    partition: receipt.get("partition"),
                    receipt: &receipt,
                });
            }
            receipt
        }
        // A missing view after a committed promotion, or any read/dispatch
        // failure, is the retryable server-side class (case 6).
        Ok(None) | Err(_) => rejected_receipt(Rejection::Transient, None),
    }
}

fn manifest_refusal(
    manifest: &[u8],
    surface: IngestSurface,
    rejection: Rejection,
    observe: Option<&IngestObserver>,
) -> Value {
    let receipt = rejected_receipt(rejection, None);
    if let Some(observe) = observe {
        observe(IngestObservation {
            surface: match surface {
                IngestSurface::LocalCli => "local",
                IngestSurface::Gateway => "gateway",
            },
            manifest,
            declared_artifact_sha256: None,
            measured_artifact_sha256: None,
            artifact_byte_count: None,
            partition: None,
            receipt: &receipt,
        });
    }
    receipt
}

/// Open (or create) and migrate the store for one gateway request, mirroring
/// the per-invocation open the local `data ingest` command performs.
fn open_gateway_connection(database: &Path) -> Option<Connection> {
    let mut connection = data_sqlite::open_read_write(database).ok()?;
    data_sqlite::migrate(&mut connection).ok()?;
    Some(connection)
}

/// Map an optional partition view to a rejection receipt, treating a view
/// read failure as the retryable server-side class.
fn receipt_or_transient(
    rejection: Rejection,
    partition: Result<Option<Value>, DataStoreOpenError>,
) -> Value {
    match partition {
        Ok(partition) => rejected_receipt(rejection, partition),
        Err(_) => rejected_receipt(Rejection::Transient, None),
    }
}

enum ArtifactRead {
    Bytes(Vec<u8>),
    Truncated(u64),
    Transient,
}

/// Read the manifest document, treating every unreadable or invalid form as an
/// unidentifiable (structurally incomplete) manifest.
fn read_manifest_bytes(path: &Path) -> Option<Vec<u8>> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAXIMUM_MANIFEST_BYTES {
        return None;
    }
    std::fs::read(path).ok()
}

/// Read the exact artifact bytes, mapping genuine local I/O failures to
/// `transient` and any declared-length mismatch to `truncated`.
fn read_artifact_bytes(path: &Path, declared_byte_count: u64) -> ArtifactRead {
    let Ok(metadata) = std::fs::metadata(path) else {
        return ArtifactRead::Transient;
    };
    if !metadata.is_file() {
        // A directory or special file at dispatch time is not readable bytes.
        return ArtifactRead::Transient;
    }
    if metadata.len() != declared_byte_count {
        return ArtifactRead::Truncated(metadata.len());
    }
    match std::fs::read(path) {
        Ok(bytes) if bytes.len() as u64 == declared_byte_count => ArtifactRead::Bytes(bytes),
        Ok(bytes) => ArtifactRead::Truncated(bytes.len() as u64),
        Err(_) => ArtifactRead::Transient,
    }
}

/// Validate the database path first (mirroring `data import`), then the upload
/// paths: absolute, creatable parent, non-symlink file, and stored apart from
/// the upload files themselves.
fn validated_ingest_database_path(
    database: &Path,
    manifest: &Path,
    artifact: &Path,
) -> Result<PathBuf, DataStoreOpenError> {
    if !database.is_absolute() {
        return Err(DataStoreOpenError::new(
            "the Agent Data database path must be absolute",
        ));
    }
    let parent = database.parent().ok_or_else(|| {
        DataStoreOpenError::new("the Agent Data database path has no parent directory")
    })?;
    let parent = parent
        .canonicalize()
        .map_err(|_| DataStoreOpenError::new("the Agent Data database directory does not exist"))?;
    let file_name = database
        .file_name()
        .ok_or_else(|| DataStoreOpenError::new("the Agent Data database path has no file name"))?;
    let resolved = parent.join(file_name);
    if let Ok(metadata) = std::fs::symlink_metadata(&resolved) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(DataStoreOpenError::new(
                "the Agent Data database must be a non-symlink file",
            ));
        }
    }
    for upload in [manifest, artifact] {
        if let Ok(target) = upload.canonicalize() {
            if target == resolved {
                return Err(DataStoreOpenError::new(
                    "the Agent Data database must be stored outside the upload files",
                ));
            }
        }
    }
    Ok(resolved)
}

/// Promote one verified upload into the store inside a single transaction.
///
/// Idempotent by SHA-256 identity: identical bytes never duplicate rows and
/// never advance the store content revision. Partition bookkeeping records
/// every accepted revision; a re-statement of identical bytes may only upgrade
/// its recorded completeness from partial to complete (never the reverse), and
/// any change of a partition's authoritative revision is recorded as
/// supersession bookkeeping. Nothing is ever deleted.
fn promote(
    connection: &mut Connection,
    manifest: &IngestManifest,
    bytes: &[u8],
    artifact_format: Option<PhysicalFormat>,
    capture: bool,
    capture_index: bool,
) -> Result<(Option<PromotionWitness>, Option<Value>), DataStoreOpenError> {
    let transaction = connection
        .transaction()
        .map_err(|_| DataStoreOpenError::new("the Agent Data ingest could not be completed"))?;
    let failure = || DataStoreOpenError::new("the Agent Data ingest could not be completed");
    let preimage = capture
        .then(|| promotion_preimage(&transaction, manifest))
        .flatten();
    let existed: i64 = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM artifacts WHERE artifact_id = ?1)",
            params![manifest.sha256],
            |row| row.get(0),
        )
        .map_err(|_| failure())?;
    if existed == 0 {
        let (entry, records) = indexed_entry(manifest, bytes, artifact_format);
        data_sqlite::insert_parsed_artifact(&transaction, bytes, &entry, &records)?;
    }
    let previous_authoritative = authoritative_revision(&transaction, &manifest.owner_date)?;
    let covered = match &manifest.completeness {
        Completeness::Complete => None,
        Completeness::Partial {
            covered_owner_dates,
        } => Some(serde_json::to_string(covered_owner_dates).map_err(|_| failure())?),
    };
    transaction
        .execute(
            "INSERT INTO ingested_partitions \
             (revision_id, owner_date, completeness, covered_owner_dates, byte_count, accepted_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
             ON CONFLICT(revision_id) DO UPDATE SET \
             completeness = CASE WHEN excluded.completeness = 'complete' \
                 THEN 'complete' ELSE ingested_partitions.completeness END, \
             covered_owner_dates = CASE WHEN excluded.completeness = 'partial' \
                 AND ingested_partitions.completeness = 'partial' \
                 THEN excluded.covered_owner_dates \
                 ELSE ingested_partitions.covered_owner_dates END",
            params![
                manifest.sha256,
                manifest.owner_date,
                manifest.completeness.type_text(),
                covered,
                i64::try_from(manifest.byte_count).unwrap_or(i64::MAX),
                Utc::now().to_rfc3339()
            ],
        )
        .map_err(|_| failure())?;
    let mut supersession = None;
    if let (Some((previous_id, _)), Some((current_id, _))) = (
        previous_authoritative,
        authoritative_revision(&transaction, &manifest.owner_date)?,
    ) {
        if previous_id != current_id {
            let path = format!("ingest-partition:{}", manifest.owner_date);
            let written = transaction
                .execute(
                    "INSERT OR IGNORE INTO supersessions \
                     (relative_path, superseded_artifact_id, superseding_artifact_id, observed_at) \
                     VALUES (?1, ?2, ?3, ?4)",
                    params![path, previous_id, current_id, Utc::now().to_rfc3339()],
                )
                .map_err(|_| failure())?;
            if preimage.is_some() && written == 1 {
                supersession = Some(
                    json!({"relativePath":path,"supersededRevisionId":previous_id,
                    "supersedingRevisionId":current_id}),
                );
            }
        }
    }
    let witness =
        preimage.and_then(|rows| promotion_witness(&transaction, manifest, rows, supersession));
    let index = (capture_index && existed == 0)
        .then(|| {
            data_sqlite::committed_index_view(
                &transaction,
                &manifest.sha256,
                &format!("ingest/{}", manifest.sha256),
            )
        })
        .flatten();
    transaction.commit().map_err(|_| failure())?;
    Ok((witness, index))
}

fn promotion_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let coverage = row.get_ref(3)?.as_str_or_null().map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, Box::new(error))
    })?;
    if coverage.is_some_and(|text| text.len() > 6_400) {
        return Err(rusqlite::Error::InvalidQuery);
    }
    let coverage = coverage
        .map(serde_json::from_str::<Value>)
        .transpose()
        .map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                3,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?;
    Ok(json!({
        "revisionId":row.get::<_, String>(0)?,"ownerDate":row.get::<_, String>(1)?,
        "completeness":row.get::<_, String>(2)?,"coveredOwnerDates":coverage,
        "byteCount":row.get::<_, i64>(4)?,"ingestSequence":row.get::<_, i64>(5)?.to_string(),
    }))
}

fn promotion_preimage(connection: &Connection, manifest: &IngestManifest) -> Option<Vec<Value>> {
    let mut query = connection.prepare(
        "SELECT revision_id, owner_date, completeness, covered_owner_dates, byte_count, ingest_sequence \
         FROM ingested_partitions WHERE owner_date = ?1 OR owner_date = \
         (SELECT owner_date FROM ingested_partitions WHERE revision_id = ?2) \
         ORDER BY ingest_sequence LIMIT 1025",
    ).ok()?;
    let rows: Vec<_> = query
        .query_map(params![manifest.owner_date, manifest.sha256], promotion_row)
        .ok()?
        .collect::<Result<_, _>>()
        .ok()?;
    (rows.len() <= 1024).then_some(rows)
}

fn promotion_witness(
    connection: &Connection,
    manifest: &IngestManifest,
    rows: Vec<Value>,
    supersession: Option<Value>,
) -> Option<PromotionWitness> {
    let mut revision = connection.query_row(
        "SELECT revision_id, owner_date, completeness, covered_owner_dates, byte_count, ingest_sequence \
         FROM ingested_partitions WHERE revision_id = ?1",
        params![manifest.sha256], promotion_row,
    ).ok()?;
    if !rows
        .iter()
        .any(|row| row.get("revisionId").and_then(Value::as_str) == Some(&manifest.sha256))
    {
        revision
            .as_object_mut()?
            .insert("ingestSequence".into(), Value::Null);
    }
    let partition = partition_view_of_revision(connection, manifest).ok()??;
    Some(PromotionWitness {
        preimage: Value::Array(rows),
        outcome: json!({
            "revision":revision,"supersession":supersession,"receipt":accepted_receipt(manifest, partition)
        }),
    })
}

/// Build the store entry for one upload.
///
/// The read model parses the exact bytes that will be stored. Format still
/// comes from the local extension or the gateway's verified declaration.
/// Otherwise the row carries the manifest-declared identity with zero record
/// rows — never a fabricated index.
fn indexed_entry(
    manifest: &IngestManifest,
    bytes: &[u8],
    artifact_format: Option<PhysicalFormat>,
) -> (ArtifactEntry, Vec<RecordEntry>) {
    let relative_path = format!("ingest/{}", manifest.sha256);
    if let Some(format) = artifact_format.filter(|format| *format == manifest.physical_format)
        && let Ok(Some(index)) = data_backend::parse_verified_artifact_bytes(
            &relative_path,
            manifest.byte_count,
            format,
            manifest.sha256.clone(),
            bytes,
        )
    {
        return index;
    }

    let entry = ArtifactEntry {
        artifact_id: manifest.sha256.clone(),
        relative_path,
        byte_count: manifest.byte_count,
        media_type: manifest.media_type.clone(),
        physical_format: manifest.physical_format,
        schemas: vec![ArtifactSchema {
            schema: manifest.artifact_schema.clone(),
            schema_version: Some(manifest.artifact_schema_version),
        }],
        capture_status: manifest.completeness.type_text().to_owned(),
        detail_levels: Vec::new(),
        record_count: 0,
    };
    (entry, Vec::new())
}

/// The authoritative revision of one owner-date partition: the newest complete
/// accepted revision, or — while no complete revision exists — the newest
/// accepted partial. A partial never displaces a complete revision.
fn authoritative_revision(
    connection: &Connection,
    owner_date: &str,
) -> Result<Option<(String, Value)>, DataStoreOpenError> {
    let failure = || DataStoreOpenError::new("the Agent Data ingest could not be completed");
    let row = connection
        .query_row(
            "SELECT revision_id, completeness, covered_owner_dates FROM ingested_partitions \
             WHERE owner_date = ?1 \
             ORDER BY CASE completeness WHEN 'complete' THEN 0 ELSE 1 END, ingest_sequence DESC \
             LIMIT 1",
            params![owner_date],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|_| failure())?;
    let Some((revision_id, completeness_text, covered_text)) = row else {
        return Ok(None);
    };
    let completeness = if completeness_text == "complete" {
        json!({"type": "complete"})
    } else {
        let covered: Value = covered_text
            .as_deref()
            .and_then(|text| serde_json::from_str(text).ok())
            .unwrap_or_else(|| json!([]));
        json!({"type": "partial", "finalized": true, "covered_owner_dates": covered})
    };
    Ok(Some((revision_id, completeness)))
}

/// Build the partition view for a receipt, or `None` when the partition holds
/// no accepted revision yet (the response schema's `authoritative` member is
/// required whenever the view is present).
fn partition_view(
    connection: &Connection,
    owner_date: &str,
) -> Result<Option<Value>, DataStoreOpenError> {
    let failure = || DataStoreOpenError::new("the Agent Data ingest could not be completed");
    let (complete_present, partial_present): (i64, i64) = connection
        .query_row(
            "SELECT \
             EXISTS(SELECT 1 FROM ingested_partitions WHERE owner_date = ?1 \
                 AND completeness = 'complete'), \
             EXISTS(SELECT 1 FROM ingested_partitions WHERE owner_date = ?1 \
                 AND completeness = 'partial')",
            params![owner_date],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| failure())?;
    if complete_present == 0 && partial_present == 0 {
        return Ok(None);
    }
    let Some((revision_id, completeness)) = authoritative_revision(connection, owner_date)? else {
        return Ok(None);
    };
    Ok(Some(json!({
        "owner_date": owner_date,
        "authoritative": {
            "revision_id": revision_id,
            "completeness": completeness
        },
        "complete_revision_present": complete_present == 1,
        "partial_revision_present": partial_present == 1
    })))
}

/// Partition view for an accepted upload: normally the manifest's own
/// partition. Identical bytes already stored under a different manifest
/// owner-date fall back to that stored partition instead of failing the
/// receipt.
fn partition_view_of_revision(
    connection: &Connection,
    manifest: &IngestManifest,
) -> Result<Option<Value>, DataStoreOpenError> {
    if let Some(view) = partition_view(connection, &manifest.owner_date)? {
        return Ok(Some(view));
    }
    let stored: Option<String> = connection
        .query_row(
            "SELECT owner_date FROM ingested_partitions WHERE revision_id = ?1",
            params![manifest.sha256],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| DataStoreOpenError::new("the Agent Data ingest could not be completed"))?;
    match stored {
        Some(owner_date) => partition_view(connection, &owner_date),
        None => Ok(None),
    }
}

pub(super) fn rejected_receipt(rejection: Rejection, partition: Option<Value>) -> Value {
    let mut receipt = json!({
        "schema": INGEST_RESPONSE_SCHEMA,
        "schema_version": INGEST_SCHEMA_VERSION,
        "outcome": "rejected",
        "rejection": {"code": rejection.code()}
    });
    if let (Some(object), Some(partition)) = (receipt.as_object_mut(), partition) {
        object.insert("partition".into(), partition);
    }
    receipt
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;
    use tempfile::TempDir;

    use super::*;

    const DAY_BYTES: &str = "{\"schema\":\"healthmd.health_data\",\"schema_version\":8,\
\"date\":\"2026-03-15\",\"type\":\"health-data\",\"raw_capture_status\":\"complete\",\
\"unit_system\":\"metric\",\"units\":{},\"activity\":{\"steps\":12345}}";

    fn temporary() -> TempDir {
        tempfile::tempdir().expect("temporary root")
    }

    fn write_file(path: &Path, contents: &str) {
        std::fs::write(path, contents).expect("file write");
    }

    fn manifest_with_overrides(completeness: &Value, overrides: &[(&str, Value)]) -> Value {
        let bytes = DAY_BYTES.as_bytes();
        let mut value = json!({
            "schema": "healthmd.agent_data_ingest",
            "schema_version": 1,
            "artifact_kind": "health_data_daily",
            "platform": "apple",
            "artifact_schema": "healthmd.health_data",
            "artifact_schema_version": 8,
            "owner_date": "2026-03-15",
            "physical_format": "json",
            "media_type": "application/json",
            "byte_count": bytes.len(),
            "sha256": sha256_hex(bytes),
            "completeness": completeness.clone()
        });
        for (key, replacement) in overrides {
            value
                .as_object_mut()
                .expect("manifest object")
                .insert((*key).to_owned(), replacement.clone());
        }
        value
    }

    fn manifest_for(contents: &str, completeness: &Value) -> Value {
        let mut value = manifest_with_overrides(completeness, &[]);
        let object = value.as_object_mut().expect("manifest object");
        object.insert("sha256".into(), json!(sha256_hex(contents.as_bytes())));
        object.insert("byte_count".into(), json!(contents.len()));
        value
    }

    fn complete() -> Value {
        json!({"type": "complete"})
    }

    fn partial() -> Value {
        json!({"type": "partial", "finalized": true, "covered_owner_dates": ["2026-03-15"]})
    }

    #[test]
    fn promotion_indexes_verified_bytes_after_local_source_is_replaced() {
        let root = temporary();
        let source = root.path().join("day.JSON");
        write_file(&source, DAY_BYTES);
        let manifest_value = manifest_for(DAY_BYTES, &complete());
        let manifest = validated_manifest(manifest_value.clone(), IngestSurface::LocalCli).unwrap();
        let ArtifactRead::Bytes(bytes) = read_artifact_bytes(&source, manifest.byte_count) else {
            panic!("synthetic upload must be readable");
        };
        assert_eq!(sha256_hex(&bytes), manifest.sha256);
        let source_format = data_backend::physical_format_from_extension(
            source.extension().and_then(|value| value.to_str()),
        );
        write_file(&source, &DAY_BYTES.replace("2026-03-15", "2026-03-16"));
        let mut connection = Connection::open_in_memory().unwrap();
        data_sqlite::migrate(&mut connection).unwrap();
        promote_verified_upload(
            &mut connection,
            &manifest,
            &serde_json::to_vec(&manifest_value).unwrap(),
            &bytes,
            source_format,
            None,
        )
        .unwrap();

        let payload: Vec<u8> = connection
            .query_row("SELECT payload FROM artifacts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(payload, DAY_BYTES.as_bytes());
        let view = data_sqlite::committed_index_view(
            &connection,
            &manifest.sha256,
            &format!("ingest/{}", manifest.sha256),
        )
        .unwrap();
        assert_eq!(view["artifact"]["record_count_decimal"], "1");
        assert_eq!(view["records"][0]["locator"]["pointer"], "/activity/steps");
        assert_eq!(view["records"][0]["owner_date"], "2026-03-15");
    }

    fn ingest_into(
        temporary: &TempDir,
        manifest: &Value,
        artifact_contents: &str,
    ) -> Result<Value, DataStoreOpenError> {
        let database = temporary.path().join("agent-data.sqlite");
        let manifest_path = temporary.path().join("manifest.json");
        let artifact_path = temporary.path().join("day.json");
        write_file(&manifest_path, &serde_json::to_string(&manifest).unwrap());
        write_file(&artifact_path, artifact_contents);
        ingest_upload(&database, &manifest_path, &artifact_path)
    }

    fn sorted_keys(value: &Value) -> Vec<String> {
        let mut keys: Vec<String> = value.as_object().expect("object").keys().cloned().collect();
        keys.sort();
        keys
    }

    fn ingest_upload(
        database: &Path,
        manifest: &Path,
        artifact: &Path,
    ) -> Result<Value, DataStoreOpenError> {
        ingest_upload_observed(database, manifest, artifact, None, None)
    }

    fn unobserved_gateway_upload(database: &Path, manifest: &[u8], artifact: &[u8]) -> Value {
        ingest_gateway_upload(database, manifest, artifact, None, None)
    }

    #[test]
    fn manifest_validation_accepts_every_documented_shape() {
        assert!(IngestManifest::from_value(manifest_for(DAY_BYTES, &complete())).is_ok());
        assert!(
            IngestManifest::from_value(manifest_for(
                DAY_BYTES,
                &json!({
                    "type": "partial", "finalized": true,
                    "covered_owner_dates": ["2026-03-15", "2026-03-16"]
                })
            ))
            .is_ok()
        );
        let raw = manifest_with_overrides(&complete(), &[("artifact_kind", json!("raw_snapshot"))]);
        assert!(IngestManifest::from_value(raw).is_ok());
        let android = manifest_with_overrides(
            &partial(),
            &[
                ("platform", json!("android")),
                ("physical_format", json!("ndjson")),
                ("media_type", json!("application/x-ndjson")),
            ],
        );
        assert!(IngestManifest::from_value(android).is_ok());
    }

    #[test]
    fn manifest_validation_rejects_every_undocumented_shape() {
        let rejections = [
            manifest_with_overrides(&complete(), &[("schema", json!("healthmd.other"))]),
            manifest_with_overrides(&complete(), &[("schema_version", json!(2))]),
            manifest_with_overrides(&complete(), &[("schema_version", json!("1"))]),
            manifest_with_overrides(&complete(), &[("extra", json!(null))]),
            manifest_with_overrides(&complete(), &[("artifact_kind", json!("embedded_records"))]),
            manifest_with_overrides(&complete(), &[("platform", json!("watchos"))]),
            manifest_with_overrides(&complete(), &[("physical_format", json!("xml"))]),
            manifest_with_overrides(&complete(), &[("artifact_schema", json!(""))]),
            manifest_with_overrides(&complete(), &[("artifact_schema", json!("x".repeat(129)))]),
            manifest_with_overrides(&complete(), &[("artifact_schema_version", json!(0))]),
            manifest_with_overrides(&complete(), &[("media_type", json!(""))]),
            manifest_with_overrides(&complete(), &[("media_type", json!("x".repeat(129)))]),
            manifest_with_overrides(&complete(), &[("owner_date", json!("2026-3-15"))]),
            manifest_with_overrides(&complete(), &[("owner_date", json!("2026-02-30"))]),
            manifest_with_overrides(&complete(), &[("owner_date", json!("not-a-date"))]),
            manifest_with_overrides(&complete(), &[("byte_count", json!(0))]),
            manifest_with_overrides(&complete(), &[("byte_count", json!(67_108_865))]),
            manifest_with_overrides(&complete(), &[("sha256", json!("A".repeat(64)))]),
            manifest_with_overrides(&complete(), &[("sha256", json!("abc"))]),
            manifest_with_overrides(&complete(), &[("sha256", json!("z".repeat(64)))]),
            manifest_with_overrides(
                &json!({"type": "partial", "finalized": false, "covered_owner_dates": ["2026-03-15"]}),
                &[],
            ),
            manifest_with_overrides(
                &json!({"type": "partial", "finalized": true, "covered_owner_dates": []}),
                &[],
            ),
            manifest_with_overrides(
                &json!({"type": "partial", "finalized": true,
                    "covered_owner_dates": ["2026-03-15", "2026-03-15"]}),
                &[],
            ),
            manifest_with_overrides(
                &json!({"type": "partial", "finalized": true, "covered_owner_dates": ["bad-date"]}),
                &[],
            ),
            manifest_with_overrides(
                &json!({"type": "partial", "finalized": true,
                    "covered_owner_dates": ["2026-03-15"], "extra": 1}),
                &[],
            ),
            manifest_with_overrides(&json!({"type": "complete", "covered_owner_dates": []}), &[]),
            json!({"type": "complete"}),
            manifest_with_overrides(&partial(), &[("artifact_kind", json!("raw_snapshot"))]),
            manifest_with_overrides(&partial(), &[("artifact_kind", json!("raw_changes"))]),
        ];
        for (index, rejected) in rejections.iter().enumerate() {
            assert!(
                IngestManifest::from_value(rejected.clone()).is_err(),
                "manifest case {index} should be rejected: {rejected}"
            );
        }
        let too_many_dates = manifest_with_overrides(
            &json!({
                "type": "partial",
                "finalized": true,
                "covered_owner_dates": (0..401)
                    .map(|day| format!("2025-{:02}-{:02}", (day / 28) % 12 + 1, day % 28 + 1))
                    .collect::<Vec<_>>()
            }),
            &[],
        );
        assert!(IngestManifest::from_value(too_many_dates).is_err());
    }

    #[test]
    fn accepted_receipt_matches_the_response_grammar_exactly() {
        let temporary = temporary();
        let receipt = ingest_into(&temporary, &manifest_for(DAY_BYTES, &complete()), DAY_BYTES)
            .expect("ingest should accept");
        assert_eq!(receipt["outcome"], "accepted");
        assert_eq!(
            sorted_keys(&receipt),
            ["outcome", "partition", "schema", "schema_version", "stored"]
        );
        let stored = &receipt["stored"];
        assert_eq!(
            sorted_keys(stored),
            ["byte_count", "completeness", "revision_id"]
        );
        assert_eq!(stored["revision_id"], sha256_hex(DAY_BYTES.as_bytes()));
        assert_eq!(stored["byte_count"], DAY_BYTES.len() as u64);
        assert_eq!(stored["completeness"], json!({"type": "complete"}));
        let partition = &receipt["partition"];
        assert_eq!(
            sorted_keys(partition),
            [
                "authoritative",
                "complete_revision_present",
                "owner_date",
                "partial_revision_present"
            ]
        );
        assert_eq!(
            sorted_keys(&partition["authoritative"]),
            ["completeness", "revision_id"]
        );
        assert_eq!(partition["owner_date"], "2026-03-15");
        assert_eq!(partition["complete_revision_present"], true);
        assert_eq!(partition["partial_revision_present"], false);
        assert_eq!(
            partition["authoritative"]["revision_id"],
            sha256_hex(DAY_BYTES.as_bytes())
        );
    }

    #[test]
    fn rejected_receipts_carry_only_the_documented_grammar() {
        let temporary = temporary();
        ingest_into(&temporary, &manifest_for(DAY_BYTES, &complete()), DAY_BYTES)
            .expect("first ingest accepts");
        let day_digest = sha256_hex(DAY_BYTES.as_bytes());

        // truncated: the declared byte count disagrees with the artifact file.
        let mut truncated = manifest_for(DAY_BYTES, &complete());
        truncated
            .as_object_mut()
            .unwrap()
            .insert("byte_count".into(), json!(DAY_BYTES.len() + 1));
        let receipt = ingest_into(&temporary, &truncated, DAY_BYTES).expect("receipt");
        assert_eq!(receipt["outcome"], "rejected");
        assert_eq!(receipt["rejection"], json!({"code": "truncated"}));
        assert_eq!(
            sorted_keys(&receipt),
            [
                "outcome",
                "partition",
                "rejection",
                "schema",
                "schema_version"
            ]
        );
        // The rejection carries the current partition view of the manifest's partition.
        assert_eq!(
            receipt["partition"]["authoritative"]["revision_id"],
            day_digest
        );

        // checksum_invalid: correct length, wrong digest.
        let wrong = format!(
            "{}{}",
            &day_digest[..63],
            if day_digest.ends_with('0') { '1' } else { '0' }
        );
        let mut checksum = manifest_for(DAY_BYTES, &complete());
        checksum
            .as_object_mut()
            .unwrap()
            .insert("sha256".into(), json!(wrong));
        let receipt = ingest_into(&temporary, &checksum, DAY_BYTES).expect("receipt");
        assert_eq!(receipt["outcome"], "rejected");
        assert_eq!(receipt["rejection"], json!({"code": "checksum_invalid"}));

        // manifest_incomplete: the manifest document is unidentifiable.
        let database = temporary.path().join("agent-data.sqlite");
        let manifest_path = temporary.path().join("missing.json");
        let artifact_path = temporary.path().join("day.json");
        write_file(&artifact_path, DAY_BYTES);
        let receipt = ingest_upload(&database, &manifest_path, &artifact_path).expect("receipt");
        assert_eq!(receipt["rejection"], json!({"code": "manifest_incomplete"}));
        assert_eq!(
            sorted_keys(&receipt),
            ["outcome", "rejection", "schema", "schema_version"]
        );

        // transient: the artifact path exists but is not readable bytes.
        let directory = temporary.path().join("artifact-directory");
        fs::create_dir(&directory).expect("directory");
        let manifest_path = temporary.path().join("manifest.json");
        write_file(
            &manifest_path,
            &serde_json::to_string(&manifest_for(DAY_BYTES, &complete())).unwrap(),
        );
        let receipt = ingest_upload(&database, &manifest_path, &directory).expect("receipt");
        assert_eq!(receipt["rejection"], json!({"code": "transient"}));
    }

    #[test]
    fn rejection_of_an_unknown_partition_omits_the_partition_view() {
        let temporary = temporary();
        let mut other_partition = manifest_for(DAY_BYTES, &complete());
        other_partition
            .as_object_mut()
            .unwrap()
            .insert("owner_date".into(), json!("2027-01-01"));
        // Keep the digest consistent so only the partition differs.
        let receipt = ingest_into(&temporary, &other_partition, DAY_BYTES).expect("accepts");
        assert_eq!(receipt["partition"]["owner_date"], "2027-01-01");

        let mut rejected_manifest = manifest_for(DAY_BYTES, &complete());
        rejected_manifest
            .as_object_mut()
            .unwrap()
            .insert("owner_date".into(), json!("2028-02-02"));
        rejected_manifest
            .as_object_mut()
            .unwrap()
            .insert("sha256".into(), json!(sha256_hex(b"mismatched")));
        let receipt = ingest_into(&temporary, &rejected_manifest, DAY_BYTES).expect("receipt");
        assert_eq!(receipt["rejection"], json!({"code": "checksum_invalid"}));
        assert!(
            receipt.get("partition").is_none(),
            "a partition with no accepted revision must omit the view"
        );
    }

    #[test]
    fn idempotent_reingest_returns_a_stable_receipt_without_duplicate_rows() {
        let temporary = temporary();
        let first = ingest_into(&temporary, &manifest_for(DAY_BYTES, &complete()), DAY_BYTES)
            .expect("first ingest accepts");
        let second = ingest_into(&temporary, &manifest_for(DAY_BYTES, &complete()), DAY_BYTES)
            .expect("reingest accepts");
        assert_eq!(
            serde_json::to_string(&first).unwrap(),
            serde_json::to_string(&second).unwrap(),
            "identical bytes must produce a stable receipt"
        );
        let connection = Connection::open(temporary.path().join("agent-data.sqlite")).unwrap();
        let (artifacts, partitions): (i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM artifacts), \
                 (SELECT COUNT(*) FROM ingested_partitions)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!((artifacts, partitions), (1, 1));
        let revision = data_sqlite::read_content_revision(&connection).unwrap();
        drop(connection);
        ingest_into(&temporary, &manifest_for(DAY_BYTES, &complete()), DAY_BYTES).unwrap();
        let connection = Connection::open(temporary.path().join("agent-data.sqlite")).unwrap();
        assert_eq!(
            data_sqlite::read_content_revision(&connection).unwrap(),
            revision,
            "identical bytes must not change the store revision"
        );
    }

    #[test]
    fn partial_is_authoritative_until_a_complete_revision_arrives() {
        let temporary = temporary();
        let receipt = ingest_into(&temporary, &manifest_for(DAY_BYTES, &partial()), DAY_BYTES)
            .expect("partial accepts");
        assert_eq!(receipt["outcome"], "accepted");
        assert_eq!(
            receipt["stored"]["completeness"],
            json!({"type": "partial", "finalized": true, "covered_owner_dates": ["2026-03-15"]})
        );
        assert_eq!(receipt["partition"]["complete_revision_present"], false);
        assert_eq!(receipt["partition"]["partial_revision_present"], true);
        assert_eq!(
            receipt["partition"]["authoritative"]["completeness"]["type"], "partial",
            "partial coverage is never concealed while it is authoritative"
        );

        // Identical bytes restated as complete upgrade the recorded revision.
        let complete_receipt =
            ingest_into(&temporary, &manifest_for(DAY_BYTES, &complete()), DAY_BYTES)
                .expect("complete accepts");
        assert_eq!(
            complete_receipt["partition"]["complete_revision_present"],
            true
        );
        assert_eq!(
            complete_receipt["partition"]["partial_revision_present"],
            false
        );
        assert_eq!(
            complete_receipt["partition"]["authoritative"]["completeness"],
            json!({"type": "complete"}),
            "a complete restatement must displace the partial"
        );
        let connection = Connection::open(temporary.path().join("agent-data.sqlite")).unwrap();
        let (artifacts, partitions, supersessions): (i64, i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM artifacts), \
                 (SELECT COUNT(*) FROM ingested_partitions), \
                 (SELECT COUNT(*) FROM supersessions)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!((artifacts, partitions), (1, 1), "same bytes, one revision");
        assert_eq!(
            supersessions, 0,
            "a same-revision upgrade is not a supersession"
        );

        // A later partial for the same partition must not shadow a complete revision.
        let other_day = DAY_BYTES.replacen("12345", "54321", 1);
        let later = ingest_into(
            &temporary,
            &manifest_for(&other_day, &partial()),
            &other_day,
        )
        .expect("later partial accepts");
        assert_eq!(
            later["partition"]["authoritative"]["completeness"],
            json!({"type": "complete"}),
            "a partial never displaces a complete revision"
        );
        assert_eq!(later["stored"]["completeness"]["type"], "partial");
        assert_eq!(later["partition"]["partial_revision_present"], true);
        let connection = Connection::open(temporary.path().join("agent-data.sqlite")).unwrap();
        let (artifacts, partitions): (i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM artifacts), \
                 (SELECT COUNT(*) FROM ingested_partitions WHERE owner_date = '2026-03-15')",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            (artifacts, partitions),
            (2, 2),
            "nothing was deleted; both revisions stay stored"
        );
    }

    #[test]
    fn supersession_bookkeeping_records_authoritative_flips_without_deletion() {
        let temporary = temporary();
        ingest_into(&temporary, &manifest_for(DAY_BYTES, &partial()), DAY_BYTES)
            .expect("partial accepts");
        let complete_day = DAY_BYTES.replacen("12345", "54321", 1);
        let receipt = ingest_into(
            &temporary,
            &manifest_for(&complete_day, &complete()),
            &complete_day,
        )
        .expect("complete accepts");
        assert_eq!(receipt["outcome"], "accepted");
        assert_eq!(
            receipt["partition"]["authoritative"]["completeness"],
            json!({"type": "complete"})
        );
        let connection = Connection::open(temporary.path().join("agent-data.sqlite")).unwrap();
        let (supersessions, artifacts, partitions, payloads): (i64, i64, i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM supersessions), \
                 (SELECT COUNT(*) FROM artifacts), \
                 (SELECT COUNT(*) FROM ingested_partitions), \
                 (SELECT COUNT(*) FROM artifacts WHERE payload IS NOT NULL)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(supersessions, 1, "the partial-to-complete flip is recorded");
        assert_eq!(
            (artifacts, partitions, payloads),
            (2, 2, 2),
            "non-destructive: both revisions and payloads stay stored"
        );
    }

    #[test]
    fn import_then_ingest_of_identical_bytes_adds_only_partition_bookkeeping() {
        let temporary = temporary();
        let exports = temporary.path().join("exports");
        fs::create_dir(&exports).expect("exports");
        write_file(&exports.join("day.json"), DAY_BYTES);
        let database = temporary.path().join("store.sqlite");
        data_sqlite::import_data(&database, &exports).expect("import");
        let revision_after_import =
            data_sqlite::read_content_revision(&Connection::open(&database).unwrap()).unwrap();

        let manifest_path = temporary.path().join("manifest.json");
        let artifact_path = temporary.path().join("upload.json");
        write_file(
            &manifest_path,
            &serde_json::to_string(&manifest_for(DAY_BYTES, &complete())).unwrap(),
        );
        write_file(&artifact_path, DAY_BYTES);
        let receipt = ingest_upload(&database, &manifest_path, &artifact_path).expect("accepts");
        assert_eq!(receipt["outcome"], "accepted");
        assert_eq!(
            receipt["partition"]["authoritative"]["revision_id"],
            sha256_hex(DAY_BYTES.as_bytes())
        );
        let connection = Connection::open(&database).unwrap();
        let (artifacts, partitions): (i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM artifacts), \
                 (SELECT COUNT(*) FROM ingested_partitions)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!((artifacts, partitions), (1, 1));
        assert_eq!(
            data_sqlite::read_content_revision(&connection).unwrap(),
            revision_after_import,
            "partition-only bookkeeping must not invalidate cursors"
        );
    }

    #[test]
    fn unrecognized_content_is_stored_with_manifest_metadata_and_no_fabricated_records() {
        let temporary = temporary();
        let opaque = "not-a-recognized-healthmd-artifact-but-exact-bytes";
        let receipt = ingest_into(&temporary, &manifest_for(opaque, &complete()), opaque)
            .expect("integrity-verified upload accepts");
        assert_eq!(receipt["outcome"], "accepted");
        let connection = Connection::open(temporary.path().join("agent-data.sqlite")).unwrap();
        let (records, schemas, detail_levels): (i64, i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM records), \
                 (SELECT COUNT(*) FROM artifact_schemas WHERE schema = 'healthmd.health_data'), \
                 (SELECT COUNT(*) FROM artifact_detail_levels)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(records, 0, "no fabricated record index");
        assert_eq!(
            schemas, 1,
            "the manifest-declared schema identity is stored"
        );
        assert_eq!(detail_levels, 0, "no fabricated detail levels");
        let payload: String = connection
            .query_row(
                "SELECT CAST(payload AS TEXT) FROM artifacts WHERE artifact_id = ?1",
                params![sha256_hex(opaque.as_bytes())],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(payload, opaque, "the exact bytes are stored unchanged");
    }

    #[test]
    fn argument_paths_are_validated_with_health_free_errors() {
        let temporary = temporary();
        let relative = std::path::Path::new("manifest.json");
        let absolute = temporary.path().join("manifest.json");
        let database = temporary.path().join("agent-data.sqlite");
        let error = ingest_upload(&database, relative, &absolute).unwrap_err();
        assert_eq!(
            error.to_string(),
            "the Agent Data manifest path must be absolute"
        );
        let error = ingest_upload(&database, &absolute, relative).unwrap_err();
        assert_eq!(
            error.to_string(),
            "the Agent Data artifact path must be absolute"
        );
        let error =
            ingest_upload(std::path::Path::new("store.sqlite"), &absolute, &absolute).unwrap_err();
        assert_eq!(
            error.to_string(),
            "the Agent Data database path must be absolute"
        );

        // The database may not be one of the upload files.
        write_file(&absolute, "{}");
        write_file(&temporary.path().join("artifact.json"), DAY_BYTES);
        let artifact = temporary.path().join("artifact.json");
        let same = temporary.path().join("manifest.json");
        let error = ingest_upload(&same, &same, &artifact).unwrap_err();
        assert_eq!(
            error.to_string(),
            "the Agent Data database must be stored outside the upload files"
        );
    }

    #[test]
    fn a_version_one_database_is_upgraded_in_place_and_stays_readable() {
        let temporary = temporary();
        let database = temporary.path().join("agent-data.sqlite");
        ingest_into(&temporary, &manifest_for(DAY_BYTES, &complete()), DAY_BYTES).expect("accepts");
        {
            let connection = Connection::open(&database).unwrap();
            connection.execute("PRAGMA user_version = 1", []).unwrap();
        }
        let receipt = ingest_into(&temporary, &manifest_for(DAY_BYTES, &complete()), DAY_BYTES)
            .expect("upgrade-and-reingest accepts");
        assert_eq!(receipt["outcome"], "accepted");
        let connection = Connection::open(&database).unwrap();
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, i64::from(data_sqlite::DATABASE_SCHEMA_VERSION));
        let partitions: i64 = connection
            .query_row("SELECT COUNT(*) FROM ingested_partitions", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(partitions, 1, "rows survive the version round-trip");
    }

    #[test]
    fn digest_and_date_helpers_enforce_the_contract_formats() {
        assert!(is_lowercase_sha256(&"0".repeat(64)));
        assert!(!is_lowercase_sha256(&"0".repeat(63)));
        assert!(!is_lowercase_sha256(
            "0123456789abcdef0123456789ABCDEF0123456789abcdef0123456789abcdef"
        ));
        assert!(is_strict_date("2026-02-28"));
        assert!(!is_strict_date("2026-2-28"));
        assert!(!is_strict_date("2026-00-01"));
        assert!(!is_strict_date("2026-01-32"));
        assert!(!is_strict_date("20260101"));
    }

    fn classification(value: &Value, surface: IngestSurface) -> Result<(), Rejection> {
        validated_manifest(value.clone(), surface).map(|_| ())
    }

    #[test]
    fn surface_policy_diverges_only_on_the_unfinalized_partial_shape() {
        let unfinalized = json!({
            "type": "partial", "finalized": false,
            "covered_owner_dates": ["2026-03-15"]
        });
        let manifest = manifest_with_overrides(&unfinalized, &[]);
        // The local classification is byte-identical to cycle 2: the strict
        // grammar rejects the unfinalized partial as manifest_incomplete.
        assert_eq!(
            classification(&manifest, IngestSurface::LocalCli),
            Err(Rejection::ManifestIncomplete)
        );
        // The gateway reading classifies the identical shape as retryable.
        assert_eq!(
            classification(&manifest, IngestSurface::Gateway),
            Err(Rejection::Transient)
        );
        // The pre-strict detection wins even when the rest of the manifest is
        // also invalid (case 5 fires before strict schema/grammar validation).
        let mut also_broken = manifest.clone();
        also_broken
            .as_object_mut()
            .unwrap()
            .insert("extra".into(), json!(null));
        assert_eq!(
            classification(&also_broken, IngestSurface::Gateway),
            Err(Rejection::Transient)
        );
        // A missing or non-boolean finalized is a grammar violation, not the
        // unfinalized-partial shape, on every surface.
        for completeness in [
            json!({"type": "partial", "covered_owner_dates": ["2026-03-15"]}),
            json!({"type": "partial", "finalized": "no", "covered_owner_dates": ["2026-03-15"]}),
        ] {
            let manifest = manifest_with_overrides(&completeness, &[]);
            assert_eq!(
                classification(&manifest, IngestSurface::LocalCli),
                Err(Rejection::ManifestIncomplete)
            );
            assert_eq!(
                classification(&manifest, IngestSurface::Gateway),
                Err(Rejection::ManifestIncomplete)
            );
        }
        // Every accepted and every other rejected shape classifies
        // identically across both surfaces.
        let shapes = [
            manifest_for(DAY_BYTES, &complete()),
            manifest_for(DAY_BYTES, &partial()),
            manifest_with_overrides(&complete(), &[("schema", json!("healthmd.other"))]),
            manifest_with_overrides(&complete(), &[("extra", json!(null))]),
            manifest_with_overrides(&complete(), &[("byte_count", json!(0))]),
            manifest_with_overrides(&complete(), &[("sha256", json!("1".repeat(64)))]),
            manifest_with_overrides(&partial(), &[("artifact_kind", json!("raw_snapshot"))]),
        ];
        for shape in &shapes {
            assert_eq!(
                classification(shape, IngestSurface::LocalCli),
                classification(shape, IngestSurface::Gateway),
                "surfaces must agree on {shape}"
            );
        }
    }

    #[test]
    fn record_count_is_informational_and_schema_bounded() {
        let mut declared = manifest_for(DAY_BYTES, &complete());
        declared
            .as_object_mut()
            .unwrap()
            .insert("record_count".into(), json!(512));
        assert!(IngestManifest::from_value(declared).is_ok());
        let mut zero = manifest_for(DAY_BYTES, &complete());
        zero.as_object_mut()
            .unwrap()
            .insert("record_count".into(), json!(0));
        assert!(IngestManifest::from_value(zero).is_err());
    }

    #[test]
    fn gateway_upload_maps_the_frozen_transport_outcomes() {
        let temporary = temporary();
        let database = temporary.path().join("agent-data.sqlite");
        let manifest_line = serde_json::to_vec(&manifest_for(DAY_BYTES, &complete())).unwrap();

        // Accepted: a declared record count that disagrees with the bytes is
        // still accepted (strictly informational).
        let mut counted = manifest_for(DAY_BYTES, &complete());
        counted
            .as_object_mut()
            .unwrap()
            .insert("record_count".into(), json!(999));
        let receipt = unobserved_gateway_upload(
            &database,
            &serde_json::to_vec(&counted).unwrap(),
            DAY_BYTES.as_bytes(),
        );
        assert_eq!(receipt["outcome"], "accepted");
        assert_eq!(
            receipt["stored"]["revision_id"],
            sha256_hex(DAY_BYTES.as_bytes())
        );

        // Idempotent: identical manifest+bytes re-upload is byte-identical.
        let again = unobserved_gateway_upload(&database, &manifest_line, DAY_BYTES.as_bytes());
        assert_eq!(
            serde_json::to_string(&receipt).unwrap(),
            serde_json::to_string(&again).unwrap()
        );

        // truncated: artifact bytes shorter than the declared byte_count.
        let receipt = unobserved_gateway_upload(
            &database,
            &manifest_line,
            &DAY_BYTES.as_bytes()[..DAY_BYTES.len() - 1],
        );
        assert_eq!(receipt["rejection"], json!({"code": "truncated"}));
        assert_eq!(
            receipt["partition"]["authoritative"]["revision_id"],
            sha256_hex(DAY_BYTES.as_bytes())
        );

        // checksum_invalid: correct length, wrong digest.
        let mut wrong = manifest_for(DAY_BYTES, &complete());
        wrong
            .as_object_mut()
            .unwrap()
            .insert("sha256".into(), json!("1".repeat(64)));
        let receipt = unobserved_gateway_upload(
            &database,
            &serde_json::to_vec(&wrong).unwrap(),
            DAY_BYTES.as_bytes(),
        );
        assert_eq!(receipt["rejection"], json!({"code": "checksum_invalid"}));

        // transient (case 5): unfinalized partial, detected pre-strict.
        let unfinalized = manifest_with_overrides(
            &json!({
                "type": "partial", "finalized": false,
                "covered_owner_dates": ["2026-03-15"]
            }),
            &[],
        );
        let receipt = unobserved_gateway_upload(
            &database,
            &serde_json::to_vec(&unfinalized).unwrap(),
            DAY_BYTES.as_bytes(),
        );
        assert_eq!(receipt["rejection"], json!({"code": "transient"}));
        assert!(receipt.get("partition").is_none());

        // manifest_incomplete (case 4): malformed JSON manifest line.
        let receipt = unobserved_gateway_upload(&database, b"{not json", DAY_BYTES.as_bytes());
        assert_eq!(receipt["rejection"], json!({"code": "manifest_incomplete"}));

        // manifest_incomplete (case 4): unknown field.
        let mut unknown = manifest_for(DAY_BYTES, &complete());
        unknown
            .as_object_mut()
            .unwrap()
            .insert("extra".into(), json!(null));
        let receipt = unobserved_gateway_upload(
            &database,
            &serde_json::to_vec(&unknown).unwrap(),
            DAY_BYTES.as_bytes(),
        );
        assert_eq!(receipt["rejection"], json!({"code": "manifest_incomplete"}));

        // transient (case 6): a server-side failure to open the store maps to
        // the retryable class, never to a health-bearing error.
        let receipt = unobserved_gateway_upload(
            &temporary
                .path()
                .join("missing-directory")
                .join("store.sqlite"),
            &manifest_line,
            DAY_BYTES.as_bytes(),
        );
        assert_eq!(receipt["rejection"], json!({"code": "transient"}));
    }
}
