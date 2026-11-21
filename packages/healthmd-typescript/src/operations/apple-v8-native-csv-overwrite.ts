import { lookupJsonPointer } from '../encoding/json-pointer.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import {
  appleArchivedIdentifier,
  identifyAppleArchivedArtifact,
  type AppleArchivedSha256,
} from './internal/apple-archived-artifact-frame.js';
import { matchesAppleFallbackPresentation as matchesFrame } from './internal/apple-fallback-bases.js';

const schema = 'healthmd.private_apple_v8_native_csv_overwrite';
const maximumRequestBytes = 8192;
const maximumFrameBytes = 2048;
const profile = 'apple_health_data_v8';
const publicSchema = 'healthmd.health_data';
const registry = '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99';
const calendarTimezone = 'UTC';
const date = '2026-03-15';
const rawCaptureStatus = 'not_requested';
const mediaType = 'text/csv; charset=utf-8';
const writeMode = 'overwrite';
const frontmatter = {
  date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data',
} as const;
const paths = {
  base_directory: 'Health', bases_suffix: '-bases', filename_template: '{date}', folder_template: '',
  format_folders: { csv: '', json: '', markdown: '', obsidian_bases: '' }, rollup_directory: 'Rollups',
} as const;
const authority = {
  engine: 'shadow', profile, public_schema: publicSchema, public_schema_version: 8,
  core_api_version: 4, semantic_input_version: 1, canonical_model_version: 1, render_input_version: 1,
  artifact_plan_version: 1, registry_version: 1, registry_sha256: registry,
  semantic_profile_revision: 1, render_profile_revision: 2,
  core_source_revision: '97edd116e3ceb68492dd6f19111b948668970cc7', calendar_time_zone: calendarTimezone,
} as const;
const semantic = {
  canonical_model_version: 1, semantic_input_version: 1, profile, profile_revision: 1, registry_sha256: registry,
} as const;

export class AppleV8NativeCsvOverwriteFailure extends Error {
  readonly code: 'invalid_request' | 'request_too_large' | 'hash_unavailable';

  constructor(code: AppleV8NativeCsvOverwriteFailure['code']) {
    super(code);
    this.code = code;
    this.name = 'AppleV8NativeCsvOverwriteFailure';
  }
}

function invalid(): never {
  throw new AppleV8NativeCsvOverwriteFailure('invalid_request');
}

function text(value: JsonValue, pointer: string): string {
  const field = lookupJsonPointer(value, pointer);
  if (field?.kind !== 'string') invalid();
  return field.value;
}

async function parse(bytes: Uint8Array, maximumBytes: number): Promise<JsonValue> {
  const result = await losslessJson.parse(bytes, { maximumBytes, yieldToHost: async () => {} });
  if (result.ok) return result.value;
  if (result.reason === 'too_large') throw new AppleV8NativeCsvOverwriteFailure('request_too_large');
  invalid();
}

function parseFrame(raw: string): Promise<JsonValue> {
  if (raw.length > maximumFrameBytes) throw new AppleV8NativeCsvOverwriteFailure('request_too_large');
  const bytes = encodeUtf8(raw);
  if (bytes === undefined) invalid();
  return parse(bytes, maximumFrameBytes);
}

function renderSettings(requestId: string, sessionId: string) {
  return {
    schema: 'healthmd.render_session_config', profile, profile_revision: 1, canonical_model_version: 1,
    artifact_plan_version: 1, registry_sha256: registry, registry_version: 1,
    calendar_time_zone: calendarTimezone, render_input_version: 1, render_profile_revision: 2,
    request_id: requestId, session_id: sessionId, formats: ['csv'], write_mode: writeMode,
    api: null, rollups: null, locale: 'en-US', unit_system: 'metric', raw_capture_status: rawCaptureStatus,
    paths, frontmatter, custom_frontmatter: {}, disabled_frontmatter_keys: [], placeholder_frontmatter: [],
    group_by_category: true, include_metadata: true, include_platform_extensions: false,
    markdown: { bullet: '-', custom_template: null, include_summary: true, section_header_level: 2, use_emoji: false },
  } as const;
}

function nativeRows(decimal: string) {
  return [
    [date, 'Metadata', 'schema', publicSchema, '', ''],
    [date, 'Metadata', 'schema_version', '8', '', ''],
    [date, 'Metadata', 'unit_system', 'metric', '', ''],
    [date, 'Metadata', 'time_context.calendar_timezone', calendarTimezone, '', ''],
    [date, 'Metadata', 'time_context.timestamp_timezone', 'UTC', '', ''],
    [date, 'Raw HealthKit', 'Raw Capture Status', rawCaptureStatus, 'status', ''],
    [date, 'Activity', 'Steps', decimal, 'count'],
  ] as const;
}

