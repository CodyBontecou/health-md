import type { JsonValue } from '../../encoding/types.js';
import { encodeUtf8 } from '../../encoding/utf8.js';

type ExactMember = null | string | number | bigint | boolean | readonly ExactMember[] |
  { readonly [key: string]: ExactMember };

export function matchesAppleFallbackPresentation(value: JsonValue | undefined, expected: ExactMember): boolean {
  if (expected === null) return value?.kind === 'null';
  if (typeof expected === 'string') return value?.kind === 'string' && value.value === expected;
  if (typeof expected === 'number' || typeof expected === 'bigint') {
    return value?.kind === 'number' && value.lexeme === String(expected);
  }
  if (typeof expected === 'boolean') return value?.kind === 'boolean' && value.value === expected;
  if (Array.isArray(expected)) {
    return value?.kind === 'array' && value.items.length === expected.length &&
      expected.every((member, index) => matchesAppleFallbackPresentation(value.items[index], member));
  }
  if (value?.kind !== 'object') return false;
  const fields = new Map(value.entries.map(({ key, value: field }) => [key, field]));
  const members = Object.entries(expected);
  return fields.size === value.entries.length && fields.size === members.length &&
    members.every(([key, member]) => matchesAppleFallbackPresentation(fields.get(key), member));
}

interface MetricLine {
  readonly frontmatter_key: string;
  readonly display_value: string;
  readonly unit: string;
}

interface FallbackPresentation {
  readonly ownerDate: string;
  readonly calendarTimezone: string;
  readonly rawCaptureStatus: string;
  readonly frontmatter: { readonly date_key: string; readonly type_key: string; readonly type_value: string };
  readonly customFrontmatter?: { readonly fixture: string };
  readonly placeholder?: string;
  readonly steps: MetricLine;
  readonly bodyFat: MetricLine;
}

/** The common bounded historical grammar after profile-specific admission. */
export function renderAppleFallbackBases(schemaVersion: 7 | 8, data: FallbackPresentation): Uint8Array {
  const { steps, bodyFat } = data;
  // The admitted metrics render and receive unit rows in output-key order.
  return encodeUtf8([
    '---',
    'schema: healthmd.health_data',
    `schema_version: ${schemaVersion}`,
    'time_context:',
    `  calendar_timezone: ${data.calendarTimezone}`,
    '  timestamp_timezone: UTC',
    `${data.frontmatter.date_key}: ${data.ownerDate}`,
    `${data.frontmatter.type_key}: ${data.frontmatter.type_value}`,
    ...(data.customFrontmatter === undefined ? [] : [`fixture: ${data.customFrontmatter.fixture}`]),
    ...(data.placeholder === undefined ? [] : [`${data.placeholder}: `]),
    `raw_capture_status: ${data.rawCaptureStatus}`,
    'raw_record_count: 0',
    'raw_query_failure_count: 0',
    'raw_integrity_warning_count: 0',
    `${bodyFat.frontmatter_key}: ${bodyFat.display_value}`,
    `${steps.frontmatter_key}: ${steps.display_value}`,
    'units:',
    `  ${bodyFat.frontmatter_key}: ${bodyFat.unit}`,
    '  raw_integrity_warning_count: warnings',
    '  raw_query_failure_count: queries',
    '  raw_record_count: records',
    `  ${steps.frontmatter_key}: ${steps.unit}`,
    '---',
    '',
  ].join('\n'))!;
}
