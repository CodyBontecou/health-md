import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { maximumAgentDataNdjsonLineBytes } from '../../operations/agent-data-raw-ingest-index.js';
import { deriveAgentDataStreamingNdjsonIndex } from '../../operations/agent-data-source-index.js';

async function* lines(chunks, size, digest) {
  const line = Buffer.allocUnsafe(maximumAgentDataNdjsonLineBytes);
  let pending = 0;
  let remaining = size;
  for await (const bytes of chunks) {
    remaining -= BigInt(bytes.length);
    if (remaining < 0n) throw Error();
    digest.update(bytes);
    for (let from = 0; from < bytes.length;) {
      const lf = bytes.indexOf(10, from);
      const end = lf < 0 ? bytes.length : lf + 1;
      if (pending + end - from > line.length) throw Error();
      line.set(bytes.subarray(from, end), pending);
      pending += end - from;
      if (lf >= 0) {
        yield line.subarray(0, pending);
        pending = 0;
      }
      from = end;
    }
  }
  if (remaining !== 0n) throw Error();
  if (pending) yield line.subarray(0, pending);
}

export function indexAgentDataNdjson(relativePath, size, chunks) {
  const digest = createHash('sha256');
  const hash = async bytes => createHash('sha256').update(bytes).digest('hex');
  return deriveAgentDataStreamingNdjsonIndex(relativePath, size, lines(chunks, size, digest),
    () => digest.digest('hex'), hash, yieldToHost);
}
