import { exactScalars } from '../../encoding/numbers.js';
import { renderAgentDataImportReceipt } from '../../operations/agent-data-import-bookkeeping.js';
import { isIngestDigest } from '../../operations/agent-data-ingest-manifest.js';
import { deriveAgentDataSourceIndex } from '../../operations/agent-data-source-index.js';
import { agentDataContentRevisionInput } from '../../operations/internal/agent-data-content-revision.js';
import {
  migrateAgentDataSqlite, readAgentDataSqliteRevision, sqliteColumn,
  type AgentDataSqliteConnection, type AgentDataSqliteIdentity,
} from './agent-data-sqlite-schema.js';

const incomplete = 'the Agent Data import could not be completed';
const changed = 'the export artifact changed during the Agent Data import';

export interface AgentDataImportSource {
  readonly relativePath: string;
  readonly format: 'json' | 'ndjson';
  /** The owner binds this read to the selected candidate and enforces filesystem policy. */
  read(): Promise<Uint8Array>;
}

type SourceIndex = Extract<Awaited<ReturnType<typeof deriveAgentDataSourceIndex>>, { status: 'indexed' }>;

function transaction<T>(db: AgentDataSqliteConnection, run: () => T): T {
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

function requiredRevision(db: AgentDataSqliteConnection): string {
  const revision = readAgentDataSqliteRevision(db);
  if (revision === undefined) throw Error(incomplete);
  return revision;
}

function insertArtifact(
  db: AgentDataSqliteConnection, index: SourceIndex, bytes: Uint8Array, at: string,
  sha256: AgentDataSqliteIdentity['sha256'],
) {
  const { artifact, records } = index;
  const id = artifact.artifact_id;
  db.prepare(`INSERT INTO artifacts (artifact_id, byte_count, media_type, physical_format,
    capture_status, record_count, payload, first_imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, BigInt(artifact.byte_count_decimal), artifact.media_type, artifact.physical_format,
      artifact.capture_status, records.length, bytes, at);
  const schema = db.prepare('INSERT INTO artifact_schemas (artifact_id, position, schema, schema_version) VALUES (?, ?, ?, ?)');
  for (const [position, item] of artifact.schemas.entries()) {
    schema.run(id, position, item.schema, sqliteVersion(item.schema_version_decimal));
  }
  const detail = db.prepare('INSERT INTO artifact_detail_levels (artifact_id, detail_level) VALUES (?, ?)');
  for (const level of artifact.detail_levels) detail.run(id, level);
  const record = db.prepare(`INSERT INTO records (record_id, artifact_id, locator_type, locator_value,
    metric_ids, source_id, source_schema, source_schema_version, detail_level, owner_date, start_time,
    end_time, capture_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const row of records) {
    record.run(row.record_id, id, row.locator.type,
      row.locator.type === 'json_pointer' ? row.locator.pointer : String(row.locator.line),
      JSON.stringify(row.metric_ids), row.source_id, row.source_schema, sqliteVersion(row.source_schema_version_decimal),
      row.detail_level, row.owner_date, row.start_time, row.end_time, row.capture_status);
  }
  const revision = sha256(agentDataContentRevisionInput(requiredRevision(db) + '\n' + id));
  if (!isIngestDigest(revision)) throw Error(incomplete);
  db.prepare("UPDATE store_meta SET value = ? WHERE key = 'content_revision'").run(revision);
}

function sqliteVersion(value: string | null) {
  return value === null ? null : BigInt(value);
}

function observeSource(db: AgentDataSqliteConnection, path: string, id: string, at: string): bigint {
  const previous = db.prepare('SELECT DISTINCT artifact_id FROM artifact_sources WHERE relative_path = ?').all(path);
  const edge = db.prepare(`INSERT OR IGNORE INTO supersessions
    (relative_path, superseded_artifact_id, superseding_artifact_id, observed_at) VALUES (?, ?, ?, ?)`);
  let count = 0n;
  for (const row of previous) {
    const prior = sqliteColumn(row, 'artifact_id');
    if (typeof prior !== 'string') throw Error(incomplete);
    if (prior === id) continue;
    edge.run(path, prior, id, at);
    count++;
  }
  db.prepare(`INSERT INTO artifact_sources (artifact_id, relative_path, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(artifact_id, relative_path) DO UPDATE SET last_seen_at = excluded.last_seen_at`)
    .run(id, path, at, at);
  return count;
}

async function read(source: AgentDataImportSource): Promise<Uint8Array | undefined> {
  try { return new Uint8Array(await source.read()); } catch { return undefined; }
}

/** Run the SQLite writer on a connection and candidate reads owned by the desktop host. */
export async function importAgentDataSqlite(
  db: AgentDataSqliteConnection,
  directory: string,
  selected: readonly AgentDataImportSource[] | (() => Promise<readonly AgentDataImportSource[]>),
  identity: AgentDataSqliteIdentity,
  now: () => string,
  yieldToHost: () => Promise<void>,
): Promise<string> {
  migrateAgentDataSqlite(db, identity);
  const candidates = typeof selected === 'function' ? await selected() : selected;
  if (candidates.length > 10_000) throw Error('the Agent Data directory contains too many candidate files');
  const sources = candidates.map(candidate => {
    const { relativePath, format } = candidate;
    const path = exactScalars.encodeUtf8(relativePath);
    if (!path?.length || path.length > 4096) throw Error('an Agent Data artifact path exceeds the supported bound');
    return { relativePath, format, read: candidate.read.bind(candidate) };
  }).sort((a, b) => exactScalars.compareStrings(a.relativePath, b.relativePath));

  let importId: number | bigint;
  try {
    const audit = db.prepare(`INSERT INTO imports (started_at, finished_at, source_directory, scanned_file_count)
      VALUES (?, NULL, ?, ?)`);
    audit.setReadBigInts(true);
    const row = audit.run(now(), directory, sources.length);
    const changes = sqliteColumn(row, 'changes');
    const id = sqliteColumn(row, 'lastInsertRowid');
    if ((changes !== 1 && changes !== 1n) || (typeof id !== 'bigint' &&
        (typeof id !== 'number' || !Number.isSafeInteger(id)))) throw Error();
    importId = id;
  } catch {
    throw Error('the Agent Data import could not be started');
  }

  let imported = 0, duplicates = 0, ignored = 0, invalid = 0, supersessions = 0n;
  for (const source of sources) {
    const bytes = await read(source);
    if (bytes === undefined) { invalid++; continue; }
    const index = await deriveAgentDataSourceIndex(
      source.relativePath, source.format, bytes, async value => identity.sha256(value), yieldToHost,
    );
    if (index.status === 'ignored') { ignored++; continue; }
    if (index.status === 'invalid') { invalid++; continue; }
    const id = index.artifact.artifact_id;
    let exists: boolean;
    try {
      const row = db.prepare('SELECT EXISTS(SELECT 1 FROM artifacts WHERE artifact_id = ?) AS present').get(id);
      const present = sqliteColumn(row, 'present');
      exists = present === 1 || present === 1n;
    } catch {
      throw Error(incomplete);
    }
    if (!exists) {
      const verified = await read(source);
      if (verified === undefined || verified.length !== bytes.length || identity.sha256(verified) !== id) throw Error(changed);
      try {
        transaction(db, () => insertArtifact(db, index, verified, now(), value => identity.sha256(value)));
      } catch {
        throw Error(incomplete);
      }
      imported++;
    } else {
      duplicates++;
    }
    // Keep the incumbent frontier: a source failure leaves an already committed
    // artifact recoverable as a duplicate, with the interrupted audit unfinished.
    try {
      supersessions += transaction(db, () => observeSource(db, source.relativePath, id, now()));
    } catch {
      throw Error(incomplete);
    }
  }
  try {
    db.prepare(`UPDATE imports SET finished_at = ?, imported_count = ?, duplicate_count = ?,
      ignored_count = ?, invalid_count = ? WHERE import_id = ?`)
      .run(now(), imported, duplicates, ignored, invalid, importId);
    const counts = db.prepare('SELECT (SELECT COUNT(*) FROM artifacts) AS artifacts, (SELECT COUNT(*) FROM records) AS records');
    counts.setReadBigInts(true);
    const row = counts.get();
    const artifactCount = sqliteColumn(row, 'artifacts');
    const recordCount = sqliteColumn(row, 'records');
    if (typeof artifactCount !== 'bigint' || typeof recordCount !== 'bigint') throw Error();
    return renderAgentDataImportReceipt({ scanned: sources.length, imported, duplicates, ignored, invalid,
      supersessions, artifactCount, recordCount, indexRevision: requiredRevision(db) });
  } catch {
    throw Error(incomplete);
  }
}
