import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';

type Fields = ReadonlyMap<string, JsonValue>;
type Check = (value: JsonValue) => boolean;
const malformed = Object.freeze({ status: 'malformed' as const });
const maximumControlBytes = 2 * 1_048_576;
const hyphenatedId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const compactId = /^[0-9a-f]{32}$/i;

function uuid(value: string) {
  if (value.length === 32 && compactId.test(value)) return value.toLowerCase();
  if (value.length === 38 && value.startsWith('{') && value.endsWith('}')) value = value.slice(1, -1);
  else if (value.length === 45 && value.startsWith('urn:uuid:')) value = value.slice(9);
  return value.length === 36 && hyphenatedId.test(value) ? value.replaceAll('-', '').toLowerCase() : undefined;
}

function fields(value: JsonValue | undefined): Fields | undefined {
  return value?.kind === 'object' ? new Map(value.entries.map(({ key, value }) => [key, value])) : undefined;
}

function shape(value: JsonValue | undefined, required: readonly string[], optional: readonly string[] = []) {
  const object = fields(value);
  if (!object || !required.every(key => object.has(key))) return;
  for (const key of object.keys()) if (!required.includes(key) && !optional.includes(key)) return;
  return object;
}

function struct(value: JsonValue | undefined, required: readonly string[]) {
  // Serde also admits the positional form of these structs in declaration order.
  if (value?.kind === 'array') {
    return value.items.length === required.length ?
      new Map(required.map((key, index) => [key, value.items[index]!])) : undefined;
  }
  if (value?.kind !== 'object') return;
  const known = new Map<string, JsonValue>();
  for (const { key, value: field } of value.entries) {
    if (!required.includes(key)) continue;
    if (known.has(key)) return;
    known.set(key, field);
  }
  return known.size === required.length ? known : undefined;
}

const text = (value: JsonValue | undefined) => value?.kind === 'string' ? value.value : undefined;
const nonempty = (value: JsonValue | undefined) => (text(value)?.length ?? 0) > 0;
const count = (value: JsonValue | undefined) => value?.kind === 'number' ? exactScalars.parseU64(value.lexeme) : undefined;
const signed = (value: JsonValue | undefined) => value?.kind === 'number' && exactScalars.parseI64(value.lexeme) !== undefined;
const array = (value: JsonValue | undefined) => value?.kind === 'array' ? value.items : undefined;
const bounded = (value: JsonValue | undefined, maximum: number, check: Check) => {
  const entries = array(value);
  return entries !== undefined && entries.length <= maximum && entries.every(check);
};
const optional = (value: JsonValue | undefined, check: Check) => value === undefined || check(value);
const nullable = (check: Check): Check => value => value.kind === 'null' || check(value);
const object = (value: JsonValue) => value.kind === 'object';
const statuses = new Set([
  'available', 'complete_empty', 'partial', 'failed', 'unsupported', 'skipped', 'cancelled', 'not_requested',
  'legacy_unavailable', 'redacted', 'not_synchronized',
]);
const status = (value: JsonValue | undefined) => statuses.has(text(value) ?? '');
const dateRange: Check = value => {
  const range = shape(value, ['start_date', 'end_date']);
  return range !== undefined && nonempty(range.get('start_date')) && nonempty(range.get('end_date'));
};

function coverage(value: JsonValue | undefined) {
  const row = shape(value, ['status', 'days_considered', 'days_with_values', 'missing'],
    ['requested_range', 'available_range', 'missing_interval_count', 'missing_truncated']);
  if (!row) return false;
  const days = count(row.get('days_considered')), withValues = count(row.get('days_with_values'));
  return days !== undefined && withValues !== undefined && withValues <= days && status(row.get('status')) &&
    bounded(row.get('missing'), 64, interval => {
      const entry = shape(interval, ['range', 'status'], ['reason']);
      return entry !== undefined && dateRange(entry.get('range')!) && status(entry.get('status')) &&
        optional(entry.get('reason'), value => value.kind === 'string');
    }) &&
    optional(row.get('requested_range'), nullable(dateRange)) && optional(row.get('available_range'), nullable(dateRange)) &&
    optional(row.get('missing_interval_count'), value => count(value) !== undefined) &&
    optional(row.get('missing_truncated'), value => value.kind === 'boolean');
}

