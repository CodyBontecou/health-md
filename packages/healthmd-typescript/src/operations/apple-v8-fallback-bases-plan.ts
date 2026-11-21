import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { lookupJsonPointer } from '../encoding/json-pointer.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import {
  appleArchivedIdentifier,
  identifyAppleArchivedArtifact,
  type AppleArchivedSha256,
} from './internal/apple-archived-artifact-frame.js';
import { matchesAppleFallbackPresentation, renderAppleFallbackBases } from './internal/apple-fallback-bases.js';

const maximumRequestBytes = 8_192;
const profile = 'apple_health_data_v8';
const registry = '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99';
const timezone = 'Asia/Kathmandu';
const rawCaptureStatus = 'not_requested';
const mediaType = 'text/markdown; charset=utf-8';
const paths = {
  base_directory: 'Health',
  bases_suffix: '-bases',
  filename_template: '{date}',
  folder_template: '',
  format_folders: { csv: 'CSV', json: 'JSON', markdown: 'Markdown', obsidian_bases: 'Bases' },
  rollup_directory: 'Rollups',
} as const;
const frontmatter = {
  date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data',
} as const;
const customFrontmatter = { fixture: 'true' } as const;
const placeholder = 'notes';

function configuration(requestId: string, sessionId: string) {
  return {
    api: null,
    artifact_plan_version: 1,
    calendar_time_zone: timezone,
    canonical_model_version: 1,
    custom_frontmatter: customFrontmatter,
    disabled_frontmatter_keys: [],
    formats: ['obsidian_bases'],
    frontmatter,
    group_by_category: true,
    include_metadata: true,
    include_platform_extensions: false,
    locale: 'en-US',
    markdown: {
      bullet: '-', custom_template: null, include_summary: false, section_header_level: 2, use_emoji: false,
    },
    paths,
    placeholder_frontmatter: [placeholder],
    profile,
    profile_revision: 1,
    raw_capture_status: rawCaptureStatus,
    registry_sha256: registry,
    registry_version: 1,
    render_input_version: 1,
    render_profile_revision: 2,
    request_id: requestId,
    rollups: null,
    schema: 'healthmd.render_session_config',
    session_id: sessionId,
    unit_system: 'metric',
    write_mode: 'update',
  } as const;
}

function presentation(steps: string, count: bigint, bodyFat: number) {
  return [
    {
      category_id: 'activity', category_label: 'Activity', display_value: steps, frontmatter_key: 'steps',
      json_path: ['activity', 'steps'], label: 'Steps', ordinal: 0, output_key: 'steps',
      public_value: count, timestamp: null, unit: 'count',
    },
    {
      category_id: 'body', category_label: 'Body', display_value: String(bodyFat), frontmatter_key: 'body_fat_percent',
      json_path: ['body', 'bodyFatPercent'], label: 'Body Fat Percentage', ordinal: 1, output_key: 'body_fat_percent',
      public_value: bodyFat, timestamp: null, unit: 'percent',
    },
  ] as const;
}

function semanticResult(sessionId: string, date: string, steps: string, bodyFatBits: string) {
  return {
    canonical_model_version: 1,
    core_api_version: 3,
    days: [{
      owner_date: date,
      values: [
        {
          aggregation: 'sum', output_key: 'steps', semantic_id: 'steps', source_record_ids: ['r1'],
          value: { number: { decimal: steps, representation: 'unsigned_integer' }, unit: { id: 'count' }, value_type: 'number' },
        },
        {
          aggregation: 'latest', output_key: 'body_fat_percent', semantic_id: 'body_fat', source_record_ids: ['r2'],
          value: { number: { bits: bodyFatBits, representation: 'binary64' }, unit: { id: 'percent_0_100' }, value_type: 'number' },
        },
      ],
    }],
    next_batch_index: 1,
    profile,
    profile_revision: 1,
    records_accepted: 2,
    records_filtered: 0,
    registry_sha256: registry,
    retained_extensions: [],
    rollups: [],
    schema: 'healthmd.semantic_result',
    semantic_input_version: 1,
    session_id: sessionId,
    state: 'completed',
  } as const;
}

