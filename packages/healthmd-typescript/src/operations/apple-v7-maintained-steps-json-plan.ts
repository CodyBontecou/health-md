import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import {
  appleV7HistoricalScope,
  AppleV7HistoricalJsonPlanFailure,
  identifyAppleV7HistoricalArtifact,
  type AppleV7HistoricalSha256,
} from './internal/apple-v7-historical-plan.js';

const requestSchema = 'healthmd.private_apple_v7_maintained_steps_json';
const maximumInputBytes = 8192;
const rangeSchema = 'healthmd.private_apple_v7_maintained_steps_json_range';
const maximumFrameBytes = 2048;
const maximumRangeFrameBytes = 4096;
const archivedIdentity = { requestId: 'm6-request', sessionId: 'm6-session', ownerDate: '2026-03-15' };
const frameKeys = ['schema', 'version', 'semantic_result', 'render_configuration', 'render_batch'];
const profile = appleV7HistoricalScope.profile;
const registry = { registry_sha256: appleV7HistoricalScope.registry_sha256, registry_version: 1 };
const mediaType = 'application/json';
const writeMode = 'overwrite';
const profileRoot = Symbol('validated profile document');

interface Fields { readonly [key: string]: CaptureValue }
type CaptureValue = Fields | CaptureValue[] | string | number | bigint | boolean | null | typeof profileRoot;
interface Document { readonly [key: string]: Document | string | bigint }

function invalid(): never {
  throw new AppleV7HistoricalJsonPlanFailure('invalid_request');
}

function utf8(text: string): Uint8Array {
  const encoded = encodeUtf8(text);
  if (encoded === undefined) invalid();
  return encoded;
}

async function parse(bytes: Uint8Array, maximumBytes: number): Promise<JsonValue> {
  const parsed = await losslessJson.parse(bytes, { maximumBytes, yieldToHost: async () => {} });
  if (!parsed.ok) {
    if (parsed.reason === 'too_large') throw new AppleV7HistoricalJsonPlanFailure('request_too_large');
    invalid();
  }
  return parsed.value;
}

function fields(value: JsonValue | undefined, keys?: readonly string[]): ReadonlyMap<string, JsonValue> {
  if (value?.kind !== 'object') invalid();
  const result = new Map(value.entries.map(({ key, value }) => [key, value] as const));
  if (result.size !== value.entries.length ||
      (keys !== undefined && (result.size !== keys.length || !keys.every(key => result.has(key))))) invalid();
  return result;
}

function arrayItems(value: JsonValue | undefined, length: number): readonly JsonValue[] {
  if (value?.kind !== 'array' || value.items.length !== length) invalid();
  return value.items;
}

function text(value: JsonValue | undefined): string {
  if (value?.kind !== 'string') invalid();
  return value.value;
}

function matches(actual: JsonValue | undefined, expected: CaptureValue): void {
  if (expected === profileRoot) {
    if (actual?.kind !== 'object') invalid();
  } else if (expected === null) {
    if (actual?.kind !== 'null') invalid();
  } else if (typeof expected === 'string' || typeof expected === 'boolean') {
    if ((actual?.kind !== 'string' && actual?.kind !== 'boolean') || actual.value !== expected) invalid();
  } else if (typeof expected === 'bigint' || typeof expected === 'number') {
    if (actual?.kind !== 'number' || actual.lexeme !== String(expected)) invalid();
  } else if (Array.isArray(expected)) {
    if (actual?.kind !== 'array' || actual.items.length !== expected.length) invalid();
    expected.forEach((value, index) => matches(actual.items[index], value));
  } else {
    const entries = Object.entries(expected);
    const members = fields(actual, entries.map(([key]) => key));
    for (const [key, value] of entries) matches(members.get(key), value);
  }
}

function operationId(value: JsonValue | undefined): string {
  const id = text(value);
  // Accept IDs shared by the native artifact plan and the Rust semantic/render sessions.
  if (!id || id.length > 128 || /[^A-Za-z0-9._:@-]/u.test(id)) invalid();
  return id;
}

interface StepsDay {
  readonly ownerDate: string;
  readonly steps: bigint;
}

function civilOwnerDate(value: JsonValue | undefined) {
  const ownerDate = text(value);
  const civil = parseAgentDataStoredDate(ownerDate);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(ownerDate) || ownerDate.startsWith('0000-') ||
      ownerDate.startsWith('9999-') || civil?.text !== ownerDate) invalid();
  return civil;
}

