import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { stillBound, withBoundFile } from './agent-data-filesystem.mjs';

const maximumLineBytes = 2_097_152;
const maximumWholeBytes = 67_108_864n;
const maximumChunkBytes = 1_048_576;
const failure = reason => ({ status: 'failure', reason });

export function isWithinDirectory(root, path) {
  const child = relative(root, path);
  return child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
}

function collectWindow(first, length) {
  const output = Buffer.allocUnsafe(length);
  const end = first + BigInt(length);
  return {
    append(chunk, offset) {
      const from = first > offset ? first : offset;
      const chunkEnd = offset + BigInt(chunk.length);
      const to = end < chunkEnd ? end : chunkEnd;
      if (from < to) chunk.copy(output, Number(from - first), Number(from - offset), Number(to - offset));
    },
    finish: () => output,
  };
}

function collectLine(target) {
  const selected = [];
  let line = 1n;
  let length = 0;
  return {
    append(chunk) {
      let from = 0;
      while (from < chunk.length) {
        const lf = chunk.indexOf(10, from);
        const end = lf < 0 ? chunk.length : lf + 1;
        length += end - from;
        if (length > maximumLineBytes) throw Error();
        if (line === target) selected.push(Buffer.from(chunk.subarray(from, end)));
        if (lf >= 0) {
          line++;
          length = 0;
        }
        from = end;
      }
    },
    finish() {
      if (!selected.length) throw Error();
      const bytes = Buffer.concat(selected);
      if (bytes.at(-1) !== 10) return bytes;
      return bytes.subarray(0, bytes.length - (bytes.at(-2) === 13 ? 2 : 1));
    },
  };
}

/** Exposes bytes only after hashing the entire file from one bound descriptor. */
export function openAgentDataDirectoryBytes(root, source) {
  const rootBytes = Buffer.from(root);
  async function verify(artifact, collect) {
    try {
      const path = join(root, artifact.relative_path);
      if (!isWithinDirectory(root, path) || !await stillBound(rootBytes, source, true)) throw Error();
      const state = await lstat(path, { bigint: true });
      if (!state.isFile() || state.size !== artifact.byte_count) throw Error();
      const bytes = await withBoundFile(Buffer.from(path), state, async file => {
        const hash = createHash('sha256');
        const scratch = Buffer.allocUnsafe(65_536);
        let position = 0n;
        for (;;) {
          const { bytesRead } = await file.read(scratch, 0, scratch.length, null);
          if (bytesRead === 0) break;
          const chunk = scratch.subarray(0, bytesRead);
          hash.update(chunk);
          collect.append(chunk, position);
          position += BigInt(bytesRead);
          if (position > artifact.byte_count) throw Error();
        }
        if (position !== artifact.byte_count || hash.digest('hex') !== artifact.artifact_id) throw Error();
        return collect.finish();
      });
      if (!(bytes instanceof Uint8Array) || !await stillBound(rootBytes, source, true)) throw Error();
      return { status: 'success', bytes };
    } catch {
      return failure('source_changed');
    }
  }

  return {
    async whole(artifact) {
      if (artifact.byte_count > maximumWholeBytes) return failure('index_invalid');
      return verify(artifact, collectWindow(0n, Number(artifact.byte_count)));
    },
    async chunk(artifact, offset, maximumBytes) {
      if (!Number.isInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > maximumChunkBytes) return failure('index_invalid');
      if (offset < 0n || offset > artifact.byte_count) return failure('cursor_invalid');
      const remaining = artifact.byte_count - offset;
      const length = remaining < BigInt(maximumBytes) ? Number(remaining) : maximumBytes;
      const result = await verify(artifact, collectWindow(offset, length));
      return result.status === 'success' ? { ...result, totalByteCount: String(artifact.byte_count) } : result;
    },
    async line(artifact, number) {
      return verify(artifact, collectLine(number));
    },
  };
}
