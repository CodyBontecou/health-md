import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { exactScalars } from '../../encoding/numbers.js';
import { AgentDataCatalogFailure } from '../../operations/agent-data-catalog.js';
import { readBoundFile } from './agent-data-filesystem.mjs';

export const openError = message => new AgentDataCatalogFailure('open', message, 'open');

export const cacheOpenFailures = Object.freeze([
  'no private data directory is available',
  'the Agent Data index path must be absolute',
  'the Agent Data index path has no parent directory',
  'the Agent Data index path must not be a symlink',
  'the Agent Data index must be stored outside the grant file',
  'the Agent Data index directory is inaccessible',
  'the private Agent Data directory could not be created',
  'the private Agent Data directory could not be restricted',
  'the Agent Data index could not be created',
  'the Agent Data index could not be encoded',
  'the Agent Data index could not be written',
  'the Agent Data index could not be committed',
]);

export function defaultAgentDataIndexPath(binding) {
  const home = homedir();
  const platformBase = process.platform === 'win32' ? process.env.LOCALAPPDATA : process.env.XDG_DATA_HOME;
  let base;
  if (process.platform === 'darwin' && isAbsolute(home ?? '')) base = join(home, 'Library', 'Application Support');
  else if (process.platform !== 'darwin' && isAbsolute(platformBase ?? '')) base = platformBase;
  else if (process.platform !== 'win32' && isAbsolute(home ?? '')) base = join(home, '.local', 'share');
  if (!base) throw Error('no private data directory is available');
  return join(base, 'Health.md', 'CLI', 'AgentData', 'v1', 'indexes', binding + '.json');
}

export function privateServePaths([group, verb, ...args], backing, optional = []) {
  if (group !== 'mcp' || verb !== 'serve-data') return;
  const required = [backing, 'grant'];
  const accepted = new Set([...required, ...optional]);
  const paths = new Map();
  for (let at = 0; at < args.length; at++) {
    const equal = args[at].indexOf('=');
    const flag = equal < 0 ? args[at] : args[at].slice(0, equal);
    const name = flag.slice(2);
    if (!flag.startsWith('--') || !accepted.has(name) || paths.has(name)) return;
    const value = equal < 0 ? args[++at] : args[at].slice(equal + 1);
    if (value === undefined || (!value && name !== 'prefix') || (equal < 0 && value.startsWith('-'))) return;
    paths.set(name, value);
  }
  if (required.every(key => paths.has(key))) return Object.fromEntries(paths);
}

const pathFailures = {
  database: [
    'the Agent Data database path must be absolute',
    'the Agent Data database does not exist; run `healthmd data import`',
    'the Agent Data database must be an existing non-symlink file',
    'the Agent Data database could not be resolved',
  ],
  directory: [
    'the Agent Data directory must be an absolute path',
    'the Agent Data directory does not exist or is inaccessible',
    'the Agent Data directory must be an existing non-symlink directory',
    'the Agent Data directory could not be resolved',
  ],
  grant: [
    'the Agent Data grant must be an absolute path',
    'the Agent Data grant does not exist',
    'the Agent Data grant must be a bounded non-symlink file',
    'the Agent Data grant could not be resolved',
  ],
};

export async function boundServePath(path, kind) {
  const [absolute, missing, wrongType, unresolved] = pathFailures[kind];
  if (!isAbsolute(path)) throw openError(absolute);
  // Node 24 and 26 do not enforce metadata checks identically.
  const stat = process.permission.has('fs.read', path)
    ? await lstat(path, { bigint: true }).catch(() => undefined) : undefined;
  if (!stat) throw openError(missing);
  if (kind === 'directory' ? !stat.isDirectory() : !stat.isFile() || (kind === 'grant' && stat.size > 1_048_576n)) {
    throw openError(wrongType);
  }
  const physical = await realpath(path).catch(() => undefined);
  if (physical === undefined || !process.permission.has('fs.read', physical)) throw openError(unresolved);
  return { path: physical, bytes: Buffer.from(physical), stat };
}

export async function readServeGrant(grant) {
  const bytes = await readBoundFile(grant.bytes, grant.stat).catch(() => undefined);
  if (!(bytes instanceof Uint8Array)) throw openError('the Agent Data grant could not be read');
  const json = exactScalars.decodeUtf8(bytes);
  if (json === undefined) throw openError('the Agent Data grant is not valid JSON');
  return json;
}

const sha256 = {
  async create() { return createHash('sha256'); },
  async update(hash, bytes) { hash.update(bytes); },
  async finish(hash) { return hash.digest('hex'); },
  async discard() {},
};

function cursorMac(sharedKey, alive = () => true) {
  const keys = new WeakMap();
  function digest(handle, payload) {
    if (!alive()) throw Error();
    return createHmac('sha256', keys.get(handle)).update(payload).digest();
  }
  return {
    async create() {
      if (!alive()) throw Error();
      const handle = Object.freeze({});
      try { keys.set(handle, sharedKey ?? randomBytes(32)); }
      catch { throw openError('secure cursor state could not be initialized'); }
      return handle;
    },
    async sign(handle, payload) { return digest(handle, payload); },
    async verify(handle, payload, signature) {
      return signature.length === 32 && timingSafeEqual(digest(handle, payload), signature);
    },
    async close(handle) {
      if (!sharedKey) keys.get(handle)?.fill(0);
      keys.delete(handle);
    },
  };
}

export function privateAgentDataHttpOwner(records, close = () => {}) {
  let key;
  try { key = randomBytes(32); }
  catch { throw openError('secure cursor state could not be initialized'); }
  let live = true;
  return { records, sha256, cursorMac: cursorMac(key, () => live), productVersion: '0.1.0-alpha.7',
    close: async () => {
      if (!live) return;
      live = false;
      key.fill(0);
      records.close();
      await close();
    } };
}

export function privateAgentDataStdioSession(records, close = () => {}) {
  return {
    records, sha256, cursorMac: cursorMac(), productVersion: '0.1.0-alpha.7',
    input: process.stdin, decodeUtf8Lossy: chunk => Buffer.from(chunk).toString('utf8'),
    write: frame => new Promise((resolve, reject) => process.stdout.write(frame, error => error ? reject(error) : resolve())),
    close: async () => { records.close(); await close(); },
  };
}
