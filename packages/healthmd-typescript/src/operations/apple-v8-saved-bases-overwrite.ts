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
import { matchesAppleFallbackPresentation, renderAppleFallbackBases } from './internal/apple-fallback-bases.js';

const schema = 'healthmd.private_apple_v8_saved_bases_overwrite';
const maximumRequestBytes = 8192;
const maximumFrameBytes = 2048;
const profile = 'apple_health_data_v8';
const registry = '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99';
const calendarTimezone = 'Asia/Kathmandu';
const mediaType = 'text/markdown; charset=utf-8';
const writeMode = 'overwrite';
const rawCaptureStatus = 'not_requested';
const frontmatter = {
  date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data',
} as const;
const paths = {
  base_directory: 'Health', bases_suffix: '-bases', filename_template: '{date}', folder_template: '',
  format_folders: { csv: 'CSV', json: 'JSON', markdown: 'Markdown', obsidian_bases: 'Bases' }, rollup_directory: 'Rollups',
} as const;
const authority = {
  engine: 'shadow', profile, public_schema: 'healthmd.health_data', public_schema_version: 8,
  core_api_version: 4, semantic_input_version: 1, canonical_model_version: 1, render_input_version: 1,
  artifact_plan_version: 1, registry_version: 1, registry_sha256: registry,
  semantic_profile_revision: 1, render_profile_revision: 2,
  core_source_revision: 'c2745e940ea23baa16dcf58d816f75fc26644cfe', calendar_time_zone: calendarTimezone,
} as const;
const semantic = {
  canonical_model_version: 1, semantic_input_version: 1, profile, profile_revision: 1, registry_sha256: registry,
} as const;

export class AppleV8SavedBasesOverwriteFailure extends Error {
  readonly code: 'invalid_request' | 'request_too_large' | 'hash_unavailable';

  constructor(code: AppleV8SavedBasesOverwriteFailure['code']) {
    super(code);
    this.code = code;
    this.name = 'AppleV8SavedBasesOverwriteFailure';
  }
}

function invalid(): never {
  throw new AppleV8SavedBasesOverwriteFailure('invalid_request');
}

function text(value: JsonValue, pointer: string): string {
  const field = lookupJsonPointer(value, pointer);
  if (field?.kind !== 'string') invalid();
  return field.value;
}

async function parse(bytes: Uint8Array, maximumBytes: number): Promise<JsonValue> {
  const result = await losslessJson.parse(bytes, { maximumBytes, yieldToHost: async () => {} });
  if (result.ok) return result.value;
  if (result.reason === 'too_large') throw new AppleV8SavedBasesOverwriteFailure('request_too_large');
  invalid();
}

function parseFrame(raw: string): Promise<JsonValue> {
  if (raw.length > maximumFrameBytes) throw new AppleV8SavedBasesOverwriteFailure('request_too_large');
  const bytes = encodeUtf8(raw);
  if (bytes === undefined) invalid();
  return parse(bytes, maximumFrameBytes);
}

function renderSettings(requestId: string, sessionId: string) {
  return {
    schema: 'healthmd.render_session_config', profile, profile_revision: 1, canonical_model_version: 1,
    artifact_plan_version: 1, registry_sha256: registry, registry_version: 1,
    calendar_time_zone: calendarTimezone, render_input_version: 1, render_profile_revision: 2,
    request_id: requestId, session_id: sessionId, formats: ['obsidian_bases'], write_mode: writeMode,
    api: null, rollups: null, locale: 'en-US', unit_system: 'metric', raw_capture_status: rawCaptureStatus,
    paths, frontmatter, custom_frontmatter: {}, disabled_frontmatter_keys: [], placeholder_frontmatter: [],
    group_by_category: true, include_metadata: true, include_platform_extensions: false,
    markdown: { bullet: '-', custom_template: null, include_summary: true, section_header_level: 2, use_emoji: false },
  } as const;
}

function presentation(steps: bigint, bodyFat: number) {
  return [
    { category_id: 'activity', category_label: 'Activity', display_value: steps.toString(),
      frontmatter_key: 'steps', json_path: ['activity', 'steps'], label: 'Steps', ordinal: 0,
      output_key: 'steps', public_value: steps, timestamp: null, unit: 'steps' },
    { category_id: 'body', category_label: 'Body Measurements', display_value: String(bodyFat),
      frontmatter_key: 'body_fat_percent', json_path: ['body', 'body_fat_percent'], label: 'Body Fat Percentage',
      ordinal: 1, output_key: 'body_fat_percent', public_value: bodyFat, timestamp: null, unit: 'percent' },
  ] as const;
}

