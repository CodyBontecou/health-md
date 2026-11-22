import { parseAgentDataStoredDate } from '../../domain/agent-data-time.js';
import { losslessJson } from '../../encoding/json.js';
import { lookupJsonPointer } from '../../encoding/json-pointer.js';
import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import { prepareAppleV8StepsMarkdownBody } from '../../render/apple-v8-steps-markdown.js';
import { appleArchivedIdentifier, identifyAppleArchivedArtifact, type AppleArchivedSha256 } from './apple-archived-artifact-frame.js';
import { matchesAppleFallbackPresentation as matches } from './apple-fallback-bases.js';

const schema = 'healthmd.private_apple_v8_saved_all_four_overwrite';
const profile = 'apple_health_data_v8';
const publicSchema = 'healthmd.health_data';
const registry = { registry_sha256: '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99', registry_version: 1 };
const utc = 'UTC';
const rawCaptureStatus = 'not_requested';
const requestLimit = 8192;
const frameLimit = 4096;
const frontmatter = { date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data' };
const paths = {
  base_directory: 'Health', bases_suffix: '-bases', filename_template: '{date}', folder_template: '',
  format_folders: { csv: '', json: '', markdown: '', obsidian_bases: '' }, rollup_directory: 'Rollups',
};
const pin = {
  engine: 'shadow', profile, public_schema: publicSchema, public_schema_version: 8, core_api_version: 4,
  semantic_input_version: 1, canonical_model_version: 1, render_input_version: 1, artifact_plan_version: 1,
  ...registry, semantic_profile_revision: 1, render_profile_revision: 2,
  core_source_revision: '6cfa43aed03ee4fea7af55e17680e5ae6b43e27b', calendar_time_zone: utc,
};
const formats = [
  ['csv', '.csv', 'text/csv; charset=utf-8'], ['json', '.json', 'application/json'],
  ['markdown', '.md', 'text/markdown; charset=utf-8'], ['obsidian_bases', '-bases.md', 'text/markdown; charset=utf-8'],
] as const;

type FailureCode = 'invalid_request' | 'request_too_large' | 'hash_unavailable' | 'cancelled';
type ExactMember = Parameters<typeof matches>[1];
type PublicValue = string | bigint | { readonly [key: string]: PublicValue };

export class AppleV8SavedAllFourUTCDateFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AppleV8SavedAllFourUTCDateFailure';
  }
}

function invalid(): never { throw new AppleV8SavedAllFourUTCDateFailure('invalid_request'); }

function assertFrame(actual: JsonValue, expected: ExactMember): void {
  if (!matches(actual, expected)) invalid();
}

function text(value: JsonValue, path: string): string {
  const field = lookupJsonPointer(value, path);
  if (field?.kind !== 'string') invalid();
  return field.value;
}

function bytes(value: string): Uint8Array { return encodeUtf8(value) ?? invalid(); }

async function parse(value: Uint8Array, maximumBytes: number): Promise<JsonValue> {
  const result = await losslessJson.parse(value, { maximumBytes, yieldToHost: async () => {} });
  if (result.ok) return result.value;
  if (result.reason === 'too_large') throw new AppleV8SavedAllFourUTCDateFailure('request_too_large');
  return invalid();
}

function reduceSingleton(config: JsonValue, batch: JsonValue, observed: JsonValue, sessionId: string) {
  const date = text(batch, '/owner_dates/0');
  const owner = parseAgentDataStoredDate(date);
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(date) || date.startsWith('0000-') ||
      date.startsWith('9999-') || owner?.text !== date) invalid();

  const decimal = text(batch, '/records/0/value/number/decimal');
  const steps = exactScalars.parseI64(decimal);
  if (steps === undefined || steps < 1n || steps.toString() !== decimal) invalid();

  const semantic = { profile, profile_revision: 1, registry_sha256: registry.registry_sha256, semantic_input_version: 1, session_id: sessionId };
  assertFrame(config, {
    ...semantic, schema: 'healthmd.semantic_session_config', registry_version: registry.registry_version,
    canonical_model_version: 1, calendar_time_zone: utc,
    disabled_output_keys: [], retain_platform_extensions: false, rollup_periods: [], selected_selection_ids: ['steps'],
  });
  const recordId = `apple-daily-${date}-steps`;
  const value = {
    value_type: 'number', number: { representation: 'unsigned_integer', decimal }, unit: { id: 'count' },
  };
  const fact = { semantic_id: 'steps', output_key: 'steps', aggregation: 'pass_through', value };
  assertFrame(batch, {
    schema: 'healthmd.semantic_input', semantic_input_version: 1, session_id: sessionId, batch_index: 0,
    final_batch: true, owner_dates: [date],
    records: [{
      ...fact, record_id: recordId, owner_date: date, kind: 'sdk_aggregate', source_ordinal: '1',
      selection_ids: ['steps'], attribution: 'direct', attributes: {}, extensions: [], end: null, weight: null,
      start: { epoch_seconds: String(owner.days * 86400n), nanoseconds: 0,
        calendar_utc_offset_seconds: 0, source_utc_offset_seconds: null },
    }],
  });

  // A sole known direct Steps aggregate passes through unchanged; no sorting,
  // filtering, accumulation, time localization, or public decimal conversion.
  assertFrame(observed, {
    ...semantic, schema: 'healthmd.semantic_result', canonical_model_version: 1, core_api_version: 3,
    state: 'completed', next_batch_index: 1, records_accepted: 1, records_filtered: 0,
    retained_extensions: [], rollups: [], days: [{ owner_date: date, values: [{ ...fact, source_record_ids: [recordId] }] }],
  });
  return { date, decimal, steps };
}

