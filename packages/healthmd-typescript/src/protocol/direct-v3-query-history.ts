import { parseAgentDataGrantDate, parseAgentDataStoredInstant } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';

type Fields = ReadonlyMap<string, JsonValue>;
const maximumRows = 512;
const maximumBytes = 256 * 1024;
const schema = 'healthmd.history_assessment';
const rootKeys = [
  'schema', 'schema_version', 'assessment_id', 'capture_id', 'observed_at', 'capture_completed_at',
  'evidence_method', 'producer', 'platform', 'calendar_identifier', 'time_zone_identifier', 'boundary_semantics',
  'boundary_equality_physically_verified', 'logical_metrics', 'resolved_metric_ids', 'logical_sources',
  'resolved_source_ids', 'resolved_provider_ids', 'logical_dates', 'resolved_owner_dates', 'types', 'dataset_digest',
  'trusted_peer_installation_id', 'source_installation_id',
];
const supportedSources = new Set(['apple_health', 'healthmd_summary']);
const otherOutcomes = new Set(['unknown', 'api_unavailable', 'assessment_failed', 'unassessed']);

const text = (value: JsonValue | undefined) => value?.kind === 'string' ? value.value : undefined;
const count = (value: JsonValue | undefined) => value?.kind === 'number' ? exactScalars.parseU64(value.lexeme) : undefined;
const fields = (value: JsonValue | undefined): Fields | undefined =>
  value?.kind === 'object' ? new Map(value.entries.map(({key, value}) => [key, value])) : undefined;
const only = (row: Fields, keys: readonly string[]) => [...row.keys()].every(key => keys.includes(key));
const safeId = (value: string | undefined): value is string =>
  value !== undefined && value.length > 0 && value.length <= 128 && !/[^a-z0-9_.:-]/i.test(value);
const digest = (value: JsonValue | undefined) => {
  const content = text(value);
  return content?.length === 64 && !/[^a-f0-9]/.test(content);
};
const uuid = (value: string | undefined) => value?.length === 36 &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
  ? value.toLowerCase() : undefined;
const instant = (value: JsonValue | undefined) => {
  const content = text(value);
  return content?.length === 30 && /\.\d{9}Z$/.test(content) && parseAgentDataStoredInstant(content) !== undefined;
};
const ownerDate = (value: JsonValue | undefined) => {
  const content = text(value);
  return content !== undefined && exactScalars.encodeUtf8(content)?.length === 10 &&
    parseAgentDataGrantDate(content) ? content : undefined;
};

function ids(value: JsonValue | undefined) {
  if (value?.kind !== 'array' || value.items.length > maximumRows) return;
  const result = new Set<string>();
  for (const member of value.items) {
    const id = text(member);
    if (!safeId(id) || result.has(id)) return;
    result.add(id);
  }
  return result;
}

const subset = (left: ReadonlySet<string>, right: ReadonlySet<string>) => [...left].every(id => right.has(id));
const equal = (left: ReadonlySet<string>, right: ReadonlySet<string>) => left.size === right.size && subset(left, right);
const empty = new Set<string>();
type Selection = { kind: 'all_available' } |
  { kind: 'explicit'; ids: ReadonlySet<string>; providers: ReadonlySet<string> };
const all: Selection = { kind: 'all_available' };

function selection(value: JsonValue | undefined, sources: boolean): Selection | undefined {
  const row = fields(value);
  if (!row) return;
  const kind = text(row.get('type'));
  if (kind === 'all_available') return row.size === 1 ? all : undefined;
  if (kind !== 'explicit') return;
  if (!sources) {
    const metrics = ids(row.get('metric_ids'));
    if (metrics && only(row, ['type', 'metric_ids'])) return { kind, ids: metrics, providers: empty };
    return;
  }
  if (!only(row, ['type', 'source_ids', 'provider_ids'])) return;
  const members = row.has('source_ids') ? ids(row.get('source_ids')) : empty;
  const providers = row.has('provider_ids') ? ids(row.get('provider_ids')) : empty;
  if (members && providers) return { kind, ids: members, providers };
}

function equalSelections(left: Selection, right: Selection | undefined) {
  return left.kind === 'all_available' ? right?.kind === left.kind :
    right?.kind === 'explicit' && equal(left.ids, right.ids) && equal(left.providers, right.providers);
}

function validSources(row: Fields, logical: Selection) {
  const sources = ids(row.get('resolved_source_ids'));
  const providers = ids(row.get('resolved_provider_ids'));
  return sources !== undefined && sources.size > 0 && providers?.size === 0 && subset(sources, supportedSources) &&
    (logical.kind === 'all_available' ? equal(sources, supportedSources) : equal(sources, logical.ids) && logical.providers.size === 0);
}

type Dates = { kind: 'all_available' } | { kind: 'exact'; start: string; end: string };
function dateSelection(value: JsonValue | undefined): Dates | undefined {
  const row = fields(value);
  if (!row) return;
  const kind = text(row.get('type'));
  if (kind === 'all_available') return row.size === 1 ? { kind } : undefined;
  if (kind !== 'exact' || !only(row, ['type', 'range'])) return;
  const range = fields(row.get('range'));
  if (!range || !only(range, ['start_date', 'end_date'])) return;
  const start = ownerDate(range.get('start_date')), end = ownerDate(range.get('end_date'));
  if (start !== undefined && end !== undefined && exactScalars.compareStrings(start, end) <= 0) return { kind, start, end };
}

