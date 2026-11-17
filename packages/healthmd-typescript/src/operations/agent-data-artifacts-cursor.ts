import type { JsonValue } from '../encoding/types.js';
import type { NativeAgentDataArtifactsPort } from './agent-data-artifacts.types.js';
import type { NativeValueSha256Port } from './agent-data-record-read.types.js';
import type { AgentDataCatalogCursorPage, NativeCursorMacPort } from './agent-data-cursor.types.js';
import type { AgentDataArtifactsCursorContext } from './agent-data-artifacts-cursor.types.js';
import { openAgentDataGrant } from './internal/agent-data.js';
import { loadArtifactsSnapshot, artifactsFromSnapshot } from './internal/artifacts.js';
import { copyCursorPage, openAgentDataCursorCodec } from './internal/agent-data-cursor-codec.js';
import { valueDigest } from './internal/value-digest.js';
const str = (value: string): JsonValue => ({ kind: 'string', value });
const num = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const obj = (values: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
function fingerprintRequest(page: AgentDataCatalogCursorPage): JsonValue {
  return obj({ schema: str('healthmd.agent_data_query'), schema_version: num(1), operation: obj({ type: str('artifacts') }),
    page: obj({ max_items: num(page.maxItems), max_bytes: num(page.maxBytes), cursor: { kind: 'null' } }) });
}
/** Lists metadata under the retained grant using one current snapshot per query. */
export async function openAgentDataArtifactsCursor(source: NativeAgentDataArtifactsPort, sha: NativeValueSha256Port, mac: NativeCursorMacPort): Promise<AgentDataArtifactsCursorContext> {
  const grant = await openAgentDataGrant(source);
  await loadArtifactsSnapshot(source, 'open');
  const codec = await openAgentDataCursorCodec(mac);
  return {
    async artifacts(page) {
      const owned = copyCursorPage(page); codec.live();
      const current = await loadArtifactsSnapshot(source, 'query'); codec.live();
      const fingerprint = await valueDigest(fingerprintRequest(owned), sha); codec.live();
      const offset = owned.cursor === null ? 0n : await codec.decode(owned.cursor, current.revision, fingerprint);
      const result = await artifactsFromSnapshot(grant, current, { maxItems: owned.maxItems, maxBytes: owned.maxBytes, offset }); codec.live();
      const nextCursor = result.nextOffset === null ? null : await codec.encode(result.nextOffset, current.revision, fingerprint);
      return { ...result, nextCursor };
    },
    close: () => codec.close(),
  };
}
