import { parseAgentDataStoredInstant } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { directQueryMaximumPageBytes, directQueryMaximumPageItems } from './direct-cli-hello.js';

const controlBytes = 2 * 1_048_576;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const utcSecond = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-6]\dZ$/;

interface QueryPeer {
  readonly platform: string;
  readonly protocolVersions: readonly number[];
  readonly query?: {
    readonly schemaVersions: readonly number[];
    readonly operations: readonly string[];
    readonly detailLevels: readonly string[];
    readonly maximumPageItems: number;
    readonly maximumPageBytes: number;
    readonly supportsEvidenceValues: boolean;
  } | null;
}

interface QueryRequest {
  readonly requestId: string;
  readonly createdAt: string;
  readonly detailLevel: 'summary' | 'lossless';
  /** Query JSON after CLI normalization. The wire envelope is added here. */
  readonly query: Uint8Array;
}

function object(value: JsonValue | undefined) {
  return value?.kind === 'object' ? new Map(value.entries.map(entry => [entry.key, entry.value])) : undefined;
}

function text(value: JsonValue | undefined) {
  return value?.kind === 'string' ? value.value : undefined;
}

function count(value: JsonValue | undefined) {
  return value?.kind === 'number' ? exactScalars.parseU64(value.lexeme) : undefined;
}

function supportedLimit(value: number) {
  return Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
}

const string = (value: string): JsonValue => ({ kind: 'string', value });
const integer = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const record = (fields: Iterable<readonly [string, JsonValue]>): JsonValue => ({
  kind: 'object', entries: Array.from(fields, ([key, value]) => ({ key, value })),
});

/** Prepare one canonical v3 control message using an already-authenticated peer projection. */
export async function prepareDirectV3QueryRequest(
  input: QueryRequest, peer: QueryPeer, yieldToHost: () => Promise<void>,
): Promise<{ readonly wire: Uint8Array; readonly maximumItems: number; readonly maximumBytes: number } | undefined> {
  const { requestId, createdAt, detailLevel, query } = input;
  const capabilities = peer.query;
  if (peer.platform !== 'ios' || !peer.protocolVersions.includes(3) || !capabilities ||
      !capabilities.schemaVersions.includes(1) || !capabilities.detailLevels.includes(detailLevel) ||
      !supportedLimit(capabilities.maximumPageItems) || !supportedLimit(capabilities.maximumPageBytes) ||
      !uuid.test(requestId) || requestId.length !== 36 || createdAt.length !== 20 || !utcSecond.test(createdAt) ||
      !parseAgentDataStoredInstant(createdAt) || (detailLevel !== 'summary' && detailLevel !== 'lossless') ||
      query.length > controlBytes) return;

  const operations = new Set(capabilities.operations);
  const { supportsEvidenceValues, maximumPageItems, maximumPageBytes } = capabilities;
  const parsed = await losslessJson.parse(new Uint8Array(query), { maximumBytes: controlBytes, yieldToHost });
  if (!parsed.ok) return;
  const fields = object(parsed.value);
  if (!fields || text(fields.get('schema')) !== 'healthmd.query_request' || count(fields.get('schema_version')) !== 1n) return;
  const operation = text(object(fields.get('operation'))?.get('type'));
  if (operation === undefined || !operations.has(operation) ||
      (operation === 'source_record_listing' && (detailLevel !== 'lossless' || !supportsEvidenceValues))) return;
  const page = object(fields.get('page'));
  const items = count(page?.get('max_items'));
  const bytes = count(page?.get('max_bytes'));
  if (!page || items === undefined || items === 0n || bytes === undefined || bytes === 0n) return;
  const maximumItems = Math.min(Number(items), maximumPageItems, directQueryMaximumPageItems);
  const maximumBytes = Math.min(Number(bytes), maximumPageBytes, directQueryMaximumPageBytes);
  page.set('max_items', integer(maximumItems));
  page.set('max_bytes', integer(maximumBytes));
  fields.set('page', record(page));

  const envelope = record([['queryRequest', record([['_0', record([
    ['protocolVersion', integer(3)],
    ['requestID', string(requestId.toUpperCase())],
    ['createdAt', string(createdAt)],
    ['detailLevel', string(detailLevel)],
    ['query', record(fields)],
  ])]])]]);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const tooLarge = Error();
  try {
    await losslessJson.writeCanonical(envelope, {
      async write(chunk) {
        size += chunk.length;
        if (size > controlBytes) throw tooLarge;
        chunks.push(chunk);
      },
    }, yieldToHost);
  } catch (error) {
    if (error === tooLarge) return;
    throw error;
  }
  const wire = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    wire.set(chunk, offset);
    offset += chunk.length;
  }
  return { wire, maximumItems, maximumBytes };
}