function validDates(value: JsonValue | undefined, logical: Dates) {
  const row = fields(value);
  if (!row || !only(row, ['count', 'digest', 'first', 'last'])) return false;
  const first = ownerDate(row.get('first')), last = ownerDate(row.get('last')), size = count(row.get('count'));
  return first !== undefined && last !== undefined && size !== undefined && size >= 1n && size <= 366_000n &&
    digest(row.get('digest')) && exactScalars.compareStrings(first, last) <= 0 &&
    (logical.kind === 'all_available' ||
      exactScalars.compareStrings(first, logical.start) >= 0 && exactScalars.compareStrings(last, logical.end) <= 0);
}

function validTypes(value: JsonValue | undefined, metrics: ReadonlySet<string>, dates: Dates) {
  if (value?.kind !== 'array' || value.items.length === 0 || value.items.length > maximumRows) return false;
  const types = new Set<string>(), attributed = new Set<string>();
  for (const item of value.items) {
    const row = fields(item);
    if (!row || !only(row, ['type_id', 'direct_metric_ids', 'dependency_metric_ids', 'dependency_reasons',
      'outcome', 'intersection', 'sample_end_boundary', 'unassessed_reason'])) return false;
    const id = text(row.get('type_id')), direct = ids(row.get('direct_metric_ids')), dependencies = ids(row.get('dependency_metric_ids'));
    if (!safeId(id) || types.has(id) || !direct || !dependencies || !ids(row.get('dependency_reasons')) ||
        !subset(direct, metrics) || !subset(dependencies, metrics)) return false;
    types.add(id);
    for (const metric of direct) attributed.add(metric);
    const outcome = text(row.get('outcome')), intersection = text(row.get('intersection'));
    if (outcome === 'limited') {
      if (!instant(row.get('sample_end_boundary')) || row.has('unassessed_reason') ||
          (intersection !== 'potential' && (intersection !== 'no_known_intersection' || dates.kind === 'all_available'))) return false;
    } else if (!outcome || !otherOutcomes.has(outcome) || row.has('sample_end_boundary') || intersection !== 'unknown' ||
        (outcome === 'unassessed' ? !safeId(text(row.get('unassessed_reason'))) : row.has('unassessed_reason'))) return false;
  }
  return equal(metrics, attributed);
}

async function fits(value: JsonValue, yieldToHost: () => Promise<void>) {
  let size = 0;
  const overflow = Error();
  try {
    await losslessJson.writeCanonical(value, { async write(chunk) {
      size += chunk.length;
      if (size > maximumBytes) throw overflow;
    } }, yieldToHost);
    return true;
  } catch (error) {
    if (error === overflow) return false;
    throw error;
  }
}

/** Validate a history receipt from an owned response against its exact query and authenticated IDs. */
export async function validateDirectV3QueryHistory(
  response: JsonValue, query: JsonValue, trustedPeer: string, source: string, yieldToHost: () => Promise<void>,
): Promise<boolean> {
  const value = fields(fields(response)?.get('metadata'))?.get('history_assessment');
  if (value === undefined) return true;
  const row = fields(value);
  if (!row) return false;
  if (text(row.get('schema')) !== schema) return true;
  const version = count(row.get('schema_version'));
  if (version === undefined) return false;
  if (version !== 1n) return true;
  const peer = uuid(text(row.get('trusted_peer_installation_id'))), sender = uuid(text(row.get('source_installation_id')));
  const boundary = row.get('boundary_equality_physically_verified');
  const zone = text(row.get('time_zone_identifier'));
  const method = text(row.get('evidence_method'));
  if (!only(row, rootKeys) || !uuid(text(row.get('assessment_id'))) || !uuid(text(row.get('capture_id'))) ||
      !peer || !sender || peer !== uuid(trustedPeer) || sender !== uuid(source) ||
      !instant(row.get('observed_at')) || !instant(row.get('capture_completed_at')) ||
      text(row.get('producer')) !== 'Health.md' || text(row.get('platform')) !== 'apple_healthkit' ||
      text(row.get('calendar_identifier')) !== 'gregorian' || text(row.get('boundary_semantics')) !== 'sample_end_instant' ||
      boundary?.kind !== 'boolean' || boundary.value || !digest(row.get('dataset_digest')) ||
      (method !== 'HKHealthStore.earliestAuthorizedSampleDate(for:)' && method !== 'synthetic_ui_fixture' && method !== 'assessment_not_completed') ||
      !zone || zone.length > 128 || /[^a-z0-9_\/+:\-]/i.test(zone)) return false;

  const metrics = ids(row.get('resolved_metric_ids'));
  const logicalMetrics = selection(row.get('logical_metrics'), false);
  const logicalSources = selection(row.get('logical_sources'), true);
  const logicalDates = dateSelection(row.get('logical_dates'));
  const request = fields(query);
  const expectedDates = dateSelection(request?.get('dates'));
  if (!metrics?.size || !logicalMetrics || !logicalSources || !logicalDates ||
      (logicalMetrics.kind === 'explicit' && !equal(metrics, logicalMetrics.ids)) ||
      !equalSelections(logicalMetrics, selection(request?.get('metrics'), false)) ||
      !equalSelections(logicalSources, request?.has('sources') ? selection(request.get('sources'), true) : all) ||
      logicalDates.kind !== expectedDates?.kind ||
      (logicalDates.kind === 'exact' && expectedDates.kind === 'exact' &&
        (logicalDates.start !== expectedDates.start || logicalDates.end !== expectedDates.end)) ||
      !validSources(row, logicalSources) || !validDates(row.get('resolved_owner_dates'), logicalDates) ||
      !validTypes(row.get('types'), metrics, logicalDates)) return false;
  return fits(value, yieldToHost);
}