function batch(sessionId: string, date: string, metrics: ReturnType<typeof presentation>) {
  return {
    batch_index: 0,
    days: [{
      archive_diagnostics: null,
      bases_frontmatter_blocks: [],
      bases_frontmatter_fields: [],
      daily_note: null,
      extensions: [],
      individual_entries: [],
      metrics,
      owner_date: date,
      title: date,
    }],
    final_batch: true,
    render_input_version: 1,
    schema: 'healthmd.render_input',
    session_id: sessionId,
  } as const;
}

export class AppleV8FallbackBasesPlanFailure extends Error {
  constructor(readonly code: 'invalid_request' | 'request_too_large' | 'hash_unavailable') {
    super(code);
    this.name = 'AppleV8FallbackBasesPlanFailure';
  }
}

function invalid(): never {
  throw new AppleV8FallbackBasesPlanFailure('invalid_request');
}


function text(input: JsonValue, pointer: string): string {
  const value = lookupJsonPointer(input, pointer);
  if (value?.kind !== 'string') invalid();
  return value.value;
}

/** Compare a bounded historical v8 fallback without app presentation or destination authority. */
export async function planAppleV8FallbackBases(
  input: Uint8Array,
  sha256: AppleArchivedSha256,
) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > maximumRequestBytes) throw new AppleV8FallbackBasesPlanFailure('request_too_large');
  const request = await losslessJson.parse(new Uint8Array(input), {
    maximumBytes: maximumRequestBytes,
    yieldToHost: async () => {},
  });
  if (!request.ok) invalid();
  const value = request.value;
  const requestId = text(value, '/configuration/request_id');
  const sessionId = text(value, '/configuration/session_id');
  const requestIdBytes = appleArchivedIdentifier(requestId, invalid);
  const sessionIdBytes = appleArchivedIdentifier(sessionId, invalid);
  const date = text(value, '/semantic_result/days/0/owner_date');
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(date) || date.startsWith('0000-') ||
      parseAgentDataStoredDate(date)?.text !== date) invalid();
  const steps = text(value, '/semantic_result/days/0/values/0/value/number/decimal');
  const count = exactScalars.parseU64(steps);
  if (count === undefined || count.toString() !== steps) invalid();
  const bodyFatBits = text(value, '/semantic_result/days/0/values/1/value/number/bits');
  const bodyFat = exactScalars.binary64FromBits(bodyFatBits);
  if (bodyFat === undefined || exactScalars.binary64Bits(bodyFat) !== bodyFatBits ||
      bodyFat <= 0 || bodyFat >= 100 || !Number.isInteger(bodyFat * 2) || Number.isInteger(bodyFat)) invalid();

  const metrics = presentation(steps, count, bodyFat);
  if (!matchesAppleFallbackPresentation(value, {
    configuration: configuration(requestId, sessionId),
    semantic_result: semanticResult(sessionId, date, steps, bodyFatBits),
    batch: batch(sessionId, date, metrics),
  })) invalid();

  const artifactBytes = renderAppleFallbackBases(8, {
    ownerDate: date, calendarTimezone: timezone, rawCaptureStatus,
    frontmatter, customFrontmatter, placeholder, steps: metrics[0], bodyFat: metrics[1],
  });
  // The accepted render mode asks for UPDATE. The retained Bases artifact
  // overwrites and uses its own Format folder, so the suffix is unused.
  const path = `${paths.base_directory}/${paths.format_folders.obsidian_bases}/${date}.md`;
  const item = await identifyAppleArchivedArtifact({
    profile, requestIdBytes, sessionIdBytes,
    unavailable: () => { throw new AppleV8FallbackBasesPlanFailure('hash_unavailable'); },
  }, path, mediaType, 'overwrite', artifactBytes, sha256);
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 1,
      request_id: requestId,
      session_id: sessionId,
      profile,
      items: [item],
      total_byte_count: item.byte_count,
    },
    artifactBytes,
  } as const;
}