function semanticSteps(value: JsonValue, sessionId: string, dayCount: number): readonly StepsDay[] {
  const days = arrayItems(fields(value).get('days'), dayCount).map((item): StepsDay => {
    const day = fields(item);
    const ownerDate = civilOwnerDate(day.get('owner_date')).text;
    const fact = fields(arrayItems(day.get('values'), 1)[0]);
    const number = fields(fields(fact.get('value')).get('number'));
    const decimal = text(number.get('decimal'));
    const steps = exactScalars.parseI64(decimal);
    // The native planner captures Steps as a nonnegative Swift Int. The semantic,
    // presentation, and typed document values must agree before any hash is offered.
    if (steps === undefined || steps < 0n || decimal !== steps.toString()) invalid();
    return { ownerDate, steps };
  });
  matches(value, {
    canonical_model_version: 1, core_api_version: 3, schema: 'healthmd.semantic_result',
    profile, profile_revision: 1, registry_sha256: registry.registry_sha256,
    retained_extensions: [], rollups: [], next_batch_index: 1,
    records_accepted: dayCount, records_filtered: 0, semantic_input_version: 1, session_id: sessionId,
    state: 'completed',
    days: days.map(({ ownerDate, steps }) => ({
      owner_date: ownerDate, values: [{
        aggregation: 'pass_through', output_key: 'steps', semantic_id: 'steps',
        source_record_ids: [`apple-daily-${ownerDate}-steps`],
        value: { number: { decimal: steps.toString(), representation: 'unsigned_integer' },
          unit: { id: 'count' }, value_type: 'number' },
      }],
    })),
  });
  return days;
}

const configuration: Fields = {
  schema: 'healthmd.render_session_config', artifact_plan_version: 1, render_input_version: 1,
  canonical_model_version: 1, profile, profile_revision: 1, render_profile_revision: 1,
  ...registry, calendar_time_zone: 'UTC', locale: 'en-US',
  formats: ['json'], write_mode: writeMode, unit_system: 'metric', raw_capture_status: 'not_requested',
  group_by_category: true, include_metadata: true, include_platform_extensions: false,
  api: null, rollups: null, custom_frontmatter: {}, disabled_frontmatter_keys: [], placeholder_frontmatter: [],
  frontmatter: { date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data' },
  markdown: { bullet: '-', custom_template: null, include_summary: true, section_header_level: 2, use_emoji: false },
  paths: {
    base_directory: 'Health', bases_suffix: '-bases', filename_template: '{date}', folder_template: '',
    format_folders: { csv: '', json: '', markdown: '', obsidian_bases: '' }, rollup_directory: 'Rollups',
  },
};

function renderDayContract({ ownerDate, steps }: StepsDay): Fields {
  return {
    owner_date: ownerDate, title: ownerDate,
    archive_diagnostics: {
      capture_status: 'not_requested', integrity_warning_count: 0, query_failure_count: 0,
      record_count: 0, record_schema: null, record_schema_version: null,
    },
    bases_frontmatter_blocks: [], bases_frontmatter_fields: [], daily_note: null,
    extensions: [], individual_entries: [],
    metrics: [{
      category_id: 'activity', category_label: 'Activity', display_value: steps.toString(),
      frontmatter_key: 'steps', json_path: ['activity', 'steps'], label: 'Steps', ordinal: 0,
      output_key: 'steps', public_value: steps, timestamp: null, unit: 'steps',
    }],
    profile_documents: { csv_rows: null, json_root: profileRoot, markdown_body: null, semantic_output_keys: ['steps'] },
  };
}

function renderDayDocuments(batch: JsonValue, days: readonly StepsDay[], sessionId: string): readonly JsonValue[] {
  matches(batch, {
    schema: 'healthmd.render_input', render_input_version: 1, batch_index: 0, final_batch: true, session_id: sessionId,
    days: days.map(renderDayContract),
  });
  return arrayItems(fields(batch).get('days'), days.length).map(day =>
    fields(fields(day).get('profile_documents')).get('json_root')!);
}

function renderDocument(actual: JsonValue | undefined, contract: Document | string | bigint, depth = 0): string {
  if (typeof contract === 'string') {
    const members = fields(actual, ['value_type', 'value']);
    const value = text(members.get('value'));
    if (text(members.get('value_type')) !== 'string' || value !== contract) invalid();
    return JSON.stringify(value);
  }
  if (typeof contract === 'bigint') {
    const members = fields(actual, ['value_type', 'decimal']);
    const value = text(members.get('decimal'));
    if (text(members.get('value_type')) !== 'number' || value !== contract.toString()) invalid();
    return value;
  }

  const members = fields(actual, ['value_type', 'entries']);
  const entries = members.get('entries');
  const expected = Object.entries(contract);
  if (text(members.get('value_type')) !== 'object' ||
      entries?.kind !== 'array' || entries.items.length !== expected.length) invalid();
  const indent = '  '.repeat(depth);
  const lines = expected.map(([key, value], index) => {
    const entry = fields(entries.items[index], ['key', 'value']);
    if (text(entry.get('key')) !== key) invalid();
    return `${indent}  ${JSON.stringify(key)} : ${renderDocument(entry.get('value'), value, depth + 1)}`;
  });
  return `{\n${lines.join(',\n')}\n${indent}}`;
}

async function prepareJsonArtifacts(
  request: ReadonlyMap<string, JsonValue>, requestId: string, sessionId: string, days: readonly StepsDay[],
  frameLimit: number,
) {
  const config = await parse(utf8(text(request.get('render_configuration'))), frameLimit);
  matches(config, { ...configuration, request_id: requestId, session_id: sessionId });
  const batch = await parse(utf8(text(request.get('render_batch'))), frameLimit);
  const documents = renderDayDocuments(batch, days, sessionId);
  return days.map(({ ownerDate, steps }, index) => ({
    path: `Health/${ownerDate}.json`,
    bytes: utf8(renderDocument(documents[index], {
      activity: { steps }, date: ownerDate, raw_capture_status: 'not_requested', schema: 'healthmd.health_data',
      schema_version: 7n, time_context: { calendar_timezone: 'UTC', timestamp_timezone: 'UTC' },
      type: 'health-data', unit_system: 'metric', units: { steps: 'steps' },
    })),
  }));
}

/** Read-only comparison for the captured saved-v7 native Steps JSON overwrite. */
export async function planAppleV7MaintainedStepsJson(input: Uint8Array, sha256: AppleV7HistoricalSha256) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > maximumInputBytes) throw new AppleV7HistoricalJsonPlanFailure('request_too_large');
  const envelope = await parse(new Uint8Array(input), maximumInputBytes);
  const version = fields(envelope).get('version');
  const hasBoundIdentity = version?.kind === 'number' && version.lexeme === '2';
  const request = fields(envelope, hasBoundIdentity ? [...frameKeys, 'request_id', 'session_id'] : frameKeys);
  matches(request.get('schema'), requestSchema);
  matches(version, hasBoundIdentity ? 2 : 1);

  // Version 1 retains the archived operation. Version 2 takes the identity
  // from the outer boundary before checking the frames that echo it.
  const requestId = hasBoundIdentity ? operationId(request.get('request_id')) : archivedIdentity.requestId;
  const sessionId = hasBoundIdentity ? operationId(request.get('session_id')) : archivedIdentity.sessionId;
  const days = semanticSteps(await parse(utf8(text(request.get('semantic_result'))), maximumFrameBytes), sessionId, 1);
  if (!hasBoundIdentity && days[0]!.ownerDate !== archivedIdentity.ownerDate) invalid();
  const artifact = (await prepareJsonArtifacts(request, requestId, sessionId, days, maximumFrameBytes))[0]!;
  const item = await identifyAppleV7HistoricalArtifact(
    { requestIdBytes: utf8(requestId), sessionIdBytes: utf8(sessionId) },
    artifact.path, mediaType, writeMode, artifact.bytes, sha256,
  );
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 1,
      request_id: requestId,
      session_id: sessionId,
      profile,
      items: [item],
      total_byte_count: item.byte_count,
    } as const,
    artifactBytes: artifact.bytes,
  };
}

