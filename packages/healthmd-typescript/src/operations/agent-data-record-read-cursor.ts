import type { JsonValue } from '../encoding/types.js';
import type { NativeAgentDataRecordsPort } from './agent-data-records.types.js';
import type { NativeValueSha256Port } from './agent-data-record-read.types.js';
import type { NativeCursorMacPort, AgentDataCatalogCursorPage } from './agent-data-cursor.types.js';
import type { AgentDataRecordReadCursorContext } from './agent-data-record-read-cursor.types.js';
import { AgentDataCatalogFailure, openAgentDataGrant } from './internal/agent-data.js';
import { loadRecordsSnapshot } from './internal/records.js';
import { copyCursorPage, openAgentDataCursorCodec } from './internal/agent-data-cursor-codec.js';
import { valueDigest } from './internal/value-digest.js';
import { recordReadFromSnapshot } from './internal/record-read.js';
const str = (value: string): JsonValue => ({ kind: 'string', value });
const num = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const obj = (values: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
function fingerprintRequest(page: AgentDataCatalogCursorPage, id: string): JsonValue {
  return obj({ schema: str('healthmd.agent_data_query'), schema_version: num(1), operation: obj({ type: str('record_read'), record_id: str(id) }),
    page: obj({ max_items: num(page.maxItems), max_bytes: num(page.maxBytes), cursor: { kind: 'null' } }) });
}
/** Cursor admission and source projection share one current snapshot per request. */
export async function openAgentDataRecordReadCursor(source: NativeAgentDataRecordsPort, sha: NativeValueSha256Port, mac: NativeCursorMacPort): Promise<AgentDataRecordReadCursorContext> {
  const grant = await openAgentDataGrant(source);
  await loadRecordsSnapshot(source, 'open');
  const codec = await openAgentDataCursorCodec(mac);
  return {
    async recordRead(page, recordId) {
      let owned: AgentDataCatalogCursorPage, id: string;
      try {
        owned = copyCursorPage(page);
        if (typeof recordId !== 'string' || !/^[0-9a-f]{64}$/.test(recordId)) throw Error();
        id = recordId;
      } catch { throw new AgentDataCatalogFailure('query_arguments', 'invalid agent data record read query', 'query'); }
      codec.live();
      const current = await loadRecordsSnapshot(source, 'query'); codec.live();
      const fingerprint = await valueDigest(fingerprintRequest(owned, id), sha); codec.live();
      const offset = owned.cursor === null ? 0n : await codec.decode(owned.cursor, current.revision, fingerprint);
      const result = await recordReadFromSnapshot(source, sha, grant, current, { maxBytes: owned.maxBytes, offset }, id); codec.live();
      const nextCursor = result.nextOffset === null ? null : await codec.encode(result.nextOffset, current.revision, fingerprint);
      return { ...result, nextCursor };
    },
    close: () => codec.close(),
  };
}
