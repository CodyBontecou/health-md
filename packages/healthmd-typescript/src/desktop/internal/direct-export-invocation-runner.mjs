import { createHash } from 'node:crypto';
import { replayDirectExportInvocation } from './direct-export-invocation-replay.js';

export async function compareDirectExportInvocation(frame) {
  if (Buffer.byteLength(JSON.stringify(frame)) > 131072) throw Error('invalid native export comparison size');
  return replayDirectExportInvocation(frame,
    async bytes => createHash('sha256').update(bytes).digest('hex'), async () => {});
}
