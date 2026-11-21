import { matchesAppleFallbackPresentation, renderAppleFallbackBases } from './internal/apple-fallback-bases.js';
import { identifyAppleArchivedArtifact } from './internal/apple-archived-artifact-frame.js';
import {
  AppleV7HistoricalJsonPlanFailure,
  appleV7HistoricalScope as scope,
  readAppleV7HistoricalRequest,
  requireArchivedAppleV7Tuple,
  type AppleV7HistoricalRequest,
  type AppleV7HistoricalSha256,
} from './internal/apple-v7-historical-plan.js';

const schema = 'healthmd.apple_v7_historical_daily_bases_comparison';
const presentationKey = 'bases_presentation';
const formatDirectory = 'Bases';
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

/** Private comparison of one archived Apple v7 Bases artifact using the native SHA capability. */
export async function planAppleV7HistoricalBases(input: Uint8Array, sha256: AppleV7HistoricalSha256) {
  const request = await readAppleV7HistoricalRequest(input, schema, presentationKey);
  requireArchivedAppleV7Tuple(request);
  return prepareAppleV7HistoricalBases(request)(sha256);
}

// Admit and prepare this body before receiving the host's hash capability.
export function prepareAppleV7HistoricalBases(request: AppleV7HistoricalRequest) {
  const native = presentation(request.steps, String(request.bodyFat));
  if (!matchesAppleFallbackPresentation(request.fields.get(presentationKey), native)) {
    throw new AppleV7HistoricalJsonPlanFailure('invalid_request');
  }
  const artifactBytes = renderAppleFallbackBases(7, {
    ownerDate: request.date,
    calendarTimezone: scope.calendar_timezone,
    rawCaptureStatus: scope.raw_capture_status,
    frontmatter: native.frontmatter,
    customFrontmatter: native.custom_frontmatter,
    placeholder: native.placeholder_frontmatter[0],
    steps: native.metrics[0],
    bodyFat: native.metrics[1],
  });
  // The archived Bases folder differs from Markdown, so the suffix is unused.
  const relativePath = `${scope.base_directory}/${native.format_directory}/${request.date}.md`;
  return async (sha256: AppleV7HistoricalSha256) => {
    const item = await identifyAppleArchivedArtifact({
      profile: scope.profile,
      requestIdBytes: request.requestIdBytes,
      sessionIdBytes: request.sessionIdBytes,
      unavailable: () => { throw new AppleV7HistoricalJsonPlanFailure('hash_unavailable'); },
    }, relativePath, 'text/markdown; charset=utf-8', 'overwrite', artifactBytes, sha256,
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
