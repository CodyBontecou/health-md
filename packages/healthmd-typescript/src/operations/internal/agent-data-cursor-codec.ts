import type { JsonValue } from '../../encoding/types.js';
import { losslessJson } from '../../encoding/json.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import { exactScalars } from '../../encoding/numbers.js';
import { encodeBase64UrlNoPad } from '../../encoding/base64-url.js';
import { decodeBase64UrlNoPad } from '../../encoding/base64-url-decode.js';
import type { AgentDataCatalogCursorPage, NativeCursorMacPort } from '../agent-data-cursor.types.js';
import { AgentDataCatalogFailure, copyCatalogPage, nativeObject, scalar } from './agent-data.js';
const pause = async (): Promise<void> => {};
const str = (value: string): JsonValue => ({ kind: 'string', value });
const queryFailed = (): never => { throw new AgentDataCatalogFailure('healthmd_agent_query_failed', 'The Agent Data store could not complete the bounded read.', 'query'); };
const invalid = (): never => { throw new AgentDataCatalogFailure('healthmd_agent_cursor_invalid', 'The Agent Data cursor is invalid.', 'query'); };
const stale = (): never => { throw new AgentDataCatalogFailure('healthmd_agent_cursor_stale', 'The Agent Data cursor no longer matches this data store and query.', 'query'); };
export function copyCursorPage(value: AgentDataCatalogCursorPage): AgentDataCatalogCursorPage {
  try {
    const p = nativeObject(value, ['maxItems', 'maxBytes', 'cursor']);
    const bounds = copyCatalogPage({ maxItems: p.maxItems as number, maxBytes: p.maxBytes as number, offset: 0n });
    if (typeof p.cursor === 'string' && p.cursor.length > 8192) throw new Error();
    const cursor = p.cursor === null ? null : scalar(p.cursor);
    if (cursor !== null && encodeUtf8(cursor)!.length > 8192) throw new Error();
    return { maxItems: bounds.maxItems, maxBytes: bounds.maxBytes, cursor };
  } catch { throw new AgentDataCatalogFailure('query_arguments', 'invalid agent data page bounds', 'query'); }
}
/** CursorPayload derives Deserialize directly, unlike generic Value's last-wins map. */
function typedPayload(value: JsonValue): { version: bigint; revision: string; fingerprint: string; offset: bigint } {
  const names = ['version', 'index_revision', 'query_fingerprint', 'offset'];
  let values: readonly JsonValue[];
  if (value.kind === 'array') { if (value.items.length !== 4) return invalid(); values = value.items; }
  else if (value.kind === 'object') {
    const fields = new Map<string, JsonValue>();
    for (const entry of value.entries) { if (!names.includes(entry.key) || fields.has(entry.key)) return invalid(); fields.set(entry.key, entry.value); }
    if (fields.size !== 4) return invalid();
    values = names.map(name => fields.get(name)!);
  } else return invalid();
  const integer = (v: JsonValue | undefined, maximum: bigint): bigint => {
    if (v?.kind !== 'number') return invalid();
    const n = exactScalars.parseU64(v.lexeme);
    return n !== undefined && n <= maximum ? n : invalid();
  };
  const text = (v: JsonValue | undefined): string => v?.kind === 'string' ? v.value : invalid();
  return { version: integer(values[0], 65535n), revision: text(values[1]), fingerprint: text(values[2]), offset: integer(values[3], 18446744073709551615n) };
}
async function signedPayload(revision: string, fingerprint: string, offset: bigint): Promise<Uint8Array> {
  // The source serializes a struct in declaration order, NOT a generic sorted map.
  const quoted = async (text: string): Promise<string> => {
    const parts: Uint8Array[] = []; await losslessJson.writeCanonical(str(text), { async write(b) { parts.push(new Uint8Array(b)); } }, pause);
    const length = parts.reduce((total, bytes) => total + bytes.length, 0);
    const owned = new Uint8Array(length); let at = 0;
    for (const bytes of parts) { owned.set(bytes, at); at += bytes.length; }
    const result = exactScalars.decodeUtf8(owned);
    if (result === undefined) return queryFailed();
    return result;
  };
  const text = `{"version":1,"index_revision":${await quoted(revision)},"query_fingerprint":${await quoted(fingerprint)},"offset":${offset}}`;
  return encodeUtf8(text)!;
}
/** Opens only after the caller has admitted the configured grant and index. */
export async function openAgentDataCursorCodec(mac: NativeCursorMacPort) {
  let handle: unknown;
  try { handle = await mac.create(); if (handle === null || typeof handle !== 'object') throw new Error(); }
  catch { throw new AgentDataCatalogFailure('open', 'secure cursor state could not be initialized', 'open'); }
  let closed = false;
  const live = (): void => { if (closed) queryFailed(); };
  return {
    live,
    async decode(cursor: string, revision: string, fingerprint: string): Promise<bigint> {
      live();
      const dot = cursor.indexOf('.'); if (dot < 0) return invalid();
      const payload = decodeBase64UrlNoPad(cursor.slice(0, dot)), signature = decodeBase64UrlNoPad(cursor.slice(dot + 1));
      if (!payload || !signature || signature.length !== 32) return invalid();
      let verified: unknown;
      try { verified = await mac.verify(handle, new Uint8Array(payload), new Uint8Array(signature)); } catch { return queryFailed(); }
      live(); if (typeof verified !== 'boolean') return queryFailed(); if (!verified) return invalid();
      const parsed = await losslessJson.parse(payload, { maximumBytes: payload.length, yieldToHost: pause }); live();
      if (!parsed.ok) return invalid();
      const decoded = typedPayload(parsed.value);
      if (decoded.version !== 1n || decoded.revision !== revision || decoded.fingerprint !== fingerprint) return stale();
      return decoded.offset;
    },
    async encode(offset: bigint, revision: string, fingerprint: string): Promise<string> {
      live(); const payload = await signedPayload(revision, fingerprint, offset); live();
      let signature: unknown;
      try { signature = await mac.sign(handle, new Uint8Array(payload)); } catch { return queryFailed(); }
      live(); if (!(signature instanceof Uint8Array) || signature.length !== 32) return queryFailed();
      return `${encodeBase64UrlNoPad(payload)}.${encodeBase64UrlNoPad(new Uint8Array(signature))}`;
    },
    async close() { if (closed) return; closed = true; try { await mac.close(handle); } catch { /* Closed remains fail-closed even if provider teardown fails. */ } },
  };
}