function source(value: JsonValue) {
  const row = shape(value, ['schema', 'schema_version', 'digest']);
  const digest = text(row?.get('digest'));
  return row !== undefined && nonempty(row.get('schema')) && count(row.get('schema_version')) !== undefined &&
    digest?.length === 64 && /^[a-f0-9]+$/i.test(digest);
}

function utf8Length(value: string | undefined, maximum: number) {
  return value !== undefined && value.length > 0 && value.length <= maximum &&
    (exactScalars.encodeUtf8(value)?.length ?? Infinity) <= maximum;
}

function limitation(value: JsonValue) {
  const row = shape(value, ['code', 'message']);
  return utf8Length(text(row?.get('code')), 128) && utf8Length(text(row?.get('message')), 512);
}

const locatorFields = new Map([
  ['summary_key', 'key'], ['canonical_uuid', 'uuid'], ['external_identity', 'identifier'],
  ['query_manifest', 'identifier'], ['partial_failure', 'identifier'], ['warning', 'code'],
]);

function evidence(value: JsonValue) {
  const row = shape(value, ['evidence_id', 'locator', 'source', 'source_id'], ['provider_id']);
  if (!row || !nonempty(row.get('evidence_id')) || !nonempty(row.get('source_id')) ||
      !optional(row.get('provider_id'), nonempty) || !source(row.get('source')!)) return false;
  const locator = row.get('locator');
  const detail = locatorFields.get(text(fields(locator)?.get('type')) ?? '');
  const descriptor = detail === undefined ? undefined : shape(locator, ['type', 'owner_date', detail]);
  return descriptor !== undefined && nonempty(descriptor.get('owner_date')) && nonempty(descriptor.get(detail!));
}

function typedValue(value: JsonValue, depth = 0): boolean {
  if (depth > 64) return false;
  const kind = text(fields(value)?.get('type'));
  if (!kind) return false;
  if (kind === 'quantity') {
    const row = shape(value, ['type', 'value', 'unit']);
    return row?.get('value')?.kind === 'number' && nonempty(row.get('unit'));
  }
  if (kind === 'duration') return shape(value, ['type', 'seconds'])?.get('seconds')?.kind === 'number';
  if (kind === 'category') {
    const row = shape(value, ['type', 'identifier'], ['display', 'raw_value']);
    return row !== undefined && nonempty(row.get('identifier')) &&
      optional(row.get('display'), value => value.kind === 'string') && optional(row.get('raw_value'), signed);
  }
  const row = shape(value, ['type'], ['value']);
  const content = row?.get('value');
  switch (kind) {
    case 'array': return array(content)?.every(item => typedValue(item, depth + 1)) ?? false;
    case 'count': return signed(content);
    case 'string': case 'timestamp': case 'date': return content?.kind === 'string';
    case 'boolean': return content?.kind === 'boolean';
    default: return row !== undefined;
  }
}

function packetFact(value: JsonValue) {
  const row = shape(value, ['fact_id', 'label', 'value', 'evidence'], ['owner_date']);
  return row !== undefined && nonempty(row.get('fact_id')) && nonempty(row.get('label')) &&
    optional(row.get('owner_date'), value => value.kind === 'string') && typedValue(row.get('value')!) &&
    bounded(row.get('evidence'), Infinity, evidence);
}

function packetMetadata(value: JsonValue) {
  const row = shape(value, ['generated_at', 'producer']);
  return row !== undefined && nonempty(row.get('generated_at')) && nonempty(row.get('producer'));
}

function metric(value: JsonValue) {
  const row = shape(value, ['metric_id', 'display_name', 'owner_date', 'status', 'evidence', 'limitations'], ['value']);
  return row !== undefined && nonempty(row.get('metric_id')) && nonempty(row.get('display_name')) &&
    nonempty(row.get('owner_date')) && status(row.get('status')) && optional(row.get('value'), nullable(typedValue)) &&
    bounded(row.get('evidence'), Infinity, evidence) && bounded(row.get('limitations'), 64, limitation);
}

const itemKinds = new Set(['metric', 'comparison', 'workout', 'sleep_session', 'workout_sleep_alignment', 'evidence']);
function itemDiscriminator(value: JsonValue) {
  const kind = text(fields(value)?.get('type'));
  if (kind === undefined || !itemKinds.has(kind)) return false;
  const payload = shape(value, ['type', kind])?.get(kind);
  return payload !== undefined && (kind === 'metric' ? metric(payload) : object(payload));
}

