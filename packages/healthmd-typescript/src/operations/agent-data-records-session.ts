import type { JsonValue } from '../encoding/types.js';
import type { NativeValueSha256Port } from './agent-data-record-read.types.js';
import type { NativeCursorMacPort, AgentDataCatalogCursorPage } from './agent-data-cursor.types.js';
import type { AgentDataRecordsSession, NativeAgentDataRecordsSessionPort } from './agent-data-records-session.types.js';
import { AgentDataCatalogFailure } from './internal/agent-data.js';
import { openMetadataSessionOwner } from './internal/metadata-session-owner.js';
import { copyCursorPage } from './internal/agent-data-cursor-codec.js';
import { copyRecordsInvocation, loadRecordsSnapshot, recordsFromSnapshot } from './internal/records.js';
import { valueDigest } from './internal/value-digest.js';
const number = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const object = (values: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
function fingerprintRequest(operation: JsonValue, page: AgentDataCatalogCursorPage): JsonValue {
  return object({ schema: { kind: 'string', value: 'healthmd.agent_data_query' }, schema_version: number(1), operation,
    page: object({ max_items: number(page.maxItems), max_bytes: number(page.maxBytes), cursor: { kind: 'null' } }) });
}
/** Catalog, artifact metadata and records use one retained grant and native key. */
export async function openAgentDataRecordsSession(source: NativeAgentDataRecordsSessionPort, sha: NativeValueSha256Port, mac: NativeCursorMacPort): Promise<AgentDataRecordsSession> {
  const { grant, codec, context } = await openMetadataSessionOwner(source, sha, mac);
  return {
    ...context,
    async records(page, query) {
      const owned = copyCursorPage(page);
      let invocation: ReturnType<typeof copyRecordsInvocation>;
      try { invocation = copyRecordsInvocation(query); }
      catch { throw new AgentDataCatalogFailure('query_arguments', 'invalid agent data records query', 'query'); }
      codec.live();
      const current = await loadRecordsSnapshot(source, 'query'); codec.live();
      const fingerprint = await valueDigest(fingerprintRequest(invocation.operation, owned), sha); codec.live();
      const offset = owned.cursor === null ? 0n : await codec.decode(owned.cursor, current.revision, fingerprint);
      const result = await recordsFromSnapshot(source, grant, current, { maxItems: owned.maxItems, maxBytes: owned.maxBytes, offset }, invocation.scope); codec.live();
      const nextCursor = result.nextOffset === null ? null : await codec.encode(result.nextOffset, current.revision, fingerprint);
      return { ...result, nextCursor };
    },
  };
}