function validateNativeFrames(
  frames: readonly [JsonValue, JsonValue, JsonValue, JsonValue, JsonValue],
  requestId: string, sessionId: string,
) {
  const [semanticConfig, semanticBatch, semanticResult, renderConfig, renderBatch] = frames;
  const date = text(semanticResult, '/days/0/owner_date');
  // The saved producer proof includes one civil day with one local-midnight
  // instant. Extending the calendar scope requires another native witness.
  if (date !== '2026-07-25') invalid();
  const decimal = text(semanticResult, '/days/0/values/0/value/number/decimal');
  const steps = exactScalars.parseI64(decimal);
  if (steps === undefined || steps < 0n || steps.toString() !== decimal) invalid();
  const bits = text(semanticResult, '/days/0/values/1/value/number/bits');
  const bodyFat = exactScalars.binary64FromBits(bits);
  if (bodyFat === undefined || exactScalars.binary64Bits(bodyFat) !== bits || bodyFat <= 0 || bodyFat >= 100 ||
      !Number.isInteger(bodyFat * 2) || Number.isInteger(bodyFat)) invalid();

  const values = [
    {
      output_key: 'steps', semantic_id: 'steps',
      value: { number: { decimal, representation: 'unsigned_integer' }, unit: { id: 'count' }, value_type: 'number' },
    },
    {
      output_key: 'body_fat_percent', semantic_id: 'body_fat',
      value: { number: { bits, representation: 'binary64' }, unit: { id: 'percent_0_100' }, value_type: 'number' },
    },
  ] as const;
  const recordId = (outputKey: string) => `apple-daily-${date}-${outputKey}`;
  const metrics = presentation(steps, bodyFat);
  if (!matchesAppleFallbackPresentation(semanticConfig, {
    schema: 'healthmd.semantic_session_config', session_id: sessionId, ...semantic, registry_version: 1,
    calendar_time_zone: calendarTimezone, selected_selection_ids: ['steps', 'body_fat'],
    disabled_output_keys: [], retain_platform_extensions: false, rollup_periods: [],
  }) || !matchesAppleFallbackPresentation(semanticBatch, {
    schema: 'healthmd.semantic_input', session_id: sessionId, semantic_input_version: 1,
    batch_index: 0, final_batch: true, owner_dates: [date],
    records: values.map((fact, index) => ({
      ...fact, record_id: recordId(fact.output_key), owner_date: date, source_ordinal: String(index + 1),
      aggregation: 'pass_through', kind: 'sdk_aggregate', attribution: 'direct', selection_ids: [fact.semantic_id],
      start: { calendar_utc_offset_seconds: 20700, epoch_seconds: '1784960100', nanoseconds: 0, source_utc_offset_seconds: null },
      end: null, weight: null, attributes: {}, extensions: [],
    })),
  }) || !matchesAppleFallbackPresentation(semanticResult, {
    schema: 'healthmd.semantic_result', session_id: sessionId, ...semantic, core_api_version: 3,
    state: 'completed', next_batch_index: 1, records_accepted: 2, records_filtered: 0, retained_extensions: [], rollups: [],
    days: [{ owner_date: date, values: values.map(fact => ({
      ...fact, aggregation: 'pass_through', source_record_ids: [recordId(fact.output_key)],
    })) }],
  }) || !matchesAppleFallbackPresentation(renderConfig, renderSettings(requestId, sessionId)) ||
      !matchesAppleFallbackPresentation(renderBatch, {
        schema: 'healthmd.render_input', session_id: sessionId, batch_index: 0, final_batch: true, render_input_version: 1,
        days: [{
          owner_date: date, title: date, metrics, bases_frontmatter_blocks: [], bases_frontmatter_fields: [],
          daily_note: null, extensions: [], individual_entries: [],
          archive_diagnostics: {
            capture_status: rawCaptureStatus, integrity_warning_count: 0, query_failure_count: 0,
            record_count: 0, record_schema: null, record_schema_version: null,
          },
          profile_documents: { csv_rows: null, json_root: null, markdown_body: null, semantic_output_keys: [] },
        }],
      })) invalid();
  return { date, metrics };
}

/** Compare one saved native overwrite after native semantic completion. Native retains the pin and plan. */
export async function planAppleV8SavedBasesOverwrite(input: Uint8Array, sha256: AppleArchivedSha256) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > maximumRequestBytes) throw new AppleV8SavedBasesOverwriteFailure('request_too_large');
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
  if (!matchesAppleFallbackPresentation(request, {
    schema, version: 1, request_id: requestId, session_id: sessionId, pin: authority, ...frames,
  })) invalid();
  const { date, metrics } = validateNativeFrames(await Promise.all([
    parseFrame(frames.semantic_configuration), parseFrame(frames.semantic_batch), parseFrame(frames.semantic_result),
    parseFrame(frames.render_configuration), parseFrame(frames.render_batch),
  ]), requestId, sessionId);
  const artifactBytes = renderAppleFallbackBases(8, {
    ownerDate: date, calendarTimezone, rawCaptureStatus, frontmatter,
    steps: metrics[0], bodyFat: metrics[1],
  });
  const path = `${paths.base_directory}/${paths.format_folders.obsidian_bases}/${date}.md`;
  const item = await identifyAppleArchivedArtifact({
    profile, requestIdBytes, sessionIdBytes,
    unavailable: () => { throw new AppleV8SavedBasesOverwriteFailure('hash_unavailable'); },
  }, path, mediaType, writeMode, artifactBytes, sha256);
  return {
    plan: {
      schema: 'healthmd.artifact_plan', artifact_plan_version: 1, request_id: requestId, session_id: sessionId,
      profile, items: [item], total_byte_count: item.byte_count,
    },
    artifactBytes,
  } as const;
}
