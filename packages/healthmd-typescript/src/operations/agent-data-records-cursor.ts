import type { JsonValue } from '../encoding/types.js';
import type { NativeAgentDataRecordsPort } from './agent-data-records.types.js';
import type { NativeValueSha256Port } from './agent-data-record-read.types.js';
import type { AgentDataCatalogCursorPage, NativeCursorMacPort } from './agent-data-cursor.types.js';
import type { AgentDataAllCommonRecordsCursorContext } from './agent-data-records-cursor.types.js';
import { openAgentDataGrant } from './internal/agent-data.js';
import { copyRecordsQuery, loadRecordsSnapshot, recordsFromSnapshot } from './internal/records.js';
import { copyCursorPage, openAgentDataCursorCodec } from './internal/agent-data-cursor-codec.js';
import { valueDigest } from './internal/value-digest.js';
const str = (value: string): JsonValue => ({ kind: 'string', value });
const num = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const obj = (values: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
function commonQuery(): JsonValue {
  return obj({ metrics: obj({ type: str('all_available') }), detail_level: str('common') });
}
function fingerprintRequest(page: AgentDataCatalogCursorPage): JsonValue {
  const all = (): JsonValue => obj({ type: str('all_available') });
  // Serialize the normalized public typed query, never the private null-based Scope.
  return obj({ schema: str('healthmd.agent_data_query'), schema_version: num(1),
    operation: obj({ type: str('records'), metrics: all(), sources: all(), dates: all(), times: all(), detail_level: str('common') }),
    page: obj({ max_items: num(page.maxItems), max_bytes: num(page.maxBytes), cursor: { kind: 'null' } }) });
}
/** First records cursor slice: all available selectors and common detail only. */
export async function openAgentDataAllCommonRecordsCursor(source: NativeAgentDataRecordsPort, sha: NativeValueSha256Port, mac: NativeCursorMacPort): Promise<AgentDataAllCommonRecordsCursorContext> {
  const grant = await openAgentDataGrant(source);
  await loadRecordsSnapshot(source, 'open');
  const codec = await openAgentDataCursorCodec(mac);
  return {
    async records(page) {
      const owned = copyCursorPage(page), scope = copyRecordsQuery(commonQuery()); codec.live();
      const current = await loadRecordsSnapshot(source, 'query'); codec.live();
      const fingerprint = await valueDigest(fingerprintRequest(owned), sha); codec.live();
      const offset = owned.cursor === null ? 0n : await codec.decode(owned.cursor, current.revision, fingerprint);
      const result = await recordsFromSnapshot(source, grant, current, { maxItems: owned.maxItems, maxBytes: owned.maxBytes, offset }, scope); codec.live();
      const nextCursor = result.nextOffset === null ? null : await codec.encode(result.nextOffset, current.revision, fingerprint);
      return { ...result, nextCursor };
    },
    close: () => codec.close(),
  };
}
