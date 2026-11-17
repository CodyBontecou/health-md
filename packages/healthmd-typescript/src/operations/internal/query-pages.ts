import type { JsonValue } from '../../encoding/types.js';
import { losslessJson } from '../../encoding/json.js';
import { AgentDataCatalogFailure } from './agent-data.js';
const pause = async (): Promise<void> => {};
const nil: JsonValue = { kind: 'null' };
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const object = (values: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
const optionalText = (value: string | null): JsonValue => value === null ? nil : text(value);
const fail = (code: string, message: string): never => { throw new AgentDataCatalogFailure(code, message, 'query'); };
function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  if (value?.kind !== 'object') return undefined;
  for (let at = value.entries.length - 1; at >= 0; at--) if (value.entries[at]!.key === key) return value.entries[at]!.value;
  return undefined;
}
/** Source service.rs traversal over already-normalized pages, not a public limit API.
 * fetchPage transfers ownership of a NEW immutable complete page DTO each call;
 * the private projector guarantees this just as the Rust backend returns owned Value.
 * The caller retains one admitted context/key and owns its eventual disposal.
 */
export async function executeQueryPages(
  initialCursor: string | null,
  fetchPage: (cursor: string | null) => Promise<JsonValue>,
  allPages: boolean,
  limits: { readonly maximumPages: number; readonly maximumBytes: number } = { maximumPages: 4096, maximumBytes: 2097152 },
): Promise<JsonValue> {
  const maximumPages = limits.maximumPages, maximumBytes = limits.maximumBytes;
  if (!Number.isSafeInteger(maximumPages) || maximumPages < 0 || !Number.isSafeInteger(maximumBytes) || maximumBytes < 0) throw Error('invalid_internal_query_limits');
  const budget = Math.max(0, maximumBytes - 16384), pages: JsonValue[] = [], seen = new Set<string>();
  if (initialCursor !== null) seen.add(initialCursor);
  let cursor = initialCursor, bytes = 0, complete = true, continuation: string | null = null, reason: string | null = null;
  while (true) {
    if (allPages && pages.length >= maximumPages) { complete = false; continuation = cursor; reason = 'maximum_pages'; break; }
    const requestedCursor = cursor;
    // Backend failures propagate even after an earlier accepted page.
    const response = await fetchPage(requestedCursor);
    let pageBytes = 0;
    try { await losslessJson.writeCanonical(response, { async write(chunk) { pageBytes += chunk.length; } }, pause); }
    catch { return fail('healthmd_encoding_failed', 'The Health.md response could not be encoded.'); }
    if (bytes + pageBytes > budget) {
      if (!allPages || pages.length === 0) return fail('healthmd_response_too_large', 'The response exceeded the bounded MCP aggregate limit.');
      complete = false; continuation = requestedCursor; reason = 'maximum_aggregate_bytes'; break;
    }
    bytes += pageBytes;
    const next = field(response, 'next_cursor');
    const nextCursor = next?.kind === 'string' ? next.value : null;
    pages.push(response);
    if (!allPages || nextCursor === null) break;
    // Source checks cycles only AFTER accepting the page within its byte budget.
    if (seen.has(nextCursor)) return fail('healthmd_protocol_error', 'The Health.md source returned an invalid pagination cursor cycle.');
    seen.add(nextCursor); cursor = nextCursor;
  }
  if (!allPages) {
    if (pages.length === 0) return fail('healthmd_protocol_error', 'The Health.md source returned no query page.');
    return pages[0]!;
  }
  let itemCount = 0, factCount = 0;
  for (const page of pages) {
    const items = field(page, 'items'), facts = field(field(page, 'packet'), 'facts');
    if (items?.kind === 'array') itemCount += items.items.length;
    if (facts?.kind === 'array') factCount += facts.items.length;
  }
  return object({ schema: text('healthmd.mcp_query_pages'), schema_version: number(1), pages: { kind: 'array', items: pages },
    receipt: object({ page_count: number(pages.length), item_count: number(itemCount), packet_fact_count: number(factCount),
      traversal_complete: { kind: 'boolean', value: complete }, next_cursor: optionalText(continuation), limit_reason: optionalText(reason) }) });
}

/** Existing traversal interface retains its all_pages=true source behavior. */
export async function collectQueryPages(
  initialCursor: string | null,
  fetchPage: (cursor: string | null) => Promise<JsonValue>,
  limits: { readonly maximumPages: number; readonly maximumBytes: number } = { maximumPages: 4096, maximumBytes: 2097152 },
): Promise<JsonValue> {
  return executeQueryPages(initialCursor, fetchPage, true, limits);
}