/** Read-only comparison of a two-day saved-v7 local JSON overwrite without rollups. */
export async function planAppleV7MaintainedStepsJsonRange(input: Uint8Array, sha256: AppleV7HistoricalSha256) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > maximumInputBytes) throw new AppleV7HistoricalJsonPlanFailure('request_too_large');
  const request = fields(await parse(new Uint8Array(input), maximumInputBytes),
    [...frameKeys, 'request_id', 'session_id', 'daily_output_owner_dates']);
  matches(request.get('schema'), rangeSchema);
  matches(request.get('version'), 1);

  const requestId = operationId(request.get('request_id'));
  const sessionId = operationId(request.get('session_id'));
  const dates = arrayItems(request.get('daily_output_owner_dates'), 2).map(civilOwnerDate);
  if (dates[1]!.days !== dates[0]!.days + 1n) invalid();
  const days = semanticSteps(await parse(utf8(text(request.get('semantic_result'))), maximumRangeFrameBytes), sessionId, 2);
  if (days.some(({ ownerDate }, index) => ownerDate !== dates[index]!.text)) invalid();
  const artifacts = await prepareJsonArtifacts(request, requestId, sessionId, days, maximumRangeFrameBytes);

  const identity = { requestIdBytes: utf8(requestId), sessionIdBytes: utf8(sessionId) };
  const items = [];
  for (const artifact of artifacts) {
    items.push(await identifyAppleV7HistoricalArtifact(
      identity, artifact.path, mediaType, writeMode, artifact.bytes, sha256,
    ));
  }
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 1,
      request_id: requestId,
      session_id: sessionId,
      profile,
      items,
      total_byte_count: items.reduce((total, item) => total + item.byte_count, 0),
    } as const,
    artifactBytes: artifacts.map(artifact => artifact.bytes),
  };
}
