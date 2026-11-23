import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, parse, relative, sep } from 'node:path';

function fail(message) {
  throw new Error(message);
}

function contains(root, file) {
  const child = relative(root, file);
  return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep));
}

export async function resolveImportPaths(database, directory) {
  if (!isAbsolute(database)) fail('the Agent Data database path must be absolute');
  if (database === parse(database).root) fail('the Agent Data database path has no parent directory');
  let parent;
  try { parent = await realpath(dirname(database)); }
  catch { fail('the Agent Data database directory does not exist'); }
  const name = basename(database);
  if (!name || name === '..' || name === '.') fail('the Agent Data database path has no file name');
  const target = join(parent, name);
  const existing = await lstat(target, { bigint: true }).catch(() => undefined);
  if (existing && !existing.isFile()) fail('the Agent Data database must be a non-symlink file');
  const resolved = await realpath(directory).catch(() => undefined);
  if (resolved && contains(resolved, target)) fail('the Agent Data database must be stored outside the import directory');
  if (!isAbsolute(directory)) fail('the Agent Data directory must be an absolute path');
  let source;
  try { source = await lstat(directory, { bigint: true }); }
  catch { fail('the Agent Data directory does not exist or is inaccessible'); }
  if (!source.isDirectory()) fail('the Agent Data directory must be an existing non-symlink directory');
  if (!resolved) fail('the Agent Data directory could not be resolved');
  return { database: target, root: resolved, existing, source };
}

export function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

async function stillBound(path, expected, isDirectory) {
  const physical = await realpath(path, { encoding: 'buffer' });
  const state = await lstat(path, { bigint: true });
  return physical.equals(path) && sameFile(state, expected) &&
    (isDirectory ? state.isDirectory() : state.isFile());
}

async function readCandidate(path, expected, format) {
  if (format === 'json' && expected.size > 67_108_864n) throw Error();
  if (!await stillBound(path, expected, false)) throw Error();
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || !sameFile(before, expected) || before.size !== expected.size ||
        (format === 'json' && before.size > 67_108_864n) ||
        !await stillBound(path, before, false)) throw Error();
    const bytes = Buffer.allocUnsafe(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) throw Error();
      offset += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (after.size !== before.size || before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs || !await stillBound(path, before, false)) throw Error();
    return bytes;
  } finally {
    await file.close();
  }
}

export async function scanImportSources(root, source) {
  const files = [];
  const pending = [{ path: Buffer.from(root), relative: '', state: source, depth: 0 }];
  while (pending.length) {
    const current = pending.pop();
    if (current.depth > 32) fail('the Agent Data directory exceeds the supported nesting depth');
    let entries;
    try {
      if (!await stillBound(current.path, current.state, true)) throw Error();
      entries = await readdir(current.path, { encoding: 'buffer' });
    } catch {
      fail('the Agent Data directory could not be scanned');
    }
    for (const entry of entries) {
      const name = entry.toString('utf8');
      const path = Buffer.concat([current.path, Buffer.from(current.path.at(-1) === sep.charCodeAt(0) ? '' : sep), entry]);
      const relativePath = current.relative ? current.relative + '/' + name : name;
      let stat;
      try { stat = await lstat(path, { bigint: true }); }
      catch { fail('the Agent Data directory changed during indexing'); }
      if (stat.isDirectory()) {
        pending.push({ path, relative: relativePath, state: stat, depth: current.depth + 1 });
        continue;
      }
      if (!stat.isFile()) continue;
      // Match Rust's ASCII extension folding, including the bare .json dotfile.
      const extension = extname(name).replace(/[A-Z]/gu, letter => letter.toLowerCase());
      if (!['.json', '.ndjson', '.jsonl'].includes(extension)) continue;
      if (files.length === 10_000) fail('the Agent Data directory contains too many candidate files');
      if (Buffer.byteLength(relativePath) > 4096) fail('an Agent Data artifact path exceeds the supported bound');
      const format = extension === '.json' ? 'json' : 'ndjson';
      files.push({ relativePath, format, read: () => readCandidate(path, stat, format) });
    }
    if (!await stillBound(current.path, current.state, true).catch(() => false)) {
      fail('the Agent Data directory changed during indexing');
    }
  }
  return files;
}
