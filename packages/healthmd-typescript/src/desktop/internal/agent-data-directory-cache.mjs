import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { isWithinDirectory } from './agent-data-directory-bytes.mjs';
import { buildAgentDataDirectoryIndex, scanAgentDataDirectory, serializeAgentDataDirectoryIndex } from './agent-data-directory-index.mjs';
import { sameFile, stillBound } from './agent-data-filesystem.mjs';

async function existingParent(path) {
  try { return await realpath(path); } catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error;
    return join(await existingParent(dirname(path)), basename(path));
  }
}

async function validTarget(path, grant) {
  const state = await lstat(path, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (state && !state.isFile()) throw Error('the Agent Data index path must not be a symlink');
  if (grant && (path === grant.path || (state && sameFile(state, grant.stat)))) {
    throw Error('the Agent Data index must be stored outside the grant file');
  }
}

export async function openAgentDataDirectoryCache(root, indexPath, grant) {
  if (!isAbsolute(indexPath)) throw Error('the Agent Data index path must be absolute');
  const permission = process.permission;
  if (permission && !permission.has('fs.read', indexPath)) throw Error('the Agent Data index directory is inaccessible');
  await validTarget(indexPath, grant);
  const requestedParent = dirname(indexPath);
  if (requestedParent === indexPath) throw Error('the Agent Data index path has no parent directory');
  const outside = path => {
    if (isWithinDirectory(root, path)) throw Error('the Agent Data index must be stored outside the export directory');
  };
  let parent;
  try { parent = await existingParent(requestedParent); }
  catch { throw Error('the Agent Data index directory is inaccessible'); }
  outside(parent);
  if (permission && (!permission.has('fs.read', parent) || !permission.has('fs.write', parent))) {
    throw Error('the Agent Data index directory is inaccessible');
  }
  try { await mkdir(parent, { recursive: true, mode: 0o700 }); }
  catch { throw Error('the private Agent Data directory could not be created'); }
  const directory = Buffer.from(parent);
  const identity = await lstat(parent, { bigint: true });
  if (!await stillBound(directory, identity, true)) throw Error('the Agent Data index directory is inaccessible');
  const path = join(parent, basename(indexPath));
  await validTarget(path, grant);

  async function publish(index) {
    if (!await stillBound(directory, identity, true)) throw Error('the Agent Data index directory is inaccessible');
    if (process.platform !== 'win32') {
      try { await chmod(parent, 0o700); }
      catch { throw Error('the private Agent Data directory could not be restricted'); }
    }
    let bytes;
    try { bytes = serializeAgentDataDirectoryIndex(index) + '\n'; }
    catch { throw Error('the Agent Data index could not be encoded'); }
    const temporary = join(parent, '.healthmd-' + randomUUID());
    const sync = constants.O_SYNC ?? 0;
    // Node disallows descriptor fsync under --permission. Open the private temp file for synchronous writes.
    const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | sync, 0o600)
      .catch(() => { throw Error('the Agent Data index could not be created'); });
    let state;
    try {
      try {
        state = await file.stat({ bigint: true });
        await file.writeFile(bytes);
        if (!sync) await file.sync();
      } catch { throw Error('the Agent Data index could not be written'); }
      finally { await file.close(); }
      if (!await stillBound(directory, identity, true) || !await stillBound(Buffer.from(temporary), state, false)) {
        throw Error('the Agent Data index could not be committed');
      }
      await validTarget(path, grant);
      await rename(temporary, path).catch(() => { throw Error('the Agent Data index could not be committed'); });
    } finally {
      // A failed rename must leave the previous index and any foreign entry intact.
      if (state && await stillBound(Buffer.from(temporary), state, false).catch(() => false)) {
        await unlink(temporary).catch(() => {});
      }
    }
  }
  return { publish };
}

/** Publish a new revision before making it visible to any reader. */
export async function openAgentDataDirectoryIndex(root, source, cache) {
  let current;
  let pending;
  async function refresh() {
    const scan = await scanAgentDataDirectory(root, source);
    if (scan.fingerprint === current?.source_fingerprint) return current;
    const candidate = await buildAgentDataDirectoryIndex(root, source, scan);
    await cache.publish(candidate);
    current = candidate;
    return current;
  }
  function snapshot() {
    pending ??= refresh().finally(() => { pending = undefined; });
    return pending;
  }
  await snapshot();
  return { snapshot };
}
