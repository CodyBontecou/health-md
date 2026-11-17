import type { JsonValue } from '../encoding/types.js';
import type { NativeAgentDataArtifactsPort } from './agent-data-artifacts.types.js';
import type { NativeValueSha256Port } from './agent-data-record-read.types.js';
import type { NativeCursorMacPort, AgentDataCatalogCursorPage } from './agent-data-cursor.types.js';
import type { AgentDataArtifactReadCursorContext } from './agent-data-artifact-read-cursor.types.js';
import { AgentDataCatalogFailure, openAgentDataGrant } from './internal/agent-data.js';
import { loadArtifactsSnapshot, artifactReadFromSnapshot } from './internal/artifacts.js';
import { copyCursorPage, openAgentDataCursorCodec } from './internal/agent-data-cursor-codec.js';
import { valueDigest } from './internal/value-digest.js';
const str = (value: string): JsonValue => ({ kind: 'string', value });
const num = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const obj = (values: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
function fingerprintRequest(page: AgentDataCatalogCursorPage, id: string): JsonValue {
  return obj({ schema: str('healthmd.agent_data_query'), schema_version: num(1), operation: obj({ type: str('artifact_read'), artifact_id: str(id) }),
    page: obj({ max_items: num(page.maxItems), max_bytes: num(page.maxBytes), cursor: { kind: 'null' } }) });
}
/** Cursor admission and full native raw-artifact verification use the same snapshot. */
export async function openAgentDataArtifactReadCursor(source: NativeAgentDataArtifactsPort, sha: NativeValueSha256Port, mac: NativeCursorMacPort): Promise<AgentDataArtifactReadCursorContext> {
  const grant = await openAgentDataGrant(source);
  await loadArtifactsSnapshot(source, 'open');
  const codec = await openAgentDataCursorCodec(mac);
  return {
    async artifactRead(page, artifactId) {
      const owned = copyCursorPage(page);
      if (typeof artifactId !== 'string' || !/^[0-9a-f]{64}$/.test(artifactId)) throw new AgentDataCatalogFailure('query_arguments', 'invalid agent data artifact identifier', 'query');
      const id = artifactId; codec.live();
      const current = await loadArtifactsSnapshot(source, 'query'); codec.live();
      const fingerprint = await valueDigest(fingerprintRequest(owned, id), sha); codec.live();
      const offset = owned.cursor === null ? 0n : await codec.decode(owned.cursor, current.revision, fingerprint);
      const result = await artifactReadFromSnapshot(source, grant, current, { maxBytes: owned.maxBytes, offset }, id); codec.live();
      const nextCursor = result.nextOffset === null ? null : await codec.encode(result.nextOffset, current.revision, fingerprint);
      return { ...result, nextCursor };
    },
    close: () => codec.close(),
  };
}
