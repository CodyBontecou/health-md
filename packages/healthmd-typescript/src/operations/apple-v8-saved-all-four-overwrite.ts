import { createAppleV8StepsSemanticSession } from '../domain/android-frozen-sdk.js';
import { lookupJsonPointer } from '../encoding/json-pointer.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import { renderAppleV8DailyJsonShadow } from '../render/apple-v8-daily-json-shadow.js';
import { prepareAppleV8StepsMarkdownBody, renderAppleV8StepsMarkdown } from '../render/apple-v8-steps-markdown.js';
import {
  appleArchivedIdentifier, identifyAppleArchivedArtifact, type AppleArchivedSha256,
} from './internal/apple-archived-artifact-frame.js';
import { matchesAppleFallbackPresentation as matchesFrame } from './internal/apple-fallback-bases.js';

const schema = 'healthmd.private_apple_v8_saved_all_four_overwrite';
const profile = 'apple_health_data_v8';
const publicSchema = 'healthmd.health_data';
const registry = '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99';
const date = '2026-03-15';
const rawCaptureStatus = 'not_requested';
const requestLimit = 8192;
const frameLimit = 4096;
const dependencies = { json: losslessJson, scalars: exactScalars, yieldToHost: async () => {} };
const frontmatter = {
  date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data',
} as const;
const paths = {
  base_directory: 'Health', bases_suffix: '-bases', filename_template: '{date}', folder_template: '',
  format_folders: { csv: '', json: '', markdown: '', obsidian_bases: '' }, rollup_directory: 'Rollups',
} as const;
const pin = {
  engine: 'shadow', profile, public_schema: publicSchema, public_schema_version: 8, core_api_version: 4,
  semantic_input_version: 1, canonical_model_version: 1, render_input_version: 1, artifact_plan_version: 1,
  registry_version: 1, registry_sha256: registry, semantic_profile_revision: 1, render_profile_revision: 2,
  core_source_revision: '6cfa43aed03ee4fea7af55e17680e5ae6b43e27b', calendar_time_zone: 'UTC',
} as const;
const files = [
  ['.csv', 'text/csv; charset=utf-8'], ['.json', 'application/json'],
  ['.md', 'text/markdown; charset=utf-8'], ['-bases.md', 'text/markdown; charset=utf-8'],
] as const;

type FailureCode = 'invalid_request' | 'request_too_large' | 'hash_unavailable';
type ExactValue = Parameters<typeof matchesFrame>[1];

export class AppleV8SavedAllFourOverwriteFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AppleV8SavedAllFourOverwriteFailure';
  }
}

function invalid(): never {
  throw new AppleV8SavedAllFourOverwriteFailure('invalid_request');
}

function text(value: JsonValue, pointer: string): string {
  const field = lookupJsonPointer(value, pointer);
  if (field?.kind !== 'string') invalid();
  return field.value;
}

async function parse(bytes: Uint8Array, maximumBytes: number): Promise<JsonValue> {
  const result = await losslessJson.parse(bytes, { maximumBytes, yieldToHost: dependencies.yieldToHost });
  if (result.ok) return result.value;
  if (result.reason === 'too_large') throw new AppleV8SavedAllFourOverwriteFailure('request_too_large');
  return invalid();
}

function utf8(raw: string): Uint8Array {
  if (raw.length > frameLimit) throw new AppleV8SavedAllFourOverwriteFailure('request_too_large');
  const bytes = encodeUtf8(raw) ?? invalid();
  if (bytes.byteLength > frameLimit) throw new AppleV8SavedAllFourOverwriteFailure('request_too_large');
  return bytes;
}

// Only applied to the reducer's own generated AST, whose counters are exact integers.
function semanticResultShape(value: JsonValue): ExactValue {
  switch (value.kind) {
    case 'null': return null;
    case 'boolean':
    case 'string': return value.value;
    case 'number': return BigInt(value.lexeme);
    case 'array': return value.items.map(semanticResultShape);
    case 'object': return Object.fromEntries(value.entries.map(entry => [entry.key, semanticResultShape(entry.value)]));
  }
}

function renderConfig(requestId: string, sessionId: string) {
  return {
    schema: 'healthmd.render_session_config', profile, profile_revision: 1, canonical_model_version: 1,
    artifact_plan_version: 1, registry_sha256: registry, registry_version: 1,
    calendar_time_zone: 'UTC', render_input_version: 1, render_profile_revision: 2,
    request_id: requestId, session_id: sessionId, formats: ['csv', 'json', 'markdown', 'obsidian_bases'],
    write_mode: 'overwrite', api: null, rollups: null, locale: 'en-US', unit_system: 'metric',
    raw_capture_status: rawCaptureStatus, paths, frontmatter, custom_frontmatter: {}, disabled_frontmatter_keys: [],
    placeholder_frontmatter: [], group_by_category: true, include_metadata: true, include_platform_extensions: false,
    markdown: { bullet: '-', custom_template: null, include_summary: true, section_header_level: 2, use_emoji: false },
  } as const;
}

