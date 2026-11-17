import type { JsonValue } from '../encoding/types.js';
import { losslessJson } from '../encoding/json.js';
import { openAgentDataGrant, allowed, nativeObject, scalar, AgentDataCatalogFailure } from './internal/agent-data.js';
import { loadRecordsSnapshot, readRecordValue } from './internal/records.js';
import type { NativeAgentDataRecordsPort } from './agent-data-records.types.js';
import type { AgentDataRecordReadContext, NativeValueSha256Port } from './agent-data-record-read.types.js';
const pause = async (): Promise<void> => {};
const fail = (code: string, message = 'The Agent Data store could not complete the bounded read.'): never => { throw new AgentDataCatalogFailure(code, message, 'query'); };
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: bigint | number): JsonValue => ({ kind: 'number', lexeme: String(value) });
function base64(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let result = '';
  for (let at = 0; at < bytes.length; at += 3) {
    const a = bytes[at]!, b = bytes[at + 1], c = bytes[at + 2];
    result += alphabet[a >> 2]! + alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    if (b !== undefined) result += alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    if (c !== undefined) result += alphabet[c & 63]!;
  }
  return result;
}
async function valueDigest(value: JsonValue, sha: NativeValueSha256Port): Promise<string> {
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
/** Native-only verified source projection with a separately owned standard SHA-256 port. */
export async function openAgentDataRecordRead(source: NativeAgentDataRecordsPort, sha256: NativeValueSha256Port): Promise<AgentDataRecordReadContext> {
  const grant = await openAgentDataGrant(source);
  await loadRecordsSnapshot(source, 'open');
  return {
    async recordRead(page, recordId) {
      let maxBytes: number, offset: bigint, id: string;
      try {
        const p = nativeObject(page, ['maxItems', 'maxBytes', 'offset']);
        if (typeof p.maxItems !== 'number' || !Number.isInteger(p.maxItems) || p.maxItems < 1 || p.maxItems > 1000 ||
            typeof p.maxBytes !== 'number' || !Number.isInteger(p.maxBytes) || p.maxBytes < 1 || p.maxBytes > 1048576 ||
            typeof p.offset !== 'bigint' || p.offset < 0n || p.offset > 18446744073709551615n) throw Error('shape');
        maxBytes = p.maxBytes; offset = p.offset; id = scalar(recordId);
        if (!/^[0-9a-f]{64}$/.test(id)) throw Error('shape');
      } catch { return fail('query_arguments', 'invalid agent data record read query'); }
      const current = await loadRecordsSnapshot(source, 'query');
      // Source find(...).filter(grant), not filtering first and selecting a later duplicate ID.
      const record = current.records.find(r => r.recordId === id);
      if (!record || !allowed(grant, record.scope)) return fail('healthmd_agent_record_unavailable', 'The requested Agent Data record is unavailable to this grant.');
      const value = await readRecordValue(source, current, record, new Map<string, JsonValue>());
      const maximum = maxBytes <= 2048 ? 0 : Math.max(1, Math.floor((maxBytes - 2048) / 4) * 3);
      const requestedEnd = offset + BigInt(maximum);
      let total = 0n, captured = 0; const chunks: Uint8Array[] = [];
      try {
        await losslessJson.writeCanonical(value, {
          async write(bytes) {
            const start = total, end = total + BigInt(bytes.length);
            const lo = start < offset ? offset : start, hi = end > requestedEnd ? requestedEnd : end;
            if (hi > lo) { const piece = new Uint8Array(bytes.subarray(Number(lo - start), Number(hi - start))); chunks.push(piece); captured += piece.length; }
            total = end;
          },
        }, pause);
      } catch { return fail('healthmd_agent_query_failed'); }
      // Source serializes before checking these bounds, but never initializes SHA before them.
      if (offset > total || maxBytes <= 2048) return fail('healthmd_agent_page_too_small', 'The requested Agent Data page is too small for a data chunk.');
      const digest = await valueDigest(value, sha256);
      const bytes = new Uint8Array(captured); let at = 0;
      for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
      const end = offset + BigInt(bytes.length), complete = end === total;
      const item: JsonValue = { kind: 'object', entries: Object.entries({
        type: text('record_chunk'), offset: number(offset), byte_count: number(bytes.length), total_byte_count: number(total),
        media_type: text('application/json'), encoding: text('base64'), data: text(base64(bytes)),
        complete: { kind: 'boolean', value: complete } as JsonValue, sha256: text(digest), record_id: text(id),
      }).map(([key, value]) => ({ key, value })) };
      return { indexRevision: current.revision, items: [item], nextOffset: complete ? null : end };
    },
  };
}
