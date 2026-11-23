import { isIngestDigest } from '../../operations/agent-data-ingest-manifest.js';
import type { deriveAgentDataSourceIndex } from '../../operations/agent-data-source-index.js';
import { agentDataContentRevisionInput } from '../../operations/internal/agent-data-content-revision.js';
import { readAgentDataSqliteRevision, runSqliteWrite, sqliteColumn, type AgentDataSqliteConnection, type AgentDataSqliteIdentity } from './agent-data-sqlite-schema.js';

const incomplete = 'the Agent Data import could not be completed';

export type SourceIndex = Extract<Awaited<ReturnType<typeof deriveAgentDataSourceIndex>>, { status: 'indexed' }>;

export function sqliteWriteTransaction<T>(db: AgentDataSqliteConnection, run: () => T): T {
  db.exec('BEGIN');
  try {
    const value = run();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* SQLite can already have rolled back. */ }
    throw error;
  }
}

export function requiredSqliteRevision(db: AgentDataSqliteConnection): string {
  const revision = readAgentDataSqliteRevision(db);
  if (revision === undefined) throw Error(incomplete);
  return revision;
}

export function insertSqliteArtifact(
  db: AgentDataSqliteConnection, index: SourceIndex, bytes: Uint8Array, at: string,
  sha256: AgentDataSqliteIdentity['sha256'],
) {
  const { artifact, records } = index;
  const id = artifact.artifact_id;
  runSqliteWrite(db.prepare(`INSERT INTO artifacts (artifact_id, byte_count, media_type, physical_format,
    capture_status, record_count, payload, first_imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  id, BigInt(artifact.byte_count_decimal), artifact.media_type, artifact.physical_format,
  artifact.capture_status, records.length, bytes, at);
  const schema = db.prepare('INSERT INTO artifact_schemas (artifact_id, position, schema, schema_version) VALUES (?, ?, ?, ?)');
  for (const [position, item] of artifact.schemas.entries()) {
    runSqliteWrite(schema, id, position, item.schema, sqliteVersion(item.schema_version_decimal));
  }
  const detail = db.prepare('INSERT INTO artifact_detail_levels (artifact_id, detail_level) VALUES (?, ?)');
  for (const level of artifact.detail_levels) runSqliteWrite(detail, id, level);
  const record = db.prepare(`INSERT INTO records (record_id, artifact_id, locator_type, locator_value,
    metric_ids, source_id, source_schema, source_schema_version, detail_level, owner_date, start_time,
    end_time, capture_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const row of records) {
    runSqliteWrite(record, row.record_id, id, row.locator.type,
      row.locator.type === 'json_pointer' ? row.locator.pointer : String(row.locator.line),
      JSON.stringify(row.metric_ids), row.source_id, row.source_schema, sqliteVersion(row.source_schema_version_decimal),
      row.detail_level, row.owner_date, row.start_time, row.end_time, row.capture_status);
  }
  const revision = sha256(agentDataContentRevisionInput(requiredSqliteRevision(db) + '\n' + id));
  if (!isIngestDigest(revision)) throw Error(incomplete);
  runSqliteWrite(db.prepare("UPDATE store_meta SET value = ? WHERE key = 'content_revision'"), revision);
}

function sqliteVersion(value: string | null) {
  return value === null ? null : BigInt(value);
}

export function sqliteArtifactExists(db: AgentDataSqliteConnection, id: string): boolean {
  const row = db.prepare('SELECT EXISTS(SELECT 1 FROM artifacts WHERE artifact_id = ?) AS present').get(id);
  const present = sqliteColumn(row, 'present');
  return present === 1 || present === 1n;
}
