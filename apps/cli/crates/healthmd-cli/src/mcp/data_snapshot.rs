//! Private projection of one configured native read-only Agent Data index.

use std::{collections::HashSet, sync::Arc};

use healthmd_operations::{BackendError, data::AgentDataGrant};
use hmac::{Hmac, Mac as _};
use serde_json::{Value, json};
use sha2::Sha256;

use super::data_backend::{
    ArtifactByteSource, ArtifactEntry, ArtifactIndex, RecordEntry, RecordLocator,
};

// The current JS payload port reads one whole verified artifact in memory. Match the native
// JSON artifact bound and refuse larger bytes until the private port supports streaming.
const MAXIMUM_PROJECTED_PAYLOAD_BYTES: u64 = 64 * 1024 * 1024;
const MAXIMUM_CURSOR_PAYLOAD_BYTES: usize = 8192;

/// Native cursor authentication for an installed session. The key never crosses the port.
pub struct NativeAgentDataCursor([u8; 32]);

impl NativeAgentDataCursor {
    pub(super) const fn new(key: [u8; 32]) -> Self {
        Self(key)
    }

    /// Authenticate bounded cursor bytes with the configured store's key.
    pub fn sign(&self, payload: &[u8]) -> Result<[u8; 32], BackendError> {
        Ok(self.mac(payload)?.finalize().into_bytes().into())
    }

    /// Check a cursor signature without exposing its key.
    pub fn verify(&self, payload: &[u8], signature: &[u8]) -> Result<bool, BackendError> {
        Ok(self.mac(payload)?.verify_slice(signature).is_ok())
    }

    fn mac(&self, payload: &[u8]) -> Result<Hmac<Sha256>, BackendError> {
        if payload.len() > MAXIMUM_CURSOR_PAYLOAD_BYTES {
            return Err(index_error());
        }
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.0).map_err(|_| index_error())?;
        mac.update(payload);
        Ok(mac)
    }
}

/// An opaque native capability for one artifact in one projected snapshot.
pub struct NativeAgentDataCapability {
    generation: Arc<()>,
    artifact_index: usize,
}

/// A native index projection and its exact-byte reader. Paths and credentials remain private.
pub struct NativeAgentDataSnapshot {
    backing: &'static str,
    generation: Arc<()>,
    index: Arc<ArtifactIndex>,
    grant: Arc<AgentDataGrant>,
    source: Arc<dyn ArtifactByteSource>,
    allowed_artifacts: HashSet<String>,
}

impl NativeAgentDataSnapshot {
    pub(super) fn new(
        backing: &'static str,
        index: Arc<ArtifactIndex>,
        grant: Arc<AgentDataGrant>,
        source: Arc<dyn ArtifactByteSource>,
    ) -> Self {
        let allowed_artifacts = if grant.allows_full_artifacts() {
            HashSet::new()
        } else {
            index
                .records
                .iter()
                .filter(|record| grant.allows_record(&record.scope()))
                .map(|record| record.artifact_id.clone())
                .collect()
        };
        Self {
            backing,
            generation: Arc::new(()),
            index,
            grant,
            source,
            allowed_artifacts,
        }
    }

    /// Return the retained grant as JSON for the TypeScript policy decoder.
    pub fn grant(&self) -> Result<Value, BackendError> {
        let grant_json = serde_json::to_string(&*self.grant).map_err(|_| index_error())?;
        Ok(json!({"status":"success","grantJson":grant_json}))
    }

    #[must_use]
    pub fn catalog(&self) -> Value {
        self.projection(
            "healthmd.native_agent_data_catalog_snapshot",
            "records",
            self.index.records.iter().map(scope).collect(),
        )
    }

    /// Project records and assign each native payload capability an opaque host object.
    pub fn records(&self, mut bind: impl FnMut(NativeAgentDataCapability) -> Value) -> Value {
        let mut output = self.projection(
            "healthmd.native_agent_data_records_snapshot",
            "records",
            self.index.records.iter().map(record).collect(),
        );
        output["artifacts"] = Value::Array(self.index.artifacts.iter().enumerate().map(|(index, artifact)| {
            json!({"artifactId":artifact.artifact_id,"byteCount":artifact.byte_count.to_string(),"capability":bind(self.capability(index))})
        }).collect());
        output
    }

