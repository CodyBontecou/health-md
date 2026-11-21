import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import {
  AppleV7HistoricalJsonPlanFailure,
  appleV7HistoricalScope as scope,
  identifyAppleV7HistoricalArtifact,
  readAppleV7HistoricalRequest,
  renderAppleV7HistoricalJson,
  requireArchivedAppleV7Tuple,
  type AppleV7HistoricalRequest,
  type AppleV7HistoricalSha256,
} from './internal/apple-v7-historical-plan.js';

const schema = 'healthmd.apple_v7_historical_daily_json_markdown_comparison';
const presentationKey = 'markdown_presentation';
const markdownFolder = 'Markdown';

type Value = null | string | number | boolean | readonly Value[] | { readonly [key: string]: Value };

function matches(value: JsonValue | undefined, expected: Value): boolean {
  if (expected === null) return value?.kind === 'null';
  if (typeof expected === 'string') return value?.kind === 'string' && value.value === expected;
  if (typeof expected === 'number') return value?.kind === 'number' && value.lexeme === String(expected);
  if (typeof expected === 'boolean') return value?.kind === 'boolean' && value.value === expected;
  if (Array.isArray(expected)) {
    return value?.kind === 'array' && value.items.length === expected.length &&
      expected.every((item, index) => matches(value.items[index], item));
  }
  if (value?.kind !== 'object') return false;
  const fields = new Map(value.entries.map(({ key, value: field }) => [key, field]));
  const members = Object.entries(expected);
  return fields.size === value.entries.length && members.length === fields.size &&
    members.every(([key, member]) => matches(fields.get(key), member));
}

function presentation(date: string, steps: string, bodyFat: string) {
  return {
    format_directory: markdownFolder,
    locale: 'en-US',
    include_metadata: true,
    group_by_category: true,
    include_platform_extensions: false,
    frontmatter: { date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data' },
    markdown: { bullet: '-', custom_template: null, include_summary: false, section_header_level: 2, use_emoji: false },
    custom_frontmatter: { fixture: 'true' },
    placeholder_frontmatter: ['notes'],
    disabled_frontmatter_keys: [],
    title: date,
    archive_diagnostics: null,
    markdown_body: null,
    daily_note: null,
    extensions: [],
    individual_entries: [],
    metrics: [
      { output_key: 'steps', category_id: 'activity', category_label: 'Activity', label: 'Steps',
        frontmatter_key: 'steps', display_value: steps, unit: 'count', timestamp: null, ordinal: 0 },
      { output_key: 'body_fat_percent', category_id: 'body', category_label: 'Body', label: 'Body Fat Percentage',
        frontmatter_key: 'body_fat_percent', display_value: bodyFat, unit: 'percent', timestamp: null, ordinal: 1 },
    ] as const,
  };
}

function renderMarkdown(native: ReturnType<typeof presentation>): Uint8Array {
  const [steps, body] = native.metrics;
  // Apple frontmatter sorts by output key, while the Markdown body follows
  // native metric ordinals. Preserve the empty placeholder and final LF.
  return encodeUtf8([
    '---',
    'schema: healthmd.health_data',
    'schema_version: 7',
    'time_context:',
    `  calendar_timezone: ${scope.calendar_timezone}`,
    '  timestamp_timezone: UTC',
    `${native.frontmatter.date_key}: ${native.title}`,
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
    `# Health Data — ${native.title}`,
    '',
    `## ${steps.category_label}`,
    `${native.markdown.bullet} **${steps.label}:** ${steps.display_value} ${steps.unit}`,
    '',
    `## ${body.category_label}`,
    `${native.markdown.bullet} **${body.label}:** ${body.display_value} ${body.unit}`,
    '',
  ].join('\n'))!;
}

/** Compare the retained v7 tuple. Merge and destination operations belong to the native writer. */
export async function planAppleV7HistoricalJsonMarkdown(input: Uint8Array, sha256: AppleV7HistoricalSha256) {
  const request = await readAppleV7HistoricalRequest(input, schema, presentationKey);
  requireArchivedAppleV7Tuple(request);
  return prepareAppleV7HistoricalJsonMarkdown(request)(sha256);
}

// Admit and prepare this body before receiving the host's hash capability.
export function prepareAppleV7HistoricalJsonMarkdown(request: AppleV7HistoricalRequest) {
  const native = presentation(request.date, request.steps, String(request.bodyFat));
  if (!matches(request.fields.get(presentationKey), native)) {
    throw new AppleV7HistoricalJsonPlanFailure('invalid_request');
  }

  const json = renderAppleV7HistoricalJson(request);
  const markdown = renderMarkdown(native);
  const jsonPath = `${scope.base_directory}/${scope.format_directory}/${request.date}.json`;
  const markdownPath = `${scope.base_directory}/${native.format_directory}/${request.date}.md`;
  return async (sha256: AppleV7HistoricalSha256) => {
    const items = [
      await identifyAppleV7HistoricalArtifact(request, jsonPath, 'application/json', 'overwrite', json, sha256),
      await identifyAppleV7HistoricalArtifact(request, markdownPath, 'text/markdown; charset=utf-8', 'markdown_merge', markdown, sha256),
    ] as const;
    return {
      plan: {
        schema: 'healthmd.artifact_plan',
        artifact_plan_version: 1,
        request_id: request.requestId,
        session_id: request.sessionId,
        profile: scope.profile,
        items,
        total_byte_count: json.length + markdown.length,
      } as const,
      artifactBytes: [json, markdown] as const,
    };
  };
}