function projection(decimal: string, steps: bigint) {
  const typedText = (value: string) => ({ value_type: 'string', value });
  const typedNumber = (value: string) => ({ value_type: 'number', decimal: value });
  const fields = (entries: Readonly<Record<string, ExactValue>>) => ({
    value_type: 'object', entries: Object.entries(entries).map(([key, value]) => ({ key, value })),
  });
  const json = fields({
    activity: fields({ steps: typedNumber(decimal) }), date: typedText(date), raw_capture_status: typedText(rawCaptureStatus),
    schema: typedText(publicSchema), schema_version: typedNumber('8'),
    time_context: fields({ calendar_timezone: typedText('UTC'), timestamp_timezone: typedText('UTC') }),
    type: typedText('health-data'), unit_system: typedText('metric'), units: fields({ steps: typedText('steps') }),
  });
  const formatted = decimal.replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
  const markdown = {
    lines: [`# Health Data — ${date}`, '', `${formatted} steps`, '', '## Activity', '', `- **Steps:** ${formatted}`],
    trailing_newline: true,
  };
  const rows = [
    ...[
      ['schema', publicSchema], ['schema_version', '8'], ['unit_system', 'metric'],
      ['time_context.calendar_timezone', 'UTC'], ['time_context.timestamp_timezone', 'UTC'],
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
      csv_rows: rows.map(cells => ({ cells })), json_root: json, markdown_body: markdown, semantic_output_keys: ['steps'],
    },
  } as const;
  return { day, json, markdown, rows };
}

async function prepare(request: JsonValue, requestId: string, sessionId: string) {
  const frames = {
    semantic_configuration: text(request, '/semantic_configuration'),
    semantic_batch: text(request, '/semantic_batch'),
    semantic_result: text(request, '/semantic_result'),
    render_configuration: text(request, '/render_configuration'),
    render_batch: text(request, '/render_batch'),
  };
  if (!matchesFrame(request, { schema, version: 1, request_id: requestId, session_id: sessionId, pin, ...frames })) invalid();
  const semConfig = utf8(frames.semantic_configuration);
  const semBatch = utf8(frames.semantic_batch);
  const [semInput, nativeResult, configuration, batch] = await Promise.all([
    parse(semConfig, frameLimit), parse(utf8(frames.semantic_result), frameLimit),
    parse(utf8(frames.render_configuration), frameLimit), parse(utf8(frames.render_batch), frameLimit),
  ]);
  if (text(semInput, '/session_id') !== sessionId || !matchesFrame(configuration, renderConfig(requestId, sessionId))) invalid();
  const semantic = await createAppleV8StepsSemanticSession(semConfig, dependencies);
  const result = await semantic.processBatch(semBatch, { isCancelled: () => false });
  if (!matchesFrame(nativeResult, semanticResultShape(result))) invalid();
  const decimal = text(result, '/days/0/values/0/value/number/decimal');
  const steps = exactScalars.parseI64(decimal);
  if (steps === undefined || steps < 1n || steps.toString() !== decimal) invalid();

  const owned = projection(decimal, steps);
  if (!matchesFrame(batch, {
    schema: 'healthmd.render_input', session_id: sessionId, batch_index: 0, final_batch: true,
    render_input_version: 1, days: [owned.day],
  })) invalid();
  const csv = encodeUtf8(['Date,Category,Metric,Value,Unit,Timestamp', ...owned.rows.map(cells => cells.join(',')), ''].join('\n'))!;
  const json = await renderAppleV8DailyJsonShadow(utf8(JSON.stringify({
    profile, document: owned.json, semantic_output_keys: ['steps'],
  })));
  const markdown = renderAppleV8StepsMarkdown(date, decimal, prepareAppleV8StepsMarkdownBody(owned.markdown));
  // On this default Steps-only scope the two Rust frontmatter surfaces agree
  // through the closing LF. Only Markdown adds a separator LF and native body.
  const bases = renderAppleV8StepsMarkdown(date, decimal, new Uint8Array()).slice(0, -1);
  return [csv, json, markdown, bases] as const;
}

/** Compare one archived native v8 Steps four-format overwrite, before any destination access. */
export async function planAppleV8SavedAllFourOverwrite(input: Uint8Array, sha256: AppleArchivedSha256) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > requestLimit) throw new AppleV8SavedAllFourOverwriteFailure('request_too_large');
  const request = await parse(new Uint8Array(input), requestLimit);
  const requestId = text(request, '/request_id');
  const sessionId = text(request, '/session_id');
  const requestIdBytes = appleArchivedIdentifier(requestId, invalid);
  const sessionIdBytes = appleArchivedIdentifier(sessionId, invalid);
  let artifactBytes: Awaited<ReturnType<typeof prepare>>;
  try {
    artifactBytes = await prepare(request, requestId, sessionId);
  } catch (error) {
    if (error instanceof AppleV8SavedAllFourOverwriteFailure) throw error;
    invalid();
  }
  const authority = { profile, requestIdBytes, sessionIdBytes, unavailable: () => {
    throw new AppleV8SavedAllFourOverwriteFailure('hash_unavailable');
  } } as const;
  const items = [];
  for (const [index, [suffix, media]] of files.entries()) {
    const path = `${paths.base_directory}/${date}${suffix}`;
    items.push(await identifyAppleArchivedArtifact(authority, path, media, 'overwrite', artifactBytes[index]!, sha256));
  }
  return {
    plan: { schema: 'healthmd.artifact_plan', artifact_plan_version: 1, request_id: requestId, session_id: sessionId,
      profile, items, total_byte_count: items.reduce((sum, item) => sum + item.byte_count, 0) },
    artifactBytes,
  } as const;
}
