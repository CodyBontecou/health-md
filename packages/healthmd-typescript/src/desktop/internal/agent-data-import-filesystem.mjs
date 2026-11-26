import { lstat, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { artifactFormat, readBoundFile, resolveAgentDataDatabasePath, stillBound } from './agent-data-filesystem.mjs';

function fail(message) {
  throw new Error(message);
}

function contains(root, file) {
  const child = relative(root, file);
  return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep));
}

export async function resolveImportPaths(database, directory) {
  const { database: target, existing } = await resolveAgentDataDatabasePath(database);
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

async function readCandidate(path, expected, format) {
  if (format === 'json' && expected.size > 67_108_864n) throw Error();
  const bytes = await readBoundFile(path, expected);
  if (bytes === 'truncated') throw Error();
  return bytes;
}

export async function scanImportSources(root, source, indexNdjson) {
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
      const format = artifactFormat(name);
      if (format === 'unsupported') continue;
      if (files.length === 10_000) fail('the Agent Data directory contains too many candidate files');
      if (Buffer.byteLength(relativePath) > 4096) fail('an Agent Data artifact path exceeds the supported bound');
      const candidate = { relativePath, format, byteCount: stat.size, modifiedNanos: stat.mtimeNs };
      if (indexNdjson && format === 'ndjson') candidate.index = () => indexNdjson(path, stat, relativePath);
      else candidate.read = () => readCandidate(path, stat, format);
      files.push(candidate);
    }
    if (!await stillBound(current.path, current.state, true).catch(() => false)) {
      fail('the Agent Data directory changed during indexing');
    }
  }
  return files;
}