function typed(value: PublicValue): ExactMember {
  if (typeof value === 'string') return { value_type: 'string', value };
  if (typeof value === 'bigint') return { value_type: 'number', decimal: String(value) };
  return { value_type: 'object', entries: Object.entries(value).map(([key, member]) => ({ key, value: typed(member) })) };
}

function renderJson(value: PublicValue, depth = 0): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'bigint') return String(value);
  const indent = '  '.repeat(depth);
  const fields = Object.entries(value).map(([key, member]) =>
    `${indent}  ${JSON.stringify(key)} : ${renderJson(member, depth + 1)}`);
  return `{\n${fields.join(',\n')}\n${indent}}`;
}

function projectDay({ date, decimal, steps }: ReturnType<typeof reduceSingleton>) {
  // Foundation v8 document insertion order and typed native profile vocabulary.
  const json = {
    activity: { steps }, date, raw_capture_status: rawCaptureStatus, schema: publicSchema, schema_version: 8n,
    time_context: { calendar_timezone: utc, timestamp_timezone: utc }, type: 'health-data',
    unit_system: 'metric', units: { steps: 'steps' },
  };
  const formatted = decimal.replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
  const markdown = {
    lines: [`# Health Data — ${date}`, '', `${formatted} steps`, '', '## Activity', '', `- **Steps:** ${formatted}`],
    trailing_newline: true,
  };
  const rows = [
    ...[
      ['schema', publicSchema], ['schema_version', '8'], ['unit_system', 'metric'],
      ['time_context.calendar_timezone', utc], ['time_context.timestamp_timezone', utc],
    ].map(([key, value]) => [date, 'Metadata', key!, value!, '', '']),
    [date, 'Raw HealthKit', 'Raw Capture Status', rawCaptureStatus, 'status', ''],
    [date, 'Activity', 'Steps', decimal, 'count'],
  ];
  const day = {
    owner_date: date, title: date, bases_frontmatter_blocks: [], bases_frontmatter_fields: [],
    daily_note: null, extensions: [], individual_entries: [],
    metrics: [{
      category_id: 'activity', category_label: 'Activity', display_value: decimal, frontmatter_key: 'steps',
      json_path: ['activity', 'steps'], label: 'Steps', ordinal: 0, output_key: 'steps', public_value: steps,
      timestamp: null, unit: 'steps',
    }],
    archive_diagnostics: {
      capture_status: rawCaptureStatus, integrity_warning_count: 0, query_failure_count: 0,
      record_count: 0, record_schema: null, record_schema_version: null,
    },
    profile_documents: {
      csv_rows: rows.map(cells => ({ cells })), json_root: typed(json), markdown_body: markdown, semantic_output_keys: ['steps'],
    },
  };
  return { day, json, markdown, rows };
}

function artifactBodies(owned: ReturnType<typeof projectDay>, date: string, decimal: string) {
  const csv = ['Date,Category,Metric,Value,Unit,Timestamp', ...owned.rows.map(cells => cells.join(',')), ''].join('\n');
  const front = [
    '---', `schema: ${publicSchema}`, 'schema_version: 8', 'time_context:', `  calendar_timezone: ${utc}`,
    `  timestamp_timezone: ${utc}`, `date: ${date}`, 'type: health-data', `raw_capture_status: ${rawCaptureStatus}`,
    'raw_record_count: 0', 'raw_query_failure_count: 0', 'raw_integrity_warning_count: 0', `steps: ${decimal}`,
    'units:', '  raw_integrity_warning_count: warnings', '  raw_query_failure_count: queries',
    '  raw_record_count: records', '  steps: steps', '---', '',
  ].join('\n');
  const prefix = bytes(front + '\n');
  const body = prepareAppleV8StepsMarkdownBody(owned.markdown);
  const markdown = new Uint8Array(prefix.length + body.length);
  markdown.set(prefix);
  markdown.set(body, prefix.length);
  return [bytes(csv), bytes(renderJson(owned.json)), markdown, bytes(front)] as const;
}

