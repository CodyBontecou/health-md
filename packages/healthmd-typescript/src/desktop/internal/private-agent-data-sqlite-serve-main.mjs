import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exactScalars } from '../../encoding/numbers.js';
import { AgentDataCatalogFailure } from '../../operations/agent-data-catalog.js';
import { openAgentDataGrant } from '../../operations/internal/agent-data.js';
import { readBoundFile, sameFile, stillBound } from './agent-data-filesystem.mjs';
import { openAgentDataSqliteRead } from './agent-data-sqlite-read.js';
import { serveBoundAgentDataStdio } from './agent-data-stdio.js';

const invalidDatabase = 'the Agent Data database could not be opened';
const invalidGrant = 'the Agent Data grant must be a bounded non-symlink file';
const schemaFailures = new Set([
  'the Agent Data database could not be read',
  'the file is not an imported Health.md Agent Data database',
  'the Agent Data database was created by a newer Health.md version',
]);
const openError = message => new AgentDataCatalogFailure('open', message, 'open');

function sqliteServePaths([group, verb, ...args]) {
  if (group !== 'mcp' || verb !== 'serve-data') return;
  const paths = new Map();
  for (let at = 0; at < args.length; at++) {
    const equal = args[at].indexOf('=');
    const flag = equal < 0 ? args[at] : args[at].slice(0, equal);
    if ((flag !== '--database' && flag !== '--grant') || paths.has(flag)) return;
    const value = equal < 0 ? args[++at] : args[at].slice(equal + 1);
    if (!value || (equal < 0 && value.startsWith('-'))) return;
    paths.set(flag, value);
  }
  if (paths.size === 2) return { database: paths.get('--database'), grant: paths.get('--grant') };
}

async function boundPath(path, grant) {
  if (!isAbsolute(path)) throw openError(grant
    ? 'the Agent Data grant must be an absolute path' : 'the Agent Data database path must be absolute');
  // Node 24 and 26 do not enforce metadata checks identically.
  const stat = process.permission.has('fs.read', path)
    ? await lstat(path, { bigint: true }).catch(() => undefined) : undefined;
  if (!stat) throw openError(grant
    ? 'the Agent Data grant does not exist' : 'the Agent Data database does not exist; run `healthmd data import`');
  if (!stat.isFile() || (grant && stat.size > 1_048_576n)) throw openError(grant
    ? invalidGrant : 'the Agent Data database must be an existing non-symlink file');
  const physical = await realpath(path).catch(() => undefined);
  if (physical === undefined || !process.permission.has('fs.read', physical)) throw openError(grant
    ? 'the Agent Data grant could not be resolved' : 'the Agent Data database could not be resolved');
  return { path: physical, bytes: Buffer.from(physical), stat };
}

const sha256 = {
  async create() { return createHash('sha256'); },
  async update(hash, bytes) { hash.update(bytes); },
  async finish(hash) { return hash.digest('hex'); },
  async discard() {},
};

function cursorMac() {
  const keys = new WeakMap();
  function digest(handle, payload) {
    return createHmac('sha256', keys.get(handle)).update(payload).digest();
  }
  return {
    async create() {
      const handle = Object.freeze({});
      try { keys.set(handle, randomBytes(32)); }
      catch { throw openError('secure cursor state could not be initialized'); }
      return handle;
    },
    async sign(handle, payload) { return digest(handle, payload); },
    async verify(handle, payload, signature) {
      return signature.length === 32 && timingSafeEqual(digest(handle, payload), signature);
    },
    async close(handle) {
      keys.get(handle)?.fill(0);
      keys.delete(handle);
    },
  };
}

async function take(paths) {
  const database = await boundPath(paths.database, false);
  const grant = await boundPath(paths.grant, true);
  if (sameFile(grant.stat, database.stat)) throw openError('the Agent Data grant must be stored outside the Agent Data database');
  const bytes = await readBoundFile(grant.bytes, grant.stat).catch(() => undefined);
  if (!(bytes instanceof Uint8Array)) throw openError('the Agent Data grant could not be read');
  const grantJson = exactScalars.decodeUtf8(bytes);
  if (grantJson === undefined) throw openError('the Agent Data grant is not valid JSON');

  let db;
  try {
    if (!await stillBound(database.bytes, database.stat, false)) throw Error();
    db = new DatabaseSync(database.path, { readOnly: true, allowExtension: false });
    if (!await stillBound(database.bytes, database.stat, false)) throw Error();
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 5000');
  } catch {
    db?.close();
    await openAgentDataGrant({ loadGrant: async () => ({ status: 'success', grantJson }) });
    throw openError(invalidDatabase);
  }
  try {
    const records = await openAgentDataSqliteRead(db, grantJson, value => createHash('sha256').update(value).digest('hex'));
    return {
      records, sha256, cursorMac: cursorMac(), productVersion: '0.1.0-alpha.7',
      input: process.stdin, decodeUtf8Lossy: chunk => Buffer.from(chunk).toString('utf8'),
      write: frame => new Promise((resolve, reject) => process.stdout.write(frame, error => error ? reject(error) : resolve())),
      close: async () => { records.close(); db.close(); },
    };
  } catch (error) {
    db.close();
    if (schemaFailures.has(error?.message)) throw openError(error.message);
    throw error;
  }
}

const paths = sqliteServePaths(process.argv.slice(2));
if (process.permission === undefined || paths === undefined) {
  process.stderr.write('Private Agent Data SQLite serve unavailable.\n');
  process.exitCode = 2;
} else {
  const role = 'private_local_agent_data_sqlite_stdio';
  process.exitCode = await serveBoundAgentDataStdio(Object.freeze({ role, take: () => take(paths) }), process);
}
