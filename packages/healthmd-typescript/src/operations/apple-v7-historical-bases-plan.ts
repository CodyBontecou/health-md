import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import {
  AppleV7HistoricalJsonPlanFailure,
  appleV7HistoricalScope as scope,
  identifyAppleV7HistoricalArtifact,
  readAppleV7HistoricalRequest,
  requireArchivedAppleV7Tuple,
  type AppleV7HistoricalRequest,
  type AppleV7HistoricalSha256,
} from './internal/apple-v7-historical-plan.js';

const schema = 'healthmd.apple_v7_historical_daily_bases_comparison';
const presentationKey = 'bases_presentation';
const formatDirectory = 'Bases';
type Fixed = null | string | number | boolean | readonly Fixed[] | { readonly [key: string]: Fixed };

function matches(value: JsonValue | undefined, expected: Fixed): boolean {
  if (expected === null) return value?.kind === 'null';
  if (typeof expected === 'string') return value?.kind === 'string' && value.value === expected;
  if (typeof expected === 'number') return value?.kind === 'number' && value.lexeme === String(expected);
  if (typeof expected === 'boolean') return value?.kind === 'boolean' && value.value === expected;
  if (Array.isArray(expected)) {
    return value?.kind === 'array' && value.items.length === expected.length &&
      expected.every((member, index) => matches(value.items[index], member));
  }
  if (value?.kind !== 'object') return false;
  const fields = new Map(value.entries.map(({ key, value: field }) => [key, field]));
  const members = Object.entries(expected);
  return fields.size === value.entries.length && fields.size === members.length &&
    members.every(([key, member]) => matches(fields.get(key), member));
}

function presentation(steps: string, bodyFat: string) {
  return {
    format_directory: formatDirectory,
    markdown_format_directory: 'Markdown',
    bases_suffix: '-bases',
    locale: 'en-US',
    include_platform_extensions: false,
    frontmatter: { date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data' },
    custom_frontmatter: { fixture: 'true' },
    placeholder_frontmatter: ['notes'],
    disabled_frontmatter_keys: [],
    archive_diagnostics: null,
    bases_frontmatter_fields: [],
    bases_frontmatter_blocks: [],
    native_details: null,
    extensions: [],
    metrics: [
      { output_key: 'steps', frontmatter_key: 'steps', display_value: steps, unit: 'count', ordinal: 0 },
      { output_key: 'body_fat_percent', frontmatter_key: 'body_fat_percent', display_value: bodyFat, unit: 'percent', ordinal: 1 },
    ],
  } as const;
}

function renderBases(date: string, native: ReturnType<typeof presentation>): Uint8Array {
  const [steps, body] = native.metrics;
  // Historical Apple sorts frontmatter by output key, independent of the
  // presentation ordinals. Keep the empty placeholder and one final LF.
  return encodeUtf8([
    '---',
    'schema: healthmd.health_data',
    'schema_version: 7',
    'time_context:',
    `  calendar_timezone: ${scope.calendar_timezone}`,
    '  timestamp_timezone: UTC',
    `${native.frontmatter.date_key}: ${date}`,
    `${native.frontmatter.type_key}: ${native.frontmatter.type_value}`,
    `fixture: ${native.custom_frontmatter.fixture}`,
    `${native.placeholder_frontmatter[0]}: `,
    `raw_capture_status: ${scope.raw_capture_status}`,
    'raw_record_count: 0',
    'raw_query_failure_count: 0',
    'raw_integrity_warning_count: 0',
    `${body.frontmatter_key}: ${body.display_value}`,
    `${steps.frontmatter_key}: ${steps.display_value}`,
    'units:',
    `  ${body.frontmatter_key}: ${body.unit}`,
    '  raw_integrity_warning_count: warnings',
    '  raw_query_failure_count: queries',
    '  raw_record_count: records',
    `  ${steps.frontmatter_key}: ${steps.unit}`,
    '---',
    '',
  ].join('\n'))!;
}

/** Private comparison of one archived Apple v7 Bases artifact using the native SHA capability. */
export async function planAppleV7HistoricalBases(input: Uint8Array, sha256: AppleV7HistoricalSha256) {
  const request = await readAppleV7HistoricalRequest(input, schema, presentationKey);
  requireArchivedAppleV7Tuple(request);
  return prepareAppleV7HistoricalBases(request)(sha256);
}

// Admit and prepare this body before receiving the host's hash capability.
export function prepareAppleV7HistoricalBases(request: AppleV7HistoricalRequest) {
  const native = presentation(request.steps, String(request.bodyFat));
  if (!matches(request.fields.get(presentationKey), native)) {
    throw new AppleV7HistoricalJsonPlanFailure('invalid_request');
  }
  const artifactBytes = renderBases(request.date, native);
  // The archived Bases folder differs from Markdown, so the suffix is unused.
  const relativePath = `${scope.base_directory}/${native.format_directory}/${request.date}.md`;
  return async (sha256: AppleV7HistoricalSha256) => {
    const item = await identifyAppleV7HistoricalArtifact(
      request, relativePath, 'text/markdown; charset=utf-8', 'overwrite', artifactBytes, sha256,
    );
    return {
      plan: {
        schema: 'healthmd.artifact_plan',
        artifact_plan_version: 1,
        request_id: request.requestId,
        session_id: request.sessionId,
        profile: scope.profile,
        items: [item],
        total_byte_count: item.byte_count,
      },
      artifactBytes,
    } as const;
  };
}
