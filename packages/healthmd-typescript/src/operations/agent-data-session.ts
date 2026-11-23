import type { NativeAgentDataBacking } from './agent-data-catalog.types.js';
import type { JsonValue } from '../encoding/types.js';
import type { NativeValueSha256Port } from './agent-data-record-read.types.js';
import type { NativeCursorMacPort, AgentDataCatalogCursorPage } from './agent-data-cursor.types.js';
import type { NativeAgentDataRecordsSessionPort } from './agent-data-records-session.types.js';
import type { AgentDataSession } from './agent-data-session.types.js';
import { AgentDataCatalogFailure } from './internal/agent-data.js';
import { openRecordsSessionOwner } from './internal/records-session-owner.js';
import { copyCursorPage } from './internal/agent-data-cursor-codec.js';
import { loadRecordsSnapshot } from './internal/records.js';
import { recordReadFromSnapshot } from './internal/record-read.js';
import { loadArtifactsSnapshot, artifactReadFromSnapshot } from './internal/artifacts.js';
import { valueDigest } from './internal/value-digest.js';
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const object = (values: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
function fingerprintRequest(operation: 'record_read' | 'artifact_read', id: string, page: AgentDataCatalogCursorPage): JsonValue {
  return object({ schema: text('healthmd.agent_data_query'), schema_version: number(1), operation: object({ type: text(operation), [operation === 'record_read' ? 'record_id' : 'artifact_id']: text(id) }),
    page: object({ max_items: number(page.maxItems), max_bytes: number(page.maxBytes), cursor: { kind: 'null' } }) });
}
/** Uses the existing native source, hash and MAC ports without adding authority. */
export async function openAgentDataSession(source: NativeAgentDataRecordsSessionPort, sha: NativeValueSha256Port, mac: NativeCursorMacPort, backing: NativeAgentDataBacking = 'database'): Promise<AgentDataSession> {
  const { grant, codec, context, withSnapshot } = await openRecordsSessionOwner(source, sha, mac, backing);
  return {
    ...context,
    async recordRead(page, recordId, checkpoint) {
      let owned: AgentDataCatalogCursorPage, id: string;
      try { owned = copyCursorPage(page); if (typeof recordId !== 'string' || !/^[0-9a-f]{64}$/.test(recordId)) throw Error(); id = recordId; }
      catch { throw new AgentDataCatalogFailure('query_arguments', 'invalid agent data record read query', 'query'); }
      return withSnapshot(async () => {
        const current = await loadRecordsSnapshot(source, 'query', backing); codec.live();
        checkpoint?.();
        const fingerprint = await valueDigest(fingerprintRequest('record_read', id, owned), sha); codec.live();
        checkpoint?.();
        const offset = owned.cursor === null ? 0n : await codec.decode(owned.cursor, current.revision, fingerprint);
        checkpoint?.();
        const result = await recordReadFromSnapshot(source, sha, grant, current, { maxBytes: owned.maxBytes, offset }, id); codec.live();
        checkpoint?.();
        const nextCursor = result.nextOffset === null ? null : await codec.encode(result.nextOffset, current.revision, fingerprint);
        return { ...result, nextCursor };
      }, checkpoint);
    },
    async artifactRead(page, artifactId, checkpoint) {
      const owned = copyCursorPage(page);
      if (typeof artifactId !== 'string' || !/^[0-9a-f]{64}$/.test(artifactId)) throw new AgentDataCatalogFailure('query_arguments', 'invalid agent data artifact identifier', 'query');
      const id = artifactId;
      return withSnapshot(async () => {
        const current = await loadArtifactsSnapshot(source, 'query', backing); codec.live();
        checkpoint?.();
        const fingerprint = await valueDigest(fingerprintRequest('artifact_read', id, owned), sha); codec.live();
        checkpoint?.();
        const offset = owned.cursor === null ? 0n : await codec.decode(owned.cursor, current.revision, fingerprint);
        checkpoint?.();
        const result = await artifactReadFromSnapshot(source, grant, current, { maxBytes: owned.maxBytes, offset }, id); codec.live();
        checkpoint?.();
        const nextCursor = result.nextOffset === null ? null : await codec.encode(result.nextOffset, current.revision, fingerprint);
        return { ...result, nextCursor };
      }, checkpoint);
    },
  };
}