function validateRender(config: JsonValue, batch: JsonValue, owned: ReturnType<typeof projectDay>, requestId: string, sessionId: string) {
  assertFrame(config, {
    schema: 'healthmd.render_session_config', profile, profile_revision: 1, canonical_model_version: 1,
    artifact_plan_version: 1, ...registry, calendar_time_zone: utc, render_input_version: 1, render_profile_revision: 2,
    request_id: requestId, session_id: sessionId, formats: formats.map(([format]) => format),
    write_mode: 'overwrite', api: null, rollups: null, locale: 'en-US', unit_system: 'metric',
    raw_capture_status: rawCaptureStatus, paths, frontmatter, custom_frontmatter: {}, disabled_frontmatter_keys: [],
    placeholder_frontmatter: [], group_by_category: true, include_metadata: true, include_platform_extensions: false,
    markdown: { bullet: '-', custom_template: null, include_summary: true, section_header_level: 2, use_emoji: false },
  });
  assertFrame(batch, {
    schema: 'healthmd.render_input', session_id: sessionId, batch_index: 0, final_batch: true,
    render_input_version: 1, days: [owned.day],
  });
}

/** Compare the saved UTC Steps singleton with no destination or promotion authority. */
export async function planAppleV8SavedAllFourUTCDateOverwrite(
  input: Uint8Array,
  sha256: AppleArchivedSha256,
  cancellation?: { readonly isCancelled: () => boolean },
) {
  const check = () => {
    if (cancellation?.isCancelled()) throw new AppleV8SavedAllFourUTCDateFailure('cancelled');
  };
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > requestLimit) throw new AppleV8SavedAllFourUTCDateFailure('request_too_large');
  check();
  const request = await parse(new Uint8Array(input), requestLimit);
  const requestId = text(request, '/request_id');
  const sessionId = text(request, '/session_id');
  const authority = {
    profile,
    requestIdBytes: appleArchivedIdentifier(requestId, invalid),
    sessionIdBytes: appleArchivedIdentifier(sessionId, invalid),
    unavailable: (): never => { throw new AppleV8SavedAllFourUTCDateFailure('hash_unavailable'); },
  } as const;

  const frames = {
    semantic_configuration: text(request, '/semantic_configuration'),
    semantic_batch: text(request, '/semantic_batch'),
    semantic_result: text(request, '/semantic_result'),
    render_configuration: text(request, '/render_configuration'),
    render_batch: text(request, '/render_batch'),
  };
  assertFrame(request, { schema, version: 1, request_id: requestId, session_id: sessionId, pin, ...frames });
  const [semanticConfig, semanticBatch, semanticResult, renderConfig, renderBatch] = await Promise.all([
    parse(bytes(frames.semantic_configuration), frameLimit), parse(bytes(frames.semantic_batch), frameLimit),
    parse(bytes(frames.semantic_result), frameLimit), parse(bytes(frames.render_configuration), frameLimit),
    parse(bytes(frames.render_batch), frameLimit),
  ]);
  const reduced = reduceSingleton(semanticConfig, semanticBatch, semanticResult, sessionId);
  const owned = projectDay(reduced);
  validateRender(renderConfig, renderBatch, owned, requestId, sessionId);
  const artifactBytes = artifactBodies(owned, reduced.date, reduced.decimal);
  check();

  const guardedSha: AppleArchivedSha256 = async parts => {
    check();
    const digest = await sha256(parts.map(part => new Uint8Array(part)));
    check();
    return digest;
  };
  const items = [];
  try {
    for (const [index, [, suffix, media]] of formats.entries()) {
      const path = `${paths.base_directory}/${reduced.date}${suffix}`;
      items.push(await identifyAppleArchivedArtifact(authority, path, media, 'overwrite', artifactBytes[index]!, guardedSha));
    }
  } catch (error) {
    // The artifact helper intentionally sanitizes errors from all SHA ports.
    check();
    throw error;
  }
  check();
  return {
    plan: { schema: 'healthmd.artifact_plan', artifact_plan_version: 1, request_id: requestId, session_id: sessionId,
      profile, items, total_byte_count: items.reduce((sum, item) => sum + item.byte_count, 0) },
    artifactBytes,
  } as const;
}
