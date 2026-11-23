import type { NativeAgentDataBacking } from '../agent-data-catalog.types.js';
import type { JsonValue } from '../../encoding/types.js';
import type { NativeValueSha256Port } from '../agent-data-record-read.types.js';
import type { NativeCursorMacPort, AgentDataCatalogCursorPage } from '../agent-data-cursor.types.js';
import type { AgentDataRecordsSession, NativeAgentDataRecordsSessionPort } from '../agent-data-records-session.types.js';
import { AgentDataCatalogFailure } from './agent-data.js';
import { openMetadataSessionOwner } from './metadata-session-owner.js';
import { copyCursorPage } from './agent-data-cursor-codec.js';
import { copyRecordsInvocation, loadRecordsSnapshot, recordsFromSnapshot } from './records.js';
import { valueDigest } from './value-digest.js';
const number = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const object = (values: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
function fingerprintRequest(operation: JsonValue, page: AgentDataCatalogCursorPage): JsonValue {
  return object({ schema: { kind: 'string', value: 'healthmd.agent_data_query' }, schema_version: number(1), operation,
    page: object({ max_items: number(page.maxItems), max_bytes: number(page.maxBytes), cursor: { kind: 'null' } }) });
}
/** Catalog, artifact metadata and records use one retained grant and native key. */
export async function openRecordsSessionOwner(source: NativeAgentDataRecordsSessionPort, sha: NativeValueSha256Port, mac: NativeCursorMacPort, backing: NativeAgentDataBacking = 'database') {
  const { grant, codec, context, withSnapshot } = await openMetadataSessionOwner(source, sha, mac, backing);
  const recordsContext: AgentDataRecordsSession = {
    ...context,
    async records(page, query, checkpoint) {
      const owned = copyCursorPage(page);
      let invocation: ReturnType<typeof copyRecordsInvocation>;
      try { invocation = copyRecordsInvocation(query); }
      catch { throw new AgentDataCatalogFailure('query_arguments', 'invalid agent data records query', 'query'); }
      return withSnapshot(async () => {
        const current = await loadRecordsSnapshot(source, 'query', backing); codec.live();
        checkpoint?.();
        const fingerprint = await valueDigest(fingerprintRequest(invocation.operation, owned), sha); codec.live();
        checkpoint?.();
        const offset = owned.cursor === null ? 0n : await codec.decode(owned.cursor, current.revision, fingerprint);
        const result = await recordsFromSnapshot(source, grant, current, { maxItems: owned.maxItems, maxBytes: owned.maxBytes, offset }, invocation.scope, checkpoint); codec.live();
        checkpoint?.();
        const nextCursor = result.nextOffset === null ? null : await codec.encode(result.nextOffset, current.revision, fingerprint);
        return { ...result, nextCursor };
      }, checkpoint);
    },
  };
  return { grant, codec, context: recordsContext, withSnapshot };
}