    /// Project artifact metadata with the same native verified-payload capability type.
    pub fn artifacts(&self, mut bind: impl FnMut(NativeAgentDataCapability) -> Value) -> Value {
        self.projection(
            "healthmd.native_agent_data_artifacts_snapshot",
            "artifacts",
            self.index
                .artifacts
                .iter()
                .enumerate()
                .map(|(index, artifact)| artifact_metadata(artifact, bind(self.capability(index))))
                .collect(),
        )
    }

    /// Read exactly the bytes of a grant-admitted artifact from this snapshot.
    pub async fn read_verified_artifact(
        &self,
        capability: &NativeAgentDataCapability,
    ) -> Result<Vec<u8>, BackendError> {
        if !Arc::ptr_eq(&self.generation, &capability.generation) {
            return Err(index_error());
        }
        let artifact = self
            .index
            .artifacts
            .get(capability.artifact_index)
            .ok_or_else(index_error)?;
        if artifact.byte_count > MAXIMUM_PROJECTED_PAYLOAD_BYTES
            || (!self.grant.allows_full_artifacts()
                && !self.allowed_artifacts.contains(&artifact.artifact_id))
        {
            return Err(index_error());
        }
        let source = Arc::clone(&self.source);
        let artifact = artifact.clone();
        tokio::task::spawn_blocking(move || {
            let requested = usize::try_from(artifact.byte_count).map_err(|_| index_error())?;
            let (bytes, length) = source.verified_chunk(&artifact, 0, requested)?;
            if length != requested || bytes.len() != requested {
                return Err(index_error());
            }
            Ok(bytes)
        })
        .await
        .map_err(|_| index_error())?
    }

    fn capability(&self, artifact_index: usize) -> NativeAgentDataCapability {
        NativeAgentDataCapability {
            generation: Arc::clone(&self.generation),
            artifact_index,
        }
    }

    fn projection(&self, schema: &str, key: &str, rows: Vec<Value>) -> Value {
        let mut snapshot = json!({"status":"success","schema":schema,"schemaVersion":1,
            "backing":self.backing,"indexRevision":self.index.index_revision});
        snapshot[key] = Value::Array(rows);
        snapshot
    }
}

fn index_error() -> BackendError {
    BackendError::new(
        "healthmd_agent_index_invalid",
        "The Agent Data store could not complete the bounded read.",
    )
}

fn scope(row: &RecordEntry) -> Value {
    json!({"metricIdsJson":json!(row.metric_ids).to_string(),"sourceId":row.source_id,
        "detailLevel":row.detail_level,"ownerDate":row.owner_date,"startTime":row.start_time,"endTime":row.end_time})
}

fn record(row: &RecordEntry) -> Value {
    let (kind, locator) = match &row.locator {
        RecordLocator::JsonPointer { pointer } => ("json_pointer", pointer.clone()),
        RecordLocator::NdjsonLine { line } => ("ndjson_line", line.to_string()),
    };
    let mut output = scope(row);
    output["recordId"] = json!(row.record_id);
    output["artifactId"] = json!(row.artifact_id);
    output["locatorType"] = json!(kind);
    output["locatorValue"] = json!(locator);
    output["sourceSchema"] = json!(row.source_schema);
    output["sourceSchemaVersion"] =
        json!(row.source_schema_version.map(|version| version.to_string()));
    output["captureStatus"] = json!(row.capture_status);
    output
}

fn artifact_metadata(entry: &ArtifactEntry, capability: Value) -> Value {
    let schemas = entry
        .schemas
        .iter()
        .map(|schema| {
            json!({"schema":schema.schema,
        "schemaVersionRaw":schema.schema_version.map(|value| value.to_string())})
        })
        .collect::<Vec<_>>();
    json!({"artifactId":entry.artifact_id,"byteCountRaw":entry.byte_count.to_string(),"mediaType":entry.media_type,
        "physicalFormatRaw":entry.physical_format,"captureStatus":entry.capture_status,"recordCountRaw":entry.record_count.to_string(),
        "schemasRaw":schemas,"detailLevelsRaw":entry.detail_levels,"capability":capability})
}
