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

const schema = 'healthmd.apple_v7_historical_daily_csv_comparison';
const presentationKey = 'csv_presentation';
const formatDirectory = 'CSV';

function matchesMetric(value: JsonValue | undefined, expected: readonly string[]): boolean {
  return value?.kind === 'array' && value.items.length === expected.length &&
    expected.every((field, index) => {
      const actual = value.items[index];
      return actual?.kind === 'string' && actual.value === field;
    });
}

function validPresentation(value: JsonValue | undefined, steps: readonly string[], body: readonly string[]): boolean {
  if (value?.kind !== 'object' || value.entries.length !== 7) return false;
  const fields = new Map(value.entries.map(({ key, value: field }) => [key, field]));
  const directory = fields.get('format_directory');
  const locale = fields.get('locale');
  const includeExtensions = fields.get('include_platform_extensions');
  const extensions = fields.get('extensions');
  const metrics = fields.get('metrics');
  return directory?.kind === 'string' && directory.value === formatDirectory &&
    locale?.kind === 'string' && locale.value === 'en-US' &&
    includeExtensions?.kind === 'boolean' && !includeExtensions.value &&
    extensions?.kind === 'array' && extensions.items.length === 0 &&
    fields.get('native_details')?.kind === 'null' && fields.get('csv_rows')?.kind === 'null' &&
    metrics?.kind === 'array' && metrics.items.length === 2 &&
    matchesMetric(metrics.items[0], steps) && matchesMetric(metrics.items[1], body);
}

function renderBody(date: string, steps: readonly string[], body: readonly string[]): Uint8Array {
  const rows = [
    ['Date', 'Category', 'Metric', 'Value', 'Unit', 'Timestamp'],
    [date, 'Metadata', 'schema', 'healthmd.health_data', '', ''],
    [date, 'Metadata', 'schema_version', '7', '', ''],
    [date, 'Metadata', 'unit_system', scope.unit_system, '', ''],
    [date, 'Metadata', 'time_context.calendar_timezone', scope.calendar_timezone, '', ''],
    [date, 'Metadata', 'time_context.timestamp_timezone', 'UTC', '', ''],
    [date, 'Raw HealthKit', 'Raw Capture Status', scope.raw_capture_status, 'status', ''],
    [date, ...steps],
    [date, ...body],
    [],
  ];
  // All admitted cells use the exact ASCII vocabulary below. Preserve the
  // empty timestamp cell and final LF of the historical fallback.
  return encodeUtf8(rows.map(fields => fields.join(',')).join('\n'))!;
}

/** Private comparison of the archived v7 fallback CSV, using native SHA authority only. */
export async function planAppleV7HistoricalCsv(input: Uint8Array, sha256: AppleV7HistoricalSha256) {
  const request = await readAppleV7HistoricalRequest(input, schema, presentationKey);
  requireArchivedAppleV7Tuple(request);
  return prepareAppleV7HistoricalCsv(request)(sha256);
}

// Admit and prepare this body before receiving the host's hash capability.
export function prepareAppleV7HistoricalCsv(request: AppleV7HistoricalRequest) {
  const steps = ['Activity', 'Steps', request.steps, 'count', ''];
  const body = ['Body', 'Body Fat Percentage', String(request.bodyFat), 'percent', ''];
  if (!validPresentation(request.fields.get(presentationKey), steps, body)) {
    throw new AppleV7HistoricalJsonPlanFailure('invalid_request');
  }

  const artifactBytes = renderBody(request.date, steps, body);
  const relativePath = `${scope.base_directory}/${formatDirectory}/${request.date}.csv`;
  return async (sha256: AppleV7HistoricalSha256) => {
    const item = await identifyAppleV7HistoricalArtifact(
      request, relativePath, 'text/csv; charset=utf-8', 'overwrite', artifactBytes, sha256,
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
