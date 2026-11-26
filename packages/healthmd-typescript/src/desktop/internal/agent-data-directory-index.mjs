import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { maximumAgentDataNdjsonLineBytes } from '../../operations/agent-data-raw-ingest-index.js';
import { deriveAgentDataStreamingNdjsonIndex } from '../../operations/agent-data-source-index.js';
import { buildAgentDataExternalIndex, externalSourceFingerprint } from './agent-data-external-index.mjs';
import { withBoundFile } from './agent-data-filesystem.mjs';
import { scanImportSources } from './agent-data-import-filesystem.mjs';

export { serializeAgentDataExternalIndex as serializeAgentDataDirectoryIndex } from './agent-data-external-index.mjs';

async function* directoryLines(file, size, digest) {
  const chunk = Buffer.allocUnsafe(65_536);
  const line = Buffer.allocUnsafe(maximumAgentDataNdjsonLineBytes);
  let pending = 0;
  let remaining = size;
  while (remaining > 0n) {
    const length = remaining < BigInt(chunk.length) ? Number(remaining) : chunk.length;
    const { bytesRead } = await file.read(chunk, 0, length, null);
    if (!bytesRead) throw Error();
    remaining -= BigInt(bytesRead);
    const bytes = chunk.subarray(0, bytesRead);
    digest.update(bytes);
    for (let from = 0; from < bytes.length;) {
      const lf = bytes.indexOf(10, from);
      const end = lf < 0 ? bytes.length : lf + 1;
      if (pending + end - from > line.length) throw Error();
      bytes.copy(line, pending, from, end);
      pending += end - from;
      if (lf >= 0) {
        yield line.subarray(0, pending);
        pending = 0;
      }
      from = end;
    }
  }
  if (pending) yield line.subarray(0, pending);
}

async function indexNdjson(path, state, relativePath) {
  try {
    const result = await withBoundFile(path, state, async (file, size) => {
      const digest = createHash('sha256');
      const hash = async bytes => createHash('sha256').update(bytes).digest('hex');
      return deriveAgentDataStreamingNdjsonIndex(relativePath, size, directoryLines(file, size, digest),
        () => digest.digest('hex'), hash, yieldToHost);
    });
    if (result !== 'truncated') return result;
  } catch {
    return undefined;
  }
}

export async function scanAgentDataDirectory(root, source) {
  return externalSourceFingerprint(await scanImportSources(root, source, indexNdjson), 'directory');
}

export function buildAgentDataDirectoryIndex(root, source, admitted) {
  return buildAgentDataExternalIndex(admitted, () => scanAgentDataDirectory(root, source),
    'the Agent Data directory changed during indexing');
}
