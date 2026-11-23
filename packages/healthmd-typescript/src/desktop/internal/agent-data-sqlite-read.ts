import { exactScalars } from '../../encoding/numbers.js';
import { allowsFullArtifacts, allowed, openAgentDataGrant, snapshot } from '../../operations/internal/agent-data.js';
import { ndjsonLine, ndjsonLineNumber } from '../../operations/internal/records.js';
import { AgentDataCatalogFailure } from '../../operations/agent-data-catalog.js';
import type { NativeAgentDataRecordsSessionPort } from '../../operations/agent-data-records-session.types.js';
import {
  readAgentDataSqliteRevision, sqliteColumn, verifyAgentDataSqliteSchema, type AgentDataSqliteConnection,
} from './agent-data-sqlite-schema.js';
import { sqliteWriteTransaction } from './agent-data-sqlite-write.js';

const indexInvalid = 'index_invalid' as const;
const storeCorrupt = 'store_corrupt' as const;
const failure = (reason: string) => ({ status: 'failure' as const, reason });

interface ArtifactCapability {
  readonly id: string;
  readonly count: bigint;
  readonly generation: object;
  readonly authorized: boolean;
}
interface LineCapability { readonly artifactId: string; readonly number: bigint; readonly generation: object }

const artifactText = ['artifact_id', 'media_type', 'physical_format', 'capture_status'];
const recordText = ['record_id', 'artifact_id', 'locator_type', 'locator_value', 'metric_ids', 'source_id',
  'source_schema', 'detail_level', 'owner_date', 'start_time', 'end_time', 'capture_status'];

type Row = (name: string) => unknown;
function integer(row: Row, key: string): bigint {
  const value = row(key);
  if (typeof value !== 'bigint') throw Error();
  return value;
}
function unsigned(value: bigint) { return value < 0n ? 0n : value; }
function nullableInteger(row: Row, key: string) {
  return row(key) === null ? null : String(integer(row, key));
}

function text(row: Row, key: string): string {
  const field = row(key);
  const value = field instanceof Uint8Array ? exactScalars.decodeUtf8(field) :
    typeof field === 'string' ? field : undefined;
  if (value === undefined) throw Error();
  return value;
}
function nullableText(row: Row, key: string) { return row(key) === null ? null : text(row, key); }

function records(rows: Row[]) {
  return rows.map(row => ({
    recordId: text(row, 'record_id'), artifactId: text(row, 'artifact_id'),
    locatorType: text(row, 'locator_type'), locatorValue: text(row, 'locator_value'),
    metricIdsJson: text(row, 'metric_ids'), sourceId: text(row, 'source_id'),
    sourceSchema: text(row, 'source_schema'), sourceSchemaVersion: nullableInteger(row, 'source_schema_version'),
    detailLevel: text(row, 'detail_level'), ownerDate: nullableText(row, 'owner_date'),
    startTime: nullableText(row, 'start_time'), endTime: nullableText(row, 'end_time'), captureStatus: text(row, 'capture_status'),
  }));
}

function scope(row: ReturnType<typeof records>[number]) {
  return { metricIdsJson: row.metricIdsJson, sourceId: row.sourceId, detailLevel: row.detailLevel,
    ownerDate: row.ownerDate, startTime: row.startTime, endTime: row.endTime };
}

function group<T>(rows: Row[], project: (row: Row) => T) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const id = text(row, 'artifact_id');
    const values = grouped.get(id) ?? [];
    values.push(project(row));
    grouped.set(id, values);
  }
  return grouped;
}

