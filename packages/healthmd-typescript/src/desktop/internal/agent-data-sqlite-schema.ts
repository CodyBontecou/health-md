import { exactScalars } from '../../encoding/numbers.js';
import { isIngestDigest } from '../../operations/agent-data-ingest-manifest.js';
import { agentDataContentRevisionInput } from '../../operations/internal/agent-data-content-revision.js';
import { schemaV1, schemaV2 } from './agent-data-sqlite-ddl.js';

const applicationId = 0x484d4441;
const schemaVersion = 2;
const unreadable = 'the Agent Data database could not be read';
const unusable = 'the file is not a usable SQLite database';
const newer = 'the Agent Data database was created by a newer Health.md version';
const initializationFailed = 'the Agent Data database could not be initialized';

type SqliteValue = string | bigint | number | null | Uint8Array;
interface SqliteStatement {
  get(...values: SqliteValue[]): unknown;
  all(...values: SqliteValue[]): unknown[];
  run(...values: SqliteValue[]): unknown;
  setReadBigInts(enabled: boolean): void;
}

/** The desktop owner supplies an already opened SQLite connection. */
export interface AgentDataSqliteReader {
  prepare(sql: string): { get(...values: string[]): unknown };
}

export interface AgentDataSqliteConnection extends AgentDataSqliteReader {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

export interface AgentDataSqliteIdentity {
  /** Generate a new lowercase UUID v4 without separators. */
  newStoreId(): string;
  sha256(bytes: Uint8Array): string;
}

export function sqliteColumn(row: unknown, key: string): unknown {
  return row !== null && typeof row === 'object' ? (row as Record<string, unknown>)[key] : undefined;
}

export function runSqliteWrite(statement: SqliteStatement, ...values: SqliteValue[]): unknown {
  // Node marshals lastInsertRowid even for statements that do not insert a row.
  statement.setReadBigInts(true);
  return statement.run(...values);
}

function marker(db: AgentDataSqliteReader, key: 'application_id' | 'user_version'): number {
  const value = sqliteColumn(db.prepare(`PRAGMA ${key}`).get(), key);
  const integer = typeof value === 'bigint' ? Number(value) : value;
  if (typeof integer !== 'number' || !Number.isInteger(integer) || integer < -0x80000000 || integer > 0x7fffffff) {
    throw Error('invalid SQLite marker');
  }
  return integer;
}

function markers(db: AgentDataSqliteReader, failure: string) {
  try {
    return { app: marker(db, 'application_id'), version: marker(db, 'user_version') };
  } catch {
    throw Error(failure);
  }
}

/** Check the same schema markers as the native read-only backing. */
export function verifyAgentDataSqliteSchema(db: AgentDataSqliteReader): void {
  const { app, version } = markers(db, unreadable);
  if (app !== applicationId || version === 0) throw Error('the file is not an imported Health.md Agent Data database');
  if (version > schemaVersion) throw Error(newer);
}

function meta(db: AgentDataSqliteReader, key: string, utf8: boolean): string | undefined {
  try {
    const row = db.prepare('SELECT value, CAST(value AS BLOB) AS bytes FROM store_meta WHERE key = ?').get(key);
    const value = sqliteColumn(row, 'value');
    if (typeof value !== 'string') return undefined;
    if (!utf8) return value;
    const bytes = sqliteColumn(row, 'bytes');
    // The Node binding replaces invalid UTF-8 in TEXT. Rusqlite rejects it.
    return bytes instanceof Uint8Array ? exactScalars.decodeUtf8(bytes) : undefined;
  } catch {
    return undefined;
  }
}

export function readAgentDataSqliteRevision(db: AgentDataSqliteReader): string | undefined {
  const utf8 = sqliteColumn(db.prepare('PRAGMA encoding').get(), 'encoding') === 'UTF-8';
  return meta(db, 'content_revision', utf8);
}

/** Initialize or add the v2 partition tables without replacing existing metadata or rows. */
export function migrateAgentDataSqlite(db: AgentDataSqliteConnection, identity: AgentDataSqliteIdentity): void {
  const { app, version } = markers(db, unusable);
  if (app !== 0 && app !== applicationId) throw Error('the file is not a Health.md Agent Data database');
  if (version > schemaVersion) throw Error(newer);
  if (app === applicationId && version === schemaVersion) return;

  // Keep the transaction synchronous on the owned connection. A failed BEGIN may
  // belong to the caller's transaction, so only rollback after our BEGIN succeeds.
  try {
    db.exec('BEGIN');
  } catch {
    throw Error(initializationFailed);
  }
  try {
    db.exec(schemaV1);
    db.exec(schemaV2);
    const utf8 = sqliteColumn(db.prepare('PRAGMA encoding').get(), 'encoding') === 'UTF-8';
    if (meta(db, 'store_id', utf8) === undefined) {
      const storeId = identity.newStoreId();
      if (!/^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/u.test(storeId)) throw Error('invalid store ID');
      runSqliteWrite(db.prepare("INSERT INTO store_meta (key, value) VALUES ('store_id', ?)"), storeId);
    }
    if (meta(db, 'content_revision', utf8) === undefined) {
      // Read the persisted value so the startup revision uses the same identity
      // as native when a retained database has metadata triggers.
      const persistedId = meta(db, 'store_id', utf8);
      if (persistedId === undefined) throw Error('missing store ID');
      const digest = identity.sha256(agentDataContentRevisionInput(persistedId));
      if (!isIngestDigest(digest)) throw Error('invalid content revision');
      runSqliteWrite(db.prepare("INSERT INTO store_meta (key, value) VALUES ('content_revision', ?)"), digest);
    }
    db.exec('PRAGMA application_id = 0x484D4441; PRAGMA user_version = 2;');
    db.exec('COMMIT');
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // SQLite or a trigger may already have rolled back this transaction.
    }
    throw Error(initializationFailed);
  }
}
