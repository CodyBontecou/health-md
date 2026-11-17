import type { JsonValue } from '../../encoding/types.js';
import { losslessJson } from '../../encoding/json.js';
import type { NativeValueSha256Port } from '../agent-data-record-read.types.js';
import { AgentDataCatalogFailure } from './agent-data.js';
const pause = async (): Promise<void> => {};
const fail = (code: string): never => { throw new AgentDataCatalogFailure(code, 'The Agent Data store could not complete the bounded read.', 'query'); };
export async function valueDigest(value: JsonValue, sha: NativeValueSha256Port): Promise<string> {
  let handle: unknown, created = false, finished = false;
  try {
    handle = await sha.create(); created = true;
    if (handle === null || typeof handle !== 'object') return fail('healthmd_agent_query_failed');
    await losslessJson.writeCanonical(value, {
      async write(bytes) {
        for (let at = 0; at < bytes.length; at += 65536) await sha.update(handle, new Uint8Array(bytes.subarray(at, at + 65536)));
      },
    }, pause);
    const digest = await sha.finish(handle);
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return fail('healthmd_agent_query_failed');
    finished = true;
    return digest;
  } catch { return fail('healthmd_agent_query_failed'); }
  finally {
    if (created && !finished) { try { await sha.discard(handle); } catch { /* Preserve the primary fixed failure. */ } }
  }
}
