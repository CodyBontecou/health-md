import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, parse } from 'node:path';

function fail(message) {
  throw new Error(message);
}

export async function resolveAgentDataDatabasePath(database) {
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
  return { database: target, existing };
}

export function artifactFormat(name) {
  const extension = extname(name).replace(/[A-Z]/gu, letter => letter.toLowerCase());
  return extension === '.json' ? 'json' : extension === '.ndjson' || extension === '.jsonl' ? 'ndjson' : 'unsupported';
}

export function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

export async function stillBound(path, expected, isDirectory) {
  const physical = await realpath(path, { encoding: 'buffer' });
  const state = await lstat(path, { bigint: true });
  return physical.equals(path) && sameFile(state, expected) &&
    (isDirectory ? state.isDirectory() : state.isFile());
}

/** Borrow a descriptor only while its path and file identity stay bound. */
export async function withBoundFile(path, expected, read) {
  if (!await stillBound(path, expected, false)) throw Error();
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || !sameFile(before, expected) || !await stillBound(path, before, false)) throw Error();
    if (before.size !== expected.size) return 'truncated';
    const result = await read(file, before.size);
    const after = await file.stat({ bigint: true });
    if (after.size !== before.size) return 'truncated';
    if (before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs ||
        !await stillBound(path, before, false)) throw Error();
    return result;
  } finally {
    await file.close();
  }
}

/** Read at most the admitted byte count from the bound file identity. */
export async function readBoundFile(path, expected) {
  return await withBoundFile(path, expected, async (file, size) => {
    const bytes = Buffer.allocUnsafe(Number(size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) return 'truncated';
      offset += bytesRead;
    }
    return bytes;
  });
}
