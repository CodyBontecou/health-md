import { encodeBase64UrlNoPad } from '../../encoding/base64-url.js';
import type { JsonValue } from '../../encoding/types.js';
import { losslessJson } from '../../encoding/json.js';
import { allowed, AgentDataCatalogFailure } from './agent-data.js';
import type { Grant } from './agent-data.js';
import { readRecordValue } from './records.js';
import type { RecordsSnapshot } from './records.js';
import type { AgentDataCatalogPageResult } from '../agent-data-catalog.types.js';
import type { NativeAgentDataRecordsPort } from '../agent-data-records.types.js';
import type { NativeValueSha256Port } from '../agent-data-record-read.types.js';
import { valueDigest } from './value-digest.js';
const pause = async (): Promise<void> => {};
const fail = (code: string, message = 'The Agent Data store could not complete the bounded read.'): never => { throw new AgentDataCatalogFailure(code, message, 'query'); };
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: bigint | number): JsonValue => ({ kind: 'number', lexeme: String(value) });
/** Reads using the exact admitted snapshot and its generation-bound capabilities. */
export async function recordReadFromSnapshot(source: NativeAgentDataRecordsPort, sha256: NativeValueSha256Port, grant: Grant, current: RecordsSnapshot, page: { readonly maxBytes: number; readonly offset: bigint }, id: string): Promise<AgentDataCatalogPageResult> {
  const { maxBytes, offset } = page;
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
    media_type: text('application/json'), encoding: text('base64'), data: text(encodeBase64UrlNoPad(bytes)),
    complete: { kind: 'boolean', value: complete } as JsonValue, sha256: text(digest), record_id: text(id),
  }).map(([key, value]) => ({ key, value })) };
  return { indexRevision: current.revision, items: [item], nextOffset: complete ? null : end };
}