function validateNativeFrames(
  [semanticConfig, semanticBatch, semanticResult, renderConfig, renderBatch]:
    readonly [JsonValue, JsonValue, JsonValue, JsonValue, JsonValue],
  requestId: string,
  sessionId: string,
) {
  const decimal = text(semanticResult, '/days/0/values/0/value/number/decimal');
  const steps = exactScalars.parseI64(decimal);
  if (steps === undefined || steps <= 0n || steps.toString() !== decimal) invalid();
  const value = { number: { decimal, representation: 'unsigned_integer' }, unit: { id: 'count' }, value_type: 'number' };
  const recordId = `apple-daily-${date}-steps`;
  const fact = { output_key: 'steps', semantic_id: 'steps', aggregation: 'pass_through', value };
  const rows = nativeRows(decimal);
  if (!matchesFrame(semanticConfig, {
    schema: 'healthmd.semantic_session_config', session_id: sessionId, ...semantic, registry_version: 1,
    calendar_time_zone: calendarTimezone, selected_selection_ids: ['steps'],
    disabled_output_keys: [], retain_platform_extensions: false, rollup_periods: [],
  }) || !matchesFrame(semanticBatch, {
    schema: 'healthmd.semantic_input', session_id: sessionId, semantic_input_version: 1,
    batch_index: 0, final_batch: true, owner_dates: [date],
    records: [{
      ...fact, record_id: recordId, owner_date: date, source_ordinal: '1',
      kind: 'sdk_aggregate', attribution: 'direct', selection_ids: ['steps'],
      start: { calendar_utc_offset_seconds: 0, epoch_seconds: '1773532800', nanoseconds: 0, source_utc_offset_seconds: null },
      end: null, weight: null, attributes: {}, extensions: [],
    }],
  }) || !matchesFrame(semanticResult, {
    schema: 'healthmd.semantic_result', session_id: sessionId, ...semantic, core_api_version: 3,
    state: 'completed', next_batch_index: 1, records_accepted: 1, records_filtered: 0, retained_extensions: [], rollups: [],
    days: [{ owner_date: date, values: [{ ...fact, source_record_ids: [recordId] }] }],
  }) || !matchesFrame(renderConfig, renderSettings(requestId, sessionId)) || !matchesFrame(renderBatch, {
    schema: 'healthmd.render_input', session_id: sessionId, batch_index: 0, final_batch: true, render_input_version: 1,
    days: [{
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
      profile_documents: { csv_rows: rows.map(cells => ({ cells })), json_root: null, markdown_body: null, semantic_output_keys: ['steps'] },
    }],
  })) invalid();
  return rows;
}

/** Read-only comparison of a native-owned v8 Steps CSV plan for one captured UTC owner day. */
export async function planAppleV8NativeCsvOverwrite(input: Uint8Array, sha256: AppleArchivedSha256) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > maximumRequestBytes) throw new AppleV8NativeCsvOverwriteFailure('request_too_large');
  const request = await parse(new Uint8Array(input), maximumRequestBytes);
  const requestId = text(request, '/request_id');
  const sessionId = text(request, '/session_id');
  const requestIdBytes = appleArchivedIdentifier(requestId, invalid);
  const sessionIdBytes = appleArchivedIdentifier(sessionId, invalid);
  const frames = {
    semantic_configuration: text(request, '/semantic_configuration'),
    semantic_batch: text(request, '/semantic_batch'),
    semantic_result: text(request, '/semantic_result'),
    render_configuration: text(request, '/render_configuration'),
    render_batch: text(request, '/render_batch'),
  };
  if (!matchesFrame(request, {
    schema, version: 1, request_id: requestId, session_id: sessionId, pin: authority, ...frames,
  })) invalid();
  const rows = validateNativeFrames(await Promise.all([
    parseFrame(frames.semantic_configuration), parseFrame(frames.semantic_batch), parseFrame(frames.semantic_result),
    parseFrame(frames.render_configuration), parseFrame(frames.render_batch),
  ]), requestId, sessionId);
  // Admission fixes the ASCII vocabulary and positive decimal cells. The Steps
  // row has five fields even though the CSV header has six.
  const artifactBytes = encodeUtf8(['Date,Category,Metric,Value,Unit,Timestamp', ...rows.map(cells => cells.join(',')), ''].join('\n'))!;
  const item = await identifyAppleArchivedArtifact({
    profile, requestIdBytes, sessionIdBytes,
    unavailable: () => { throw new AppleV8NativeCsvOverwriteFailure('hash_unavailable'); },
  }, `${paths.base_directory}/${date}.csv`, mediaType, writeMode, artifactBytes, sha256);
  return {
    plan: {
      schema: 'healthmd.artifact_plan', artifact_plan_version: 1, request_id: requestId, session_id: sessionId,
      profile, items: [item], total_byte_count: item.byte_count,
    },
    artifactBytes,
  } as const;
}
