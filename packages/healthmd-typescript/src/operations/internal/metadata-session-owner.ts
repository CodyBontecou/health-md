import type { NativeAgentDataBacking } from '../agent-data-catalog.types.js';
import type { JsonValue } from '../../encoding/types.js';
import type { NativeValueSha256Port } from '../agent-data-record-read.types.js';
import type { AgentDataCatalogCursorPage, AgentDataQueryCheckpoint, NativeCursorMacPort } from '../agent-data-cursor.types.js';
import type { AgentDataMetadataSession, NativeAgentDataMetadataPort } from '../agent-data-metadata-session.types.js';
import { AgentDataCatalogFailure, openAgentDataGrant, loadCatalogSnapshot, catalogFromSnapshot } from './agent-data.js';
import { loadArtifactsSnapshot, artifactsFromSnapshot } from './artifacts.js';
import { copyCursorPage, openAgentDataCursorCodec } from './agent-data-cursor-codec.js';
import { valueDigest } from './value-digest.js';
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const object = (values: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
function fingerprintRequest(operation: 'catalog' | 'artifacts', page: AgentDataCatalogCursorPage): JsonValue {
  return object({ schema: text('healthmd.agent_data_query'), schema_version: number(1), operation: object({ type: text(operation) }),
    page: object({ max_items: number(page.maxItems), max_bytes: number(page.maxBytes), cursor: { kind: 'null' } }) });
}
/** One admitted grant and native MAC lifetime shared by two metadata operations. */
export async function openMetadataSessionOwner(source: NativeAgentDataMetadataPort, sha: NativeValueSha256Port, mac: NativeCursorMacPort, backing: NativeAgentDataBacking = 'database') {
  if (backing !== 'database' && backing !== 'directory' && backing !== 'object_store') {
    throw new AgentDataCatalogFailure('open', 'the configured Agent Data backing is invalid', 'open');
  }
  const grant = await openAgentDataGrant(source);
  await loadCatalogSnapshot(source, 'open', backing);
  const codec = await openAgentDataCursorCodec(mac);
  // The native owner admits one snapshot generation at a time. Hold it through
  // payload reads and cursor work, including when a caller overlaps operations.
  let tail = Promise.resolve();
  function withSnapshot<T>(operation: () => Promise<T>, checkpoint?: AgentDataQueryCheckpoint): Promise<T> {
    codec.live();
    const result = tail.then(() => {
      checkpoint?.();
      codec.live();
      return operation();
    });
    tail = result.then(() => undefined, () => undefined);
    return result;
  }
  const context: AgentDataMetadataSession = {
    async catalog(page, checkpoint) {
      const owned = copyCursorPage(page);
      return withSnapshot(async () => {
        const current = await loadCatalogSnapshot(source, 'query', backing); codec.live();
        checkpoint?.();
        const fingerprint = await valueDigest(fingerprintRequest('catalog', owned), sha); codec.live();
        checkpoint?.();
        const offset = owned.cursor === null ? 0n : await codec.decode(owned.cursor, current.revision, fingerprint);
        const result = await catalogFromSnapshot(grant, current, { maxItems: owned.maxItems, maxBytes: owned.maxBytes, offset }); codec.live();
        checkpoint?.();
        const nextCursor = result.nextOffset === null ? null : await codec.encode(result.nextOffset, current.revision, fingerprint);
        return { ...result, nextCursor };
      }, checkpoint);
    },
    async artifacts(page, checkpoint) {
      const owned = copyCursorPage(page);
      return withSnapshot(async () => {
        const current = await loadArtifactsSnapshot(source, 'query', backing); codec.live();
        checkpoint?.();
        const fingerprint = await valueDigest(fingerprintRequest('artifacts', owned), sha); codec.live();
        checkpoint?.();
        const offset = owned.cursor === null ? 0n : await codec.decode(owned.cursor, current.revision, fingerprint);
        const result = await artifactsFromSnapshot(grant, current, { maxItems: owned.maxItems, maxBytes: owned.maxBytes, offset }); codec.live();
        checkpoint?.();
        const nextCursor = result.nextOffset === null ? null : await codec.encode(result.nextOffset, current.revision, fingerprint);
        return { ...result, nextCursor };
      }, checkpoint);
    },
    close: () => codec.close(),
  };
  return { grant, codec, context, withSnapshot };
}