/** Read-only store ownership stays with the desktop connection provider. */
export async function openAgentDataSqliteRead(
  db: AgentDataSqliteConnection, grantJson: string, sha256: (bytes: Uint8Array) => string,
): Promise<NativeAgentDataRecordsSessionPort & { close(): void }> {
  const loadGrant = async () => ({ status: 'success' as const, grantJson });
  const grant = await openAgentDataGrant({ loadGrant });
  verifyAgentDataSqliteSchema(db);
  const bulk = allowsFullArtifacts(grant);
  const utf8 = sqliteColumn(db.prepare('PRAGMA encoding').get(), 'encoding') === 'UTF-8';
  const artifacts = new WeakMap<object, ArtifactCapability>();
  const lines = new WeakMap<object, LineCapability>();
  let closed = false;
  function query(fields: readonly string[], numbers: string, from: string): Row[] {
    // Read UTF-8 bytes before the Node binding can replace invalid stored text.
    const columns = fields.map(name => {
      const value = utf8 ? `CAST(${name} AS BLOB)` : name;
      return `CASE typeof(${name}) WHEN 'text' THEN ${value} WHEN 'null' THEN NULL ELSE 0 END AS ${name}`;
    });
    const statement = db.prepare(`SELECT ${columns.join(', ')}${numbers} FROM ${from}`);
    statement.setReadBigInts(true);
    return statement.all().map(row => name => sqliteColumn(row, name));
  }

  let index: ReturnType<typeof readIndex> | undefined;

  function readIndex(indexRevision: string) {
    const rows = records(query(recordText, ', source_schema_version', 'records'));
    const schemas = group(query(['artifact_id', 'schema'], ', schema_version', 'artifact_schemas ORDER BY artifact_id, position'),
      row => ({ schema: text(row, 'schema'), schemaVersionRaw: nullableInteger(row, 'schema_version') }));
    const detail = group(query(['artifact_id', 'detail_level'], '', 'artifact_detail_levels'), row => text(row, 'detail_level'));
    const metadata = query(artifactText, ', byte_count, record_count', 'artifacts ORDER BY artifact_id').map(row => {
      const id = text(row, 'artifact_id');
      return { artifactId: id, byteCountRaw: String(integer(row, 'byte_count')), mediaType: text(row, 'media_type'),
        physicalFormatRaw: text(row, 'physical_format'), captureStatus: text(row, 'capture_status'),
        recordCountRaw: String(integer(row, 'record_count')), schemasRaw: schemas.get(id) ?? [],
        detailLevelsRaw: detail.get(id) ?? [] };
    });
    const audit = db.prepare('SELECT COALESCE(SUM(ignored_count), 0) AS ignored, COALESCE(SUM(invalid_count), 0) AS invalid FROM imports');
    audit.setReadBigInts(true);
    const counts = audit.get();
    for (const key of ['ignored', 'invalid']) {
      if (integer(name => sqliteColumn(counts, name), key) < 0n) throw Error();
    }
    return { indexRevision, rows, metadata };
  }

  function currentIndex() {
    if (closed) throw Error();
    // Pin the revision and index rows to one SQLite snapshot.
    return sqliteWriteTransaction(db, () => {
      const indexRevision = readAgentDataSqliteRevision(db);
      if (indexRevision === undefined) throw new AgentDataCatalogFailure(
        'open', 'the Agent Data store metadata is invalid', 'open',
      );
      return index?.indexRevision === indexRevision ? index : readIndex(indexRevision);
    });
  }

  function snapshotHeader(kind: string, indexRevision: string) {
    return { status: 'success', schema: `healthmd.native_agent_data_${kind}_snapshot`,
      schemaVersion: 1, backing: 'database', indexRevision };
  }

  function projectionFailure(error: unknown) {
    return failure(error instanceof AgentDataCatalogFailure ? 'store_metadata_invalid' : indexInvalid);
  }

  async function projection(kind: 'records' | 'artifacts') {
    try {
      const isRecords = kind === 'records';
      index = currentIndex();
      const { indexRevision, rows, metadata } = index;
      const generation = {};
      const authorizedIds = new Set<string>();
      const scopes = await snapshot({ ...snapshotHeader('catalog', indexRevision), records: rows.map(scope) });
      const boundRecords = rows.map((row, index) => {
        const admitted = allowed(grant, scopes.records[index]!);
        if (admitted) authorizedIds.add(row.artifactId);
        const number = admitted && row.locatorType !== 'json_pointer' ? ndjsonLineNumber(row.locatorValue) : 0n;
        const lineCapability = number > 0n ? Object.freeze({}) : null;
        if (lineCapability) lines.set(lineCapability, { artifactId: row.artifactId, number, generation });
        return { ...row, lineCapability };
      });
      const boundArtifacts = metadata.map(row => {
        const id = row.artifactId;
        const count = unsigned(BigInt(row.byteCountRaw));
        const capability = Object.freeze({});
        artifacts.set(capability, { id, count, generation, authorized: bulk || authorizedIds.has(id) });
        // Copy arrays so a projected host object cannot mutate the cached SQLite index.
        return isRecords ? { artifactId: id, byteCount: String(count), capability } : {
          ...row, schemasRaw: row.schemasRaw.map(schema => ({ ...schema })), detailLevelsRaw: [...row.detailLevelsRaw], capability,
        };
      });
      if (closed) throw Error();
      return { ...snapshotHeader(kind, indexRevision), ...(isRecords ? { records: boundRecords } : {}), artifacts: boundArtifacts };
    } catch (error) { return projectionFailure(error); }
  }

  function owned<T>(tokens: WeakMap<object, T>, token: unknown): T | undefined {
    if (!closed && typeof token === 'object' && token !== null) return tokens.get(token);
  }
  function verified(artifact: ArtifactCapability) {
    try {
      const statement = db.prepare('SELECT payload, byte_count FROM artifacts WHERE artifact_id = ?');
      statement.setReadBigInts(true);
      const raw = statement.get(artifact.id);
      const bytes = sqliteColumn(raw, 'payload'), count = sqliteColumn(raw, 'byte_count');
      if (!(bytes instanceof Uint8Array) || typeof count !== 'bigint') return failure(indexInvalid);
      if (unsigned(count) !== artifact.count || BigInt(bytes.length) !== artifact.count || sha256(bytes) !== artifact.id) {
        return failure(storeCorrupt);
      }
      return { status: 'success' as const, bytes };
    } catch { return failure(indexInvalid); }
  }

  try { index = currentIndex(); }
  catch (error) {
    if (error instanceof AgentDataCatalogFailure) throw error;
    throw new AgentDataCatalogFailure('open', 'the Agent Data index could not be loaded', 'open');
  }
  return {
    loadGrant,
    async loadSnapshot() {
      try {
        index = currentIndex();
        return { ...snapshotHeader('catalog', index.indexRevision), records: index.rows.map(scope) };
      } catch (error) { return projectionFailure(error); }
    },
    loadRecordsSnapshot: () => projection('records'),
    loadArtifactsSnapshot: () => projection('artifacts'),
    async readVerifiedArtifact(token) {
      const artifact = owned(artifacts, token);
      return artifact?.authorized && artifact.count <= 67_108_864n ? verified(artifact) : failure(indexInvalid);
    },
    async readVerifiedArtifactChunk(token, offset, maximumBytes) {
      const artifact = owned(artifacts, token);
      if (!bulk || !artifact || !Number.isInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 1_048_576) return failure(indexInvalid);
      const result = verified(artifact);
      if (result.status === 'failure') return result;
      if (offset < 0n || offset > artifact.count) return failure('cursor_invalid');
      return { status: 'success', bytes: result.bytes.slice(Number(offset), Number(offset) + maximumBytes),
        totalByteCount: String(artifact.count) };
    },
    async readVerifiedNdjsonRecord(artifactToken, lineToken) {
      const artifact = owned(artifacts, artifactToken), line = owned(lines, lineToken);
      if (!artifact || !line || line.generation !== artifact.generation || line.artifactId !== artifact.id) return failure(indexInvalid);
      const result = verified(artifact);
      if (result.status === 'failure') return result;
      try {
        return { status: 'success', bytes: ndjsonLine(result.bytes, line.number).slice() };
      } catch (error) {
        return failure(error instanceof AgentDataCatalogFailure && error.code === 'healthmd_agent_store_corrupt'
          ? storeCorrupt : 'source_changed');
      }
    },
    close() { closed = true; index = undefined; },
  };
}
