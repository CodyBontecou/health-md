import { allowed, allowsFullArtifacts, openAgentDataGrant, snapshot } from '../../operations/internal/agent-data.js';
import { openAgentDataDirectoryBytes } from './agent-data-directory-bytes.mjs';
import { openAgentDataDirectoryIndex } from './agent-data-directory-cache.mjs';

const invalid = Object.freeze({ status: 'failure', reason: 'index_invalid' });
function header(kind, index) {
  return { status: 'success', schema: `healthmd.native_agent_data_${kind}_snapshot`, schemaVersion: 1,
    backing: 'directory', indexRevision: index.index_revision };
}
function scope(row) {
  return { metricIdsJson: JSON.stringify(row.metric_ids), sourceId: row.source_id, detailLevel: row.detail_level,
    ownerDate: row.owner_date, startTime: row.start_time, endTime: row.end_time };
}

export async function openAgentDataDirectoryRead(root, source, grantJson, openCache) {
  const loadGrant = async () => ({ status: 'success', grantJson });
  const grant = await openAgentDataGrant({ loadGrant });
  const index = await openAgentDataDirectoryIndex(root, source, await openCache());
  const byteSource = openAgentDataDirectoryBytes(root, source);
  const bulk = allowsFullArtifacts(grant);
  const artifacts = new WeakMap();
  const lines = new WeakMap();
  let closed = false;

  async function load(kind) {
    try {
      if (closed) return invalid;
      const current = await index.snapshot();
      const rows = current.records;
      const scopes = rows.map(scope);
      const projection = { ...header('catalog', current), records: scopes };
      if (closed) return invalid;
      if (kind === 'catalog') return projection;

      const generation = {};
      const authorized = new Set();
      const records = [];
      const decoded = await snapshot(projection, 'directory');
      for (const [at, row] of rows.entries()) {
        const admitted = allowed(grant, decoded.records[at]);
        if (admitted) authorized.add(row.artifact_id);
        if (kind !== 'records') continue;
        const locator = row.locator;
        const lineCapability = admitted && locator.type === 'ndjson_line' ? Object.freeze({}) : null;
        if (lineCapability) lines.set(lineCapability, { id: row.artifact_id, generation, number: BigInt(locator.line) });
        records.push({
          ...scopes[at], recordId: row.record_id, artifactId: row.artifact_id, locatorType: locator.type,
          locatorValue: locator.type === 'ndjson_line' ? String(locator.line) : locator.pointer,
          sourceSchema: row.source_schema, sourceSchemaVersion: row.source_schema_version?.toString() ?? null,
          captureStatus: row.capture_status, lineCapability,
        });
      }
      if (closed) return invalid;
      const metadata = current.artifacts.map(row => {
        const capability = Object.freeze({});
        artifacts.set(capability, { row, generation, admitted: bulk || authorized.has(row.artifact_id) });
        const artifactId = row.artifact_id;
        if (kind === 'records') return { artifactId, byteCount: String(row.byte_count), capability };
        return {
          artifactId, byteCountRaw: String(row.byte_count), mediaType: row.media_type, physicalFormatRaw: row.physical_format,
          captureStatus: row.capture_status, recordCountRaw: String(row.record_count),
          schemasRaw: row.schemas.map(value => ({ schema: value.schema, schemaVersionRaw: value.schema_version?.toString() ?? null })),
          detailLevelsRaw: [...row.detail_levels], capability,
        };
      });
      const result = { ...header(kind, current), artifacts: metadata };
      return kind === 'records' ? { ...result, records } : result;
    } catch { return invalid; }
  }

  async function live(result) {
    const value = await result;
    return closed ? invalid : value;
  }
  return {
    loadGrant,
    loadSnapshot: () => load('catalog'),
    loadRecordsSnapshot: () => load('records'),
    loadArtifactsSnapshot: () => load('artifacts'),
    async readVerifiedArtifact(token) {
      const match = artifacts.get(token);
      return !closed && match?.admitted ? live(byteSource.whole(match.row)) : invalid;
    },
    async readVerifiedArtifactChunk(token, offset, maximumBytes) {
      const match = artifacts.get(token);
      return !closed && bulk && match ? live(byteSource.chunk(match.row, offset, maximumBytes)) : invalid;
    },
    async readVerifiedNdjsonRecord(artifactToken, lineToken) {
      const match = artifacts.get(artifactToken);
      const line = lines.get(lineToken);
      return !closed && match && line?.generation === match.generation && line.id === match.row.artifact_id
        ? live(byteSource.line(match.row, line.number)) : invalid;
    },
    close() { closed = true; },
  };
}
