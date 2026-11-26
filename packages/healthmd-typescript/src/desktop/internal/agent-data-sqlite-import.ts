import { exactScalars } from '../../encoding/numbers.js';
import { renderAgentDataImportReceipt } from '../../operations/agent-data-import-bookkeeping.js';
import { deriveAgentDataSourceIndex } from '../../operations/agent-data-source-index.js';
import {
  migrateAgentDataSqlite, runSqliteWrite, sqliteColumn,
  type AgentDataSqliteConnection, type AgentDataSqliteIdentity,
} from './agent-data-sqlite-schema.js';
import { insertSqliteArtifact, requiredSqliteRevision, sqliteArtifactExists, sqliteWriteTransaction } from './agent-data-sqlite-write.js';

const incomplete = 'the Agent Data import could not be completed';
const changed = 'the export artifact changed during the Agent Data import';

export interface AgentDataImportSource {
  readonly relativePath: string;
  readonly format: 'json' | 'ndjson';
  /** The owner binds this read to the selected candidate and enforces filesystem policy. */
  read(): Promise<Uint8Array>;
  /** A bound NDJSON stream can index exact bytes before SQLite asks for a new payload. */
  indexNdjson?(): Promise<Awaited<ReturnType<typeof deriveAgentDataSourceIndex>> | undefined>;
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
    runSqliteWrite(edge, path, prior, id, at);
    count++;
  }
  runSqliteWrite(db.prepare(`INSERT INTO artifact_sources (artifact_id, relative_path, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(artifact_id, relative_path) DO UPDATE SET last_seen_at = excluded.last_seen_at`),
  id, path, at, at);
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
    const indexNdjson = format === 'ndjson' ? candidate.indexNdjson?.bind(candidate) : undefined;
    return { relativePath, format, read: candidate.read.bind(candidate), ...(indexNdjson && { indexNdjson }) };
  }).sort((a, b) => exactScalars.compareStrings(a.relativePath, b.relativePath));

  let importId: number | bigint;
  try {
    const audit = db.prepare(`INSERT INTO imports (started_at, finished_at, source_directory, scanned_file_count)
      VALUES (?, NULL, ?, ?)`);
    const row = runSqliteWrite(audit, now(), directory, sources.length);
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
    const index = source.indexNdjson ? await source.indexNdjson() : await indexBuffered(source, identity, yieldToHost);
    if (index === undefined || index.status === 'invalid') { invalid++; continue; }
    if (index.status === 'ignored') { ignored++; continue; }
    const id = index.artifact.artifact_id;
    let exists: boolean;
    try {
      exists = sqliteArtifactExists(db, id);
    } catch {
      throw Error(incomplete);
    }
    if (!exists) {
      const verified = await read(source);
      if (verified === undefined || String(verified.byteLength) !== index.artifact.byte_count_decimal ||
          identity.sha256(verified) !== id) throw Error(changed);
      try {
        sqliteWriteTransaction(db, () => insertSqliteArtifact(db, index, verified, now(), value => identity.sha256(value)));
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
      supersessions += sqliteWriteTransaction(db, () => observeSource(db, source.relativePath, id, now()));
    } catch {
      throw Error(incomplete);
    }
  }
  try {
    runSqliteWrite(db.prepare(`UPDATE imports SET finished_at = ?, imported_count = ?, duplicate_count = ?,
      ignored_count = ?, invalid_count = ? WHERE import_id = ?`), now(), imported, duplicates, ignored, invalid, importId);
    const counts = db.prepare('SELECT (SELECT COUNT(*) FROM artifacts) AS artifacts, (SELECT COUNT(*) FROM records) AS records');
    counts.setReadBigInts(true);
    const row = counts.get();
    const artifactCount = sqliteColumn(row, 'artifacts');
    const recordCount = sqliteColumn(row, 'records');
    if (typeof artifactCount !== 'bigint' || typeof recordCount !== 'bigint') throw Error();
    return renderAgentDataImportReceipt({ scanned: sources.length, imported, duplicates, ignored, invalid,
      supersessions, artifactCount, recordCount, indexRevision: requiredSqliteRevision(db) });
  } catch {
    throw Error(incomplete);
  }
}

async function indexBuffered(
  source: AgentDataImportSource, identity: AgentDataSqliteIdentity, yieldToHost: () => Promise<void>,
) {
  const bytes = await read(source);
  if (bytes === undefined) return;
  return deriveAgentDataSourceIndex(source.relativePath, source.format, bytes,
    async value => identity.sha256(value), yieldToHost);
}
