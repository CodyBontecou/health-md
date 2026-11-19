import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { canonical, dataFields, ownedBytes, prettyNativePage, sameBytes } from './internal/native-query.js';

/** The native host authenticates the peer and validates the complete Summary page. */
export interface NativeValidatedTrainingEvidenceQueryCapability {
  readonly schema: 'healthmd.native_validated_training_evidence_query';
  readonly schemaVersion: 1;
  queryValidatedPage(queryJsonUtf8: Uint8Array): Promise<unknown>;
}

export class PrivateIosV3TrainingEvidenceScope extends Error {
  constructor() {
    super('Private native training evidence query unavailable.');
    this.name = 'PrivateIosV3TrainingEvidenceScope';
  }
}

const unavailable = (): never => { throw new PrivateIosV3TrainingEvidenceScope(); };
const tick = async (): Promise<void> => {};
const maximumQueryBytes = 8192;
const maximumPageBytes = 65536;
const ownerDate = '2026-05-02';
const range = { end_date: ownerDate, start_date: ownerDate };
const argumentsScope = {
  dates: { range, type: 'exact' },
  metrics: { metric_ids: ['steps'], type: 'explicit' },
  page: { max_bytes: maximumPageBytes, max_items: 1 },
};
const admittedArguments = exactScalars.encodeUtf8(JSON.stringify(argumentsScope))!;
// Mirrors the retained operation registry for the single admitted input.
const normalizedQuery = exactScalars.encodeUtf8(JSON.stringify({
  dates: argumentsScope.dates,
  metrics: argumentsScope.metrics,
  operation: { detail_ids: [], kind: 'training', type: 'derive_packet' },
  page: argumentsScope.page,
  schema: 'healthmd.query_request',
  schema_version: 1,
  sources: { type: 'all_available' },
}))!;

function fields(value: JsonValue, keys: readonly string[]): Map<string, JsonValue> {
  if (value.kind !== 'object') return unavailable();
  const result = new Map(value.entries.map(entry => [entry.key, entry.value]));
  if (result.size !== keys.length || keys.some(key => !result.has(key))) return unavailable();
  return result;
}
function text(value: JsonValue, expected?: string): void {
  if (value.kind !== 'string' || value.value.length === 0 ||
      (expected !== undefined && value.value !== expected)) return unavailable();
}
function integer(value: JsonValue): bigint {
  if (value.kind !== 'number') return unavailable();
  const parsed = exactScalars.parseSerdeNumber(value.lexeme);
  if (!parsed || parsed.representation === 'binary64') return unavailable();
  return exactScalars.parseI64(parsed.decimal) ?? unavailable();
}
function array(value: JsonValue, length: number): readonly JsonValue[] {
  if (value.kind !== 'array' || value.items.length !== length) return unavailable();
  return value.items;
}
function dateRange(value: JsonValue): void {
  const dates = fields(value, ['start_date', 'end_date']);
  text(dates.get('start_date')!, ownerDate);
  text(dates.get('end_date')!, ownerDate);
}
function coverage(value: JsonValue): void {
  const entry = fields(value, ['available_range', 'days_considered', 'days_with_values', 'missing',
    'requested_range', 'status']);
  dateRange(entry.get('available_range')!);
  dateRange(entry.get('requested_range')!);
  text(entry.get('status')!, 'available');
  if (integer(entry.get('days_considered')!) !== 1n || integer(entry.get('days_with_values')!) !== 1n) {
    return unavailable();
  }
  array(entry.get('missing')!, 0);
}
function limitations(value: JsonValue, length: number): void {
  for (const item of array(value, length)) {
    const entry = fields(item, ['code', 'message']);
    text(entry.get('code')!);
    text(entry.get('message')!);
  }
}
function object(value: JsonValue): void {
  if (value.kind !== 'object') return unavailable();
}