function packetCount(packet: JsonValue, items: number) {
  if (packet.kind === 'null') return 0;
  const row = shape(packet, ['schema', 'schema_version', 'packet_id', 'kind', 'facts', 'coverage', 'sources',
    'limitations', 'metadata'], ['range']);
  const kind = text(row?.get('kind'));
  if (items !== 0 || !row || text(row.get('schema')) !== 'healthmd.evidence_packet' || count(row.get('schema_version')) !== 1n ||
      !nonempty(row.get('packet_id')) || (kind !== 'daily_wellness' && kind !== 'training' && kind !== 'doctor_visit') ||
      !coverage(row.get('coverage')) || !bounded(row.get('sources'), 64, source) ||
      !bounded(row.get('limitations'), 64, limitation) || !optional(row.get('range'), nullable(dateRange)) ||
      !packetMetadata(row.get('metadata')!)) return;
  const facts = array(row.get('facts'));
  if (facts?.every(packetFact)) return facts.length;
}

function pageCount(response: JsonValue) {
  const page = shape(response, ['schema', 'schema_version', 'items', 'coverage', 'sources', 'evidence', 'limitations'],
    ['packet', 'next_cursor', 'metadata']);
  const items = array(page?.get('items'));
  if (!page || text(page.get('schema')) !== 'healthmd.query_response' || count(page.get('schema_version')) !== 1n ||
      !items || !items.every(itemDiscriminator) || !coverage(page.get('coverage')) || !bounded(page.get('sources'), 64, source) ||
      !bounded(page.get('evidence'), Infinity, evidence) || !bounded(page.get('limitations'), 64, limitation) ||
      !optional(page.get('next_cursor'), nullable(value => value.kind === 'string')) ||
      !optional(page.get('metadata'), nullable(object))) return;
  const packet = page.get('packet');
  if (packet === undefined) return items.length;
  const facts = packetCount(packet, items.length);
  if (facts !== undefined) return facts + items.length;
}

async function canonicalSize(response: JsonValue, maximum: number, yieldToHost: () => Promise<void>) {
  const overflow = Error();
  let bytes = 0;
  try {
    await losslessJson.writeCanonical(response, { async write(chunk) {
      bytes += chunk.length;
      if (bytes > maximum) throw overflow;
    } }, yieldToHost);
    return bytes;
  } catch (error) {
    if (error !== overflow) throw error;
  }
}

/** Check the decrypted envelope and page bounds. Full item admission and request history remain native. */
export async function inspectDirectV3QueryReply(
  input: Uint8Array, requestId: string, maximumItems: number, maximumBytes: number,
  yieldToHost: () => Promise<void>,
) {
  const expected = uuid(requestId);
  if (!expected || input.length > maximumControlBytes || !Number.isInteger(maximumItems) ||
      maximumItems < 1 || maximumItems > 1_000 || !Number.isInteger(maximumBytes) ||
      maximumBytes < 1 || maximumBytes > 1_048_576) return malformed;
  const parsed = await losslessJson.parse(new Uint8Array(input), { maximumBytes: maximumControlBytes, yieldToHost });
  if (!parsed.ok || parsed.value.kind !== 'object' || parsed.value.entries.length !== 1) return malformed;
  const { key, value } = parsed.value.entries[0]!;
  const box = struct(value, ['_0'])?.get('_0');
  if (key === 'queryRejected') {
    const reply = struct(box, ['requestID', 'code', 'message', 'retryable']);
    const code = text(reply?.get('code')), retryable = reply?.get('retryable');
    if (uuid(text(reply?.get('requestID')) ?? '') !== expected || !code || code.length > 128 ||
        /[^a-z0-9_-]/.test(code) || !utf8Length(text(reply?.get('message')), 512) || retryable?.kind !== 'boolean') return malformed;
    return { status: 'rejected' as const, code, retryable: retryable.value };
  }
  if (key !== 'queryResponse') return malformed;
  const reply = struct(box, ['requestID', 'response']);
  const response = reply?.get('response');
  if (!response || uuid(text(reply?.get('requestID')) ?? '') !== expected) return malformed;
  const items = pageCount(response);
  if (items === undefined || items > maximumItems) return malformed;
  const responseBytes = await canonicalSize(response, maximumBytes, yieldToHost);
  return responseBytes === undefined ? malformed : { status: 'bounded_page' as const, items, responseBytes };
}
