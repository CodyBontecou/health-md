import type { JsonValue } from '../../encoding/types.js';
import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import { encodeBase64UrlNoPad } from '../../encoding/base64-url.js';
import { AgentDataCatalogFailure, openAgentDataGrant, allowsFullArtifacts, nativeObject, nativeArray, scalar, nullableScalar, nativeFailure, indexFailure } from './agent-data.js';
import { readVerifiedPayload } from './records.js';
import type { NativeAgentDataArtifactsPort, AgentDataArtifactsContext } from '../agent-data-artifacts.types.js';
import type { Grant } from './agent-data.js';
import type { NativeAgentDataBacking, AgentDataCatalogPage, AgentDataCatalogPageResult } from '../agent-data-catalog.types.js';
const pause = async (): Promise<void> => {};
const nil: JsonValue = { kind: 'null' };
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: bigint | number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const object = (values: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
const fail = (code: string, message: string): never => { throw new AgentDataCatalogFailure(code, message, 'query'); };
interface Artifact {
  id: string; count: bigint; media: string; physical: string; capture: string; records: bigint;
  schemas: { schema: string; version: bigint | null }[]; levels: string[]; capability: unknown;
}
interface Snapshot { revision: string; artifacts: Artifact[]; }
function signed(value: unknown): bigint {
  const parsed = exactScalars.parseI64(scalar(value));
  if (parsed === undefined) throw Error('shape');
  return parsed;
}
async function load(port: NativeAgentDataArtifactsPort, phase: 'open' | 'query', backing: NativeAgentDataBacking = 'database'): Promise<Snapshot> {
  let raw: unknown;
  try { raw = await port.loadArtifactsSnapshot(); } catch { return indexFailure(phase); }
  const message = nativeFailure(raw);
  if (message !== undefined && phase === 'open') throw new AgentDataCatalogFailure('open', message, phase);
  try {
    const f = nativeObject(raw, ['status', 'schema', 'schemaVersion', 'backing', 'indexRevision', 'artifacts']);
    if (f.status !== 'success' || f.schema !== 'healthmd.native_agent_data_artifacts_snapshot' || f.schemaVersion !== 1 || f.backing !== backing) throw Error('shape');
    const revision = scalar(f.indexRevision);
    const artifacts = nativeArray(f.artifacts).map(raw => {
      const a = nativeObject(raw, ['artifactId', 'byteCountRaw', 'mediaType', 'physicalFormatRaw', 'captureStatus', 'recordCountRaw', 'schemasRaw', 'detailLevelsRaw', 'capability']);
      const count = signed(a.byteCountRaw), records = signed(a.recordCountRaw), physical = scalar(a.physicalFormatRaw);
      const schemas = nativeArray(a.schemasRaw).map(raw => {
        const s = nativeObject(raw, ['schema', 'schemaVersionRaw']), version = nullableScalar(s.schemaVersionRaw);
        const v = version === null ? null : signed(version);
        return { schema: scalar(s.schema), version: v !== null && v < 0n ? null : v };
      });
      const levels = new Set<string>(nativeArray(a.detailLevelsRaw).map(scalar).filter(level => level === 'common' || level === 'lossless'));
      if (a.capability === null || typeof a.capability !== 'object') throw Error('shape');
      return { id: scalar(a.artifactId), count: count < 0n ? 0n : count, media: scalar(a.mediaType), physical: physical === 'ndjson' ? 'ndjson' : 'json', capture: scalar(a.captureStatus), records: records < 0n ? 0n : records,
        schemas, levels: ['common', 'lossless'].filter(level => levels.has(level)), capability: a.capability };
    });
    return { revision, artifacts };
  } catch { return indexFailure(phase); }
}
function pageCopy(page: AgentDataCatalogPage): AgentDataCatalogPage {
  try {
    const p = nativeObject(page, ['maxItems', 'maxBytes', 'offset']);
    if (typeof p.maxItems !== 'number' || !Number.isInteger(p.maxItems) || p.maxItems < 1 || p.maxItems > 1000 || typeof p.maxBytes !== 'number' || !Number.isInteger(p.maxBytes) || p.maxBytes < 1 || p.maxBytes > 1048576 || typeof p.offset !== 'bigint' || p.offset < 0n || p.offset > 18446744073709551615n) throw Error('shape');
    return { maxItems: p.maxItems, maxBytes: p.maxBytes, offset: p.offset };
  } catch { return fail('query_arguments', 'invalid agent data page bounds'); }
}
function metadata(a: Artifact): JsonValue {
  return object({ type: text('artifact'), artifact_id: text(a.id), byte_count: number(a.count), media_type: text(a.media), physical_format: text(a.physical),
    schemas: { kind: 'array', items: a.schemas.map(s => object({ schema: text(s.schema), schema_version: s.version === null ? nil : number(s.version) })) },
    capture_status: text(a.capture), detail_levels: { kind: 'array', items: a.levels.map(text) }, record_count: number(a.records) });
}
/** Metadata projection uses exactly the already-admitted current snapshot. */
export async function artifactsFromSnapshot(grant: Grant, current: Snapshot, p: AgentDataCatalogPage): Promise<AgentDataCatalogPageResult> {
  const values = allowsFullArtifacts(grant) ? current.artifacts : [];
  if (p.offset > BigInt(values.length)) return fail('healthmd_agent_cursor_invalid', 'The Agent Data cursor is invalid.');
  const items: JsonValue[] = []; let total = 0;
  for (let at = Number(p.offset); at < values.length && items.length < p.maxItems; at++) {
    const item = metadata(values[at]!); let size = 0;
    await losslessJson.writeCanonical(item, { async write(bytes) { size += bytes.length; } }, pause);
    if (size > p.maxBytes) return fail('healthmd_agent_page_too_small', 'The requested Agent Data page is too small for one catalog item.');
    if (items.length && total + size > p.maxBytes) break;
    items.push(item); total += size;
  }
  const next = p.offset + BigInt(items.length);
  return { indexRevision: current.revision, items, nextOffset: next < BigInt(values.length) ? next : null };
}
/** Reads raw bytes using the exact admitted snapshot and generation-bound capability. */
export async function artifactReadFromSnapshot(port: NativeAgentDataArtifactsPort, grant: Grant, current: Snapshot, p: { readonly maxBytes: number; readonly offset: bigint }, id: string): Promise<AgentDataCatalogPageResult> {
  if (!allowsFullArtifacts(grant)) return fail('healthmd_agent_bulk_download_denied', 'The configured Agent Data grant does not permit whole-artifact downloads.');
  const artifact = current.artifacts.find(a => a.id === id);
  if (!artifact) return fail('healthmd_agent_artifact_unavailable', 'The requested Agent Data artifact is unavailable.');
  if (p.maxBytes <= 2048) return fail('healthmd_agent_page_too_small', 'The requested Agent Data page is too small for a data chunk.');
  const bytes = await readVerifiedPayload(port, { count: artifact.count, capability: artifact.capability });
  if (p.offset > BigInt(bytes.length)) return fail('healthmd_agent_cursor_invalid', 'The Agent Data cursor is invalid.');
  const maximum = Math.max(1, Math.floor((p.maxBytes - 2048) / 4) * 3), start = Number(p.offset), end = Math.min(bytes.length, start + maximum);
  const chunk = bytes.subarray(start, end), complete = end === bytes.length;
  return { indexRevision: current.revision, items: [object({ type: text('artifact_chunk'), artifact_id: text(artifact.id), offset: number(p.offset), byte_count: number(chunk.length), total_byte_count: number(bytes.length),
    media_type: text(artifact.media), encoding: text('base64'), data: text(encodeBase64UrlNoPad(chunk)), complete: { kind: 'boolean', value: complete }, sha256: text(artifact.id) })], nextOffset: complete ? null : BigInt(end) };
}
export async function openAgentDataArtifacts(port: NativeAgentDataArtifactsPort): Promise<AgentDataArtifactsContext> {
  const grant = await openAgentDataGrant(port);
  await load(port, 'open');
  return {
    async artifacts(page) {
      const p = pageCopy(page), current = await load(port, 'query');
      return artifactsFromSnapshot(grant, current, p);
    },
    async artifactRead(page, artifactId) {
      const p = pageCopy(page); let id: string;
      try { id = scalar(artifactId); if (!/^[0-9a-f]{64}$/.test(id)) throw Error('shape'); }
      catch { return fail('query_arguments', 'invalid agent data artifact identifier'); }
      const current = await load(port, 'query');
      return artifactReadFromSnapshot(port, grant, current, p, id);
    },
  };
}

export { load as loadArtifactsSnapshot };
export type { Snapshot as ArtifactsSnapshot };
