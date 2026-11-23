//! Private projection of one configured native read-only Agent Data index.

use std::{collections::HashSet, sync::Arc};

use healthmd_operations::{BackendError, data::AgentDataGrant, limits::MAXIMUM_PAGE_BYTES};
use hmac::{Hmac, Mac as _};
use serde_json::{Value, json};
use sha2::Sha256;

use super::data_backend::{
    ArtifactByteSource, ArtifactEntry, ArtifactIndex, MAXIMUM_NDJSON_LINE_BYTES, RecordEntry,
    RecordLocator, invalid_cursor,
};

// JSON pointer extraction still uses the whole verified document.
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

/// An opaque native capability for one admitted NDJSON record in this snapshot.
pub struct NativeAgentDataLineCapability {
    generation: Arc<()>,
    record_index: usize,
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
    /// Identify a frozen qualification snapshot without exporting its contents.
    pub fn qualification_identity(&self) -> Result<(&str, String), BackendError> {
        let grant = serde_json::to_vec(&*self.grant).map_err(|_| index_error())?;
        Ok((
            &self.index.index_revision,
            super::data_backend::sha256_hex(&grant),
        ))
    }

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
        self.project_records(&mut bind, self.index.records.iter().map(record).collect())
    }

    /// Project NDJSON capabilities only for records admitted by the retained grant.
    pub fn records_with_ndjson_lines(
        &self,
        mut bind_artifact: impl FnMut(NativeAgentDataCapability) -> Value,
        mut bind_line: impl FnMut(NativeAgentDataLineCapability) -> Value,
    ) -> Value {
        let rows = self
            .index
            .records
            .iter()
            .enumerate()
            .map(|(record_index, entry)| {
                let mut row = record(entry);
                row["lineCapability"] = if matches!(entry.locator, RecordLocator::NdjsonLine { .. })
                    && self.grant.allows_record(&entry.scope())
                {
                    bind_line(NativeAgentDataLineCapability {
                        generation: Arc::clone(&self.generation),
                        record_index,
                    })
                } else {
                    Value::Null
                };
                row
            })
            .collect();
        self.project_records(&mut bind_artifact, rows)
    }

    fn project_records(
        &self,
        bind: &mut impl FnMut(NativeAgentDataCapability) -> Value,
        rows: Vec<Value>,
    ) -> Value {
        let mut output = self.projection(
            "healthmd.native_agent_data_records_snapshot",
            "records",
            rows,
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
        let artifact = self.artifact(capability)?;
        if artifact.byte_count > MAXIMUM_PROJECTED_PAYLOAD_BYTES
            || (!self.grant.allows_full_artifacts()
                && !self.allowed_artifacts.contains(&artifact.artifact_id))
        {
            return Err(index_error());
        }
        let requested = usize::try_from(artifact.byte_count).map_err(|_| index_error())?;
        let (bytes, _) = self.verified_chunk(artifact, 0, requested).await?;
        Ok(bytes)
    }

    /// Return only the verified window for a bulk-authorized artifact in this snapshot.
    pub async fn read_verified_artifact_chunk(
        &self,
        capability: &NativeAgentDataCapability,
        offset: u64,
        maximum_bytes: usize,
    ) -> Result<(Vec<u8>, usize), BackendError> {
        if !self.grant.allows_full_artifacts() || !(1..=MAXIMUM_PAGE_BYTES).contains(&maximum_bytes)
        {
            return Err(index_error());
        }
        let artifact = self.artifact(capability)?;
        let offset = usize::try_from(offset).map_err(|_| invalid_cursor())?;
        self.verified_chunk(artifact, offset, maximum_bytes).await
    }

    /// Verify the stored artifact and return only a grant-admitted NDJSON record line.
    pub async fn read_verified_ndjson_record(
        &self,
        artifact: &NativeAgentDataCapability,
        capability: &NativeAgentDataLineCapability,
    ) -> Result<Vec<u8>, BackendError> {
        let artifact = self.artifact(artifact)?;
        if !Arc::ptr_eq(&self.generation, &capability.generation) {
            return Err(index_error());
        }
        let record = self
            .index
            .records
            .get(capability.record_index)
            .ok_or_else(index_error)?;
        let RecordLocator::NdjsonLine { line } = record.locator else {
            return Err(index_error());
        };
        if record.artifact_id != artifact.artifact_id || !self.grant.allows_record(&record.scope())
        {
            return Err(index_error());
        }
        let source = Arc::clone(&self.source);
        let artifact = artifact.clone();
        tokio::task::spawn_blocking(move || {
            let bytes = source.verified_ndjson_line(&artifact, line)?;
            if bytes.len() > MAXIMUM_NDJSON_LINE_BYTES {
                return Err(index_error());
            }
            Ok(bytes)
        })
        .await
        .map_err(|_| index_error())?
    }

    fn artifact(
        &self,
        capability: &NativeAgentDataCapability,
    ) -> Result<&ArtifactEntry, BackendError> {
        if !Arc::ptr_eq(&self.generation, &capability.generation) {
            return Err(index_error());
        }
        self.index
            .artifacts
            .get(capability.artifact_index)
            .ok_or_else(index_error)
    }

    async fn verified_chunk(
        &self,
        artifact: &ArtifactEntry,
        offset: usize,
        maximum_bytes: usize,
    ) -> Result<(Vec<u8>, usize), BackendError> {
        let source = Arc::clone(&self.source);
        let artifact = artifact.clone();
        tokio::task::spawn_blocking(move || {
            let (bytes, length) = source.verified_chunk(&artifact, offset, maximum_bytes)?;
            if u64::try_from(length).ok() != Some(artifact.byte_count)
                || offset > length
                || bytes.len() != (length - offset).min(maximum_bytes)
            {
                return Err(index_error());
            }
            Ok((bytes, length))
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

#[cfg(test)]
mod tests {
    use healthmd_operations::data::{AGENT_DATA_GRANT_SCHEMA, AGENT_DATA_SCHEMA_VERSION};
    use std::{fs, io::Write as _};

    use super::*;
    use crate::mcp::{DataServeOptions, DirectoryArtifactStore};

    #[tokio::test]
    async fn native_directory_chunk_verifies_a_snapshot_larger_than_the_whole_payload_limit() {
        let temporary = tempfile::TempDir::new().unwrap();
        let directory = temporary.path().join("exports");
        fs::create_dir(&directory).unwrap();
        let path = directory.join("large.ndjson");
        let mut file = fs::File::create(&path).unwrap();
        let header = br#"{"kind":"header","header":{"schema":"healthmd.raw-snapshot","version":1,"snapshotId":"synthetic"}}"#;
        let records = [
            br#"{"kind":"record","record":{"wireType":"steps","start_date":"2026-01-02T00:00:00Z","value":1}}"#.as_slice(),
            br#"{"kind":"record","record":{"wireType":"distance","start_date":"2026-01-02T00:00:00Z","value":2}}"#.as_slice(),
        ];
        let manifest = br#"{"kind":"manifest","manifest":{"schema":"healthmd.raw-snapshot.manifest","version":1,"status":"COMPLETE","snapshotId":"synthetic","recordCount":2}}"#;
        file.write_all(header).unwrap();
        file.write_all(b"\n").unwrap();
        let mut issue = br#"{"kind":"issue"}"#.to_vec();
        issue.resize(1_048_576 - 1, b' ');
        issue.push(b'\n');
        for _ in 0..65 {
            file.write_all(&issue).unwrap();
        }
        for record in records {
            file.write_all(record).unwrap();
            file.write_all(b"\r\n").unwrap();
        }
        let offset = file.metadata().unwrap().len();
        file.write_all(manifest).unwrap();
        file.write_all(b"\n").unwrap();
        let total = usize::try_from(file.metadata().unwrap().len()).unwrap();

        let grant_path = temporary.path().join("grant.json");
        let mut grant = json!({
            "schema": AGENT_DATA_GRANT_SCHEMA,
            "schema_version": AGENT_DATA_SCHEMA_VERSION,
            "metrics": {"type":"all_available"},
            "sources": {"type":"all_available"},
            "dates": {"type":"all_available"},
            "times": {"type":"all_available"},
            "detail_levels": ["common", "lossless"],
            "bulk_download": true,
        });
        fs::write(&grant_path, grant.to_string()).unwrap();
        let options = || DataServeOptions::Directory {
            directory: directory.clone(),
            grant: grant_path.clone(),
            index: Some(temporary.path().join("index.json")),
        };
        let store = DirectoryArtifactStore::open(options()).unwrap();
        let snapshot = store.native_snapshot().await.unwrap();
        let mut capabilities = Vec::new();
        snapshot.artifacts(|capability| {
            capabilities.push(capability);
            Value::Null
        });
        assert_eq!(capabilities.len(), 1);
        let capability = &capabilities[0];
        assert_eq!(
            snapshot
                .read_verified_artifact(capability)
                .await
                .unwrap_err()
                .code,
            "healthmd_agent_index_invalid"
        );
        assert_eq!(
            snapshot
                .read_verified_artifact_chunk(capability, offset, 16)
                .await
                .unwrap(),
            (manifest[..16].to_vec(), total)
        );
        let fresh = store.native_snapshot().await.unwrap();
        assert_eq!(
            fresh
                .read_verified_artifact_chunk(capability, offset, 16)
                .await
                .unwrap_err()
                .code,
            "healthmd_agent_index_invalid"
        );

        grant["bulk_download"] = json!(false);
        grant["metrics"] =
            json!({"type":"explicit","metric_ids":["healthmd.raw-snapshot#wire:steps"]});
        fs::write(&grant_path, grant.to_string()).unwrap();
        let scoped = DirectoryArtifactStore::open(options())
            .unwrap()
            .native_snapshot()
            .await
            .unwrap();
        let mut scoped_capability = None;
        let mut line_capability = None;
        let projection = scoped.records_with_ndjson_lines(
            |capability| {
                scoped_capability = Some(capability);
                Value::Null
            },
            |capability| {
                assert!(line_capability.replace(capability).is_none());
                json!("synthetic-line-capability")
            },
        );
        let rows = projection["records"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows.iter()
                .filter(|row| row["lineCapability"].is_null())
                .count(),
            1
        );
        let scoped_capability = scoped_capability.unwrap();
        let line_capability = line_capability.unwrap();
        assert_eq!(
            scoped
                .read_verified_artifact_chunk(&scoped_capability, offset, 16)
                .await
                .unwrap_err()
                .code,
            "healthmd_agent_index_invalid"
        );
        assert_eq!(
            scoped
                .read_verified_ndjson_record(&scoped_capability, &line_capability)
                .await
                .unwrap(),
            records[0]
        );
        assert_eq!(
            snapshot
                .read_verified_ndjson_record(capability, &line_capability)
                .await
                .unwrap_err()
                .code,
            "healthmd_agent_index_invalid"
        );

        // Alter a byte before the requested window without changing the indexed size.
        drop(file);
        let mut file = fs::OpenOptions::new().write(true).open(path).unwrap();
        file.write_all(b"[").unwrap();
        assert_eq!(
            snapshot
                .read_verified_artifact_chunk(capability, offset, 16)
                .await
                .unwrap_err()
                .code,
            "healthmd_agent_source_changed"
        );
        assert_eq!(
            scoped
                .read_verified_ndjson_record(&scoped_capability, &line_capability)
                .await
                .unwrap_err()
                .code,
            "healthmd_agent_source_changed"
        );
    }
}