function source(value: JsonValue): void {
  const record = fields(value, ['schema', 'schema_version', 'digest']);
  text(record.get('schema')!, 'healthmd.health_data');
  text(record.get('digest')!);
  if (integer(record.get('schema_version')!) !== 7n) return unavailable();
}
function reference(value: JsonValue): void {
  const evidence = fields(value, ['evidence_id', 'locator', 'source', 'source_id']);
  text(evidence.get('evidence_id')!);
  text(evidence.get('source_id')!, 'healthmd_summary');
  source(evidence.get('source')!);
  const locator = fields(evidence.get('locator')!, ['key', 'owner_date', 'type']);
  text(locator.get('type')!, 'summary_key');
  text(locator.get('key')!, 'steps');
  text(locator.get('owner_date')!, ownerDate);
}

/** Admit the private representation and pass the native packet and metadata through whole. */
function trainingEvidencePage(value: JsonValue): void {
  const page = fields(value, ['schema', 'schema_version', 'coverage', 'evidence', 'items',
    'limitations', 'metadata', 'packet', 'sources']);
  text(page.get('schema')!, 'healthmd.query_response');
  if (integer(page.get('schema_version')!) !== 1n) return unavailable();
  array(page.get('items')!, 0);
  coverage(page.get('coverage')!);
  limitations(page.get('limitations')!, 3);
  source(array(page.get('sources')!, 1)[0]!);
  reference(array(page.get('evidence')!, 1)[0]!);
  object(page.get('metadata')!);
  const packet = fields(page.get('packet')!, ['schema', 'schema_version', 'packet_id', 'kind',
    'range', 'facts', 'coverage', 'sources', 'limitations', 'metadata']);
  text(packet.get('schema')!, 'healthmd.evidence_packet');
  text(packet.get('kind')!, 'training');
  text(packet.get('packet_id')!);
  if (integer(packet.get('schema_version')!) !== 1n) return unavailable();
  dateRange(packet.get('range')!);
  coverage(packet.get('coverage')!);
  limitations(packet.get('limitations')!, 1);
  source(array(packet.get('sources')!, 1)[0]!);
  object(packet.get('metadata')!);
  const fact = fields(array(packet.get('facts')!, 1)[0]!, ['evidence', 'fact_id', 'label', 'owner_date', 'value']);
  text(fact.get('fact_id')!);
  text(fact.get('label')!, 'steps');
  text(fact.get('owner_date')!, ownerDate);
  reference(array(fact.get('evidence')!, 1)[0]!);
  const count = fields(fact.get('value')!, ['type', 'value']);
  text(count.get('type')!, 'count');
  integer(count.get('value')!);
}

/** A single native-validated training packet with one steps fact and no cursor. */
export async function executePrivateTrainingEvidenceQuery(
  argumentsUtf8: Uint8Array, capability: NativeValidatedTrainingEvidenceQueryCapability,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 0 }>> {
  try {
    const input = ownedBytes(argumentsUtf8, maximumQueryBytes);
    const native = dataFields(capability, ['schema', 'schemaVersion', 'queryValidatedPage']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_validated_training_evidence_query' ||
        native.schemaVersion !== 1 || typeof native.queryValidatedPage !== 'function') return unavailable();
    const args = await losslessJson.parse(input, { maximumBytes: maximumQueryBytes, yieldToHost: tick });
    if (!args.ok || !sameBytes(await canonical(args.value), admittedArguments)) return unavailable();
    const raw = await Reflect.apply(native.queryValidatedPage, capability, [ownedBytes(normalizedQuery, maximumQueryBytes)]);
    const reply = dataFields(raw, ['schema', 'schemaVersion', 'queryJsonUtf8', 'responseJsonUtf8']);
    if (reply.schema !== 'healthmd.native_validated_query_page' || reply.schemaVersion !== 1) return unavailable();
    const echoed = ownedBytes(reply.queryJsonUtf8, maximumQueryBytes);
    const response = ownedBytes(reply.responseJsonUtf8, maximumPageBytes);
    if (!sameBytes(echoed, normalizedQuery)) return unavailable();
    const parsed = await losslessJson.parse(response, { maximumBytes: maximumPageBytes, yieldToHost: tick });
    if (!parsed.ok) return unavailable();
    trainingEvidencePage(parsed.value);
    return Object.freeze({ stdout: await prettyNativePage(parsed.value), stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}
