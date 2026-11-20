import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import {
  AppleV7HistoricalJsonPlanFailure,
  appleV7HistoricalScope,
  identifyAppleV7HistoricalArtifact,
  type AppleV7HistoricalSha256,
} from './internal/apple-v7-historical-plan.js';

const maximumFrameBytes = 2_048;
const profile = appleV7HistoricalScope.profile;
const registrySha256 = appleV7HistoricalScope.registry_sha256;
const requestId = 'e62ad7c5-6da6-4ab1-a558-c7fdf3c37052';
const sessionId = '6d1ba5c6-ba19-4e5d-8b9a-aebb8f588c89';
const owner = '2026-03-02';
const end = '2026-03-08';
const periodId = '2026-W10';
const generatedAt = '2026-11-20T10:43:09Z';
const daysExpected = 7;
const daysCounted = 1;
const coverage = daysCounted / daysExpected * 100;
const statisticOrder = ['sum', 'daily_average', 'minimum_daily_value', 'maximum_daily_value', 'days_counted'] as const;
const presentation = {
  canonical_key: 'steps',
  category: 'Activity',
  display_name: 'Steps',
  key: 'steps',
  notes: 'Sum the daily values in the period. Daily averages divide by days with data, not calendar days.',
  unit: 'steps',
} as const;

type Value = null | string | number | boolean | readonly Value[] | { readonly [key: string]: Value };

function invalid(): never {
  throw new AppleV7HistoricalJsonPlanFailure('invalid_request');
}

function matches(actual: JsonValue | undefined, expected: Value): boolean {
  if (expected === null) return actual?.kind === 'null';
  if (typeof expected === 'string') return actual?.kind === 'string' && actual.value === expected;
  if (typeof expected === 'boolean') return actual?.kind === 'boolean' && actual.value === expected;
  if (typeof expected === 'number') return actual?.kind === 'number' && actual.lexeme === String(expected);
  if (Array.isArray(expected)) {
    return actual?.kind === 'array' && actual.items.length === expected.length &&
      expected.every((item, index) => matches(actual.items[index], item));
  }
  if (actual?.kind !== 'object') return false;
  const fields = new Map(actual.entries.map(({ key, value }) => [key, value]));
  const members = Object.entries(expected);
  return fields.size === actual.entries.length && fields.size === members.length &&
    members.every(([key, value]) => matches(fields.get(key), value));
}

function at(actual: JsonValue | undefined, path: readonly (string | number)[]): JsonValue | undefined {
  for (const key of path) {
    actual = typeof key === 'number'
      ? (actual?.kind === 'array' ? actual.items[key] : undefined)
      : (actual?.kind === 'object' ? actual.entries.find(entry => entry.key === key)?.value : undefined);
  }
  return actual;
}

async function parseFrame(frame: Uint8Array): Promise<JsonValue> {
  if (!(frame instanceof Uint8Array)) invalid();
  if (frame.byteLength > maximumFrameBytes) throw new AppleV7HistoricalJsonPlanFailure('request_too_large');
  const parsed = await losslessJson.parse(new Uint8Array(frame), {
    maximumBytes: maximumFrameBytes,
    yieldToHost: async () => {},
  });
  if (!parsed.ok || parsed.value.kind !== 'object') invalid();
  return parsed.value;
}

type CountNumber = { readonly representation: 'unsigned_integer'; readonly decimal: string }
  | { readonly representation: 'binary64'; readonly bits: string };

function countValue(number: CountNumber) {
  return { number, unit: { id: 'count' }, value_type: 'number' } as const;
}

function unsigned(decimal: string) {
  return countValue({ decimal, representation: 'unsigned_integer' });
}

const configurationShape = {
  api: null,
  artifact_plan_version: 1,
  calendar_time_zone: 'UTC',
  canonical_model_version: 1,
  custom_frontmatter: {},
  disabled_frontmatter_keys: [],
  formats: ['json', 'markdown'],
  frontmatter: { date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data' },
  group_by_category: true,
  include_metadata: true,
  include_platform_extensions: false,
  locale: 'en-US',
  markdown: { bullet: '-', custom_template: null, include_summary: true, section_header_level: 2, use_emoji: false },
  paths: {
    base_directory: 'Health',
    bases_suffix: '-bases',
    filename_template: '{date}',
    folder_template: '',
    format_folders: { csv: '', json: '', markdown: '', obsidian_bases: '' },
    rollup_directory: 'Rollups',
  },
  placeholder_frontmatter: [],
  profile,
  profile_revision: 1,
  raw_capture_status: 'not_requested',
  registry_sha256: registrySha256,
  registry_version: 1,
  render_input_version: 1,
  render_profile_revision: 1,
  request_id: requestId,
  rollups: { generated_at: generatedAt, metrics: { steps: { ...presentation, statistic_order: statisticOrder } } },
  schema: 'healthmd.render_session_config',
  session_id: sessionId,
  unit_system: 'metric',
  write_mode: 'overwrite',
} as const;

function batchShape(steps: number) {
  return {
    batch_index: 0,
    days: [{
      archive_diagnostics: {
        capture_status: 'not_requested', integrity_warning_count: 0, query_failure_count: 0,
        record_count: 0, record_schema: null, record_schema_version: null,
      },
      bases_frontmatter_blocks: [], bases_frontmatter_fields: [], daily_note: null,
      extensions: [], individual_entries: [], owner_date: owner, title: owner,
      metrics: [{
        category_id: 'activity', category_label: presentation.category, display_value: String(steps),
        frontmatter_key: presentation.key, json_path: ['activity', 'steps'], label: presentation.display_name,
        ordinal: 0, output_key: 'steps', public_value: steps, timestamp: null, unit: presentation.unit,
      }],
    }],
    final_batch: true,
    render_input_version: 1,
    schema: 'healthmd.render_input',
    session_id: sessionId,
  } as const;
}

function semanticShape(steps: string, averageBits: string) {
  return {
    canonical_model_version: 1,
    core_api_version: 3,
    days: [{
      owner_date: owner,
      values: [{
        aggregation: 'pass_through', output_key: 'steps', semantic_id: 'steps',
        source_record_ids: [`apple-daily-${owner}-steps`], value: unsigned(steps),
      }],
    }],
    next_batch_index: 1,
    profile,
    profile_revision: 1,
    records_accepted: 1,
    records_filtered: 0,
    registry_sha256: registrySha256,
    retained_extensions: [],
    rollups: [{
      calendar_time_zone: 'UTC', end_date: end, period: 'iso_week', source_dates: [owner], start_date: owner,
      values: [{
        days_counted: daysCounted, output_key: 'steps', primary_value: unsigned(steps), rule: 'sum',
        statistics: {
          average_of_daily_values: countValue({ bits: averageBits, representation: 'binary64' }),
          days_counted: unsigned(String(daysCounted)),
          latest: unsigned(steps),
          maximum_daily_value: unsigned(steps),
          minimum_daily_value: unsigned(steps),
          sum: unsigned(steps),
        },
      }],
    }],
    schema: 'healthmd.semantic_result',
    semantic_input_version: 1,
    session_id: sessionId,
    state: 'completed',
  } as const;
}

function groupInteger(decimal: string): string {
  return decimal.replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
}

function weeklyJson(primary: string, statistics: readonly { name: string; value: string }[]): Uint8Array {
  // These bounded keys follow the retained Foundation-compatible ordering.
  const metric = {
    canonical_key: presentation.canonical_key,
    category: presentation.category,
    days_counted: daysCounted,
    display_name: presentation.display_name,
    key: presentation.key,
    notes: presentation.notes,
    primary_value: primary,
    rule: 'sum',
    statistics,
    unit: presentation.unit,
  };
  const output = {
    categories: { [presentation.category]: [metric] },
    coverage_percent: coverage,
    days_counted: daysCounted,
    days_expected: daysExpected,
    end_date: end,
    generated_at: generatedAt,
    metrics: [metric],
    period_id: periodId,
    rollup_period: 'weekly',
    rollup_rules_version: 7,
    schema: 'healthmd.rollup_summary',
    schema_version: 7,
    source_dates: [owner],
    source_schema: 'healthmd.health_data',
    source_schema_version: 7,
    start_date: owner,
    type: 'health_rollup',
    units: { [presentation.key]: presentation.unit },
  };
  return encodeUtf8(JSON.stringify(output, null, 2).replace(/^( +"[A-Za-z_]+"):/gmu, '$1 :') + '\n')!;
}

function weeklyMarkdown(primary: string, statistics: readonly { name: string; value: string }[]): Uint8Array {
  const displayCoverage = coverage.toFixed(2);
  return encodeUtf8([
    '---',
    'schema: healthmd.rollup_summary',
    'schema_version: 7',
    'type: health_rollup',
    'rollup_period: weekly',
    `period_id: ${periodId}`,
    `start_date: ${owner}`,
    `end_date: ${end}`,
    `days_expected: ${daysExpected}`,
    `days_counted: ${daysCounted}`,
    `coverage_percent: ${displayCoverage}`,
    'source_schema: healthmd.health_data',
    'source_schema_version: 7',
    'rollup_rules_version: 7',
    `generated_at: ${generatedAt}`,
    'source_dates:',
    `  - ${owner}`,
    'units:',
    `  ${presentation.key}: ${presentation.unit}`,
    '---', '',
    `# Weekly Health Summary — ${periodId}`, '',
    `Generated from ${daysCounted} HealthKit daily aggregate snapshot in this weekly period.`, '',
    '## Coverage', '',
    `- **Period:** ${owner} → ${end}`,
    `- **Days counted:** ${daysCounted} / ${daysExpected} (${displayCoverage}%)`,
    `- **Missing days:** ${daysExpected - daysCounted}`,
    '- **Rule source:** `_healthmd_data_dictionary.json` schema v7',
    `- **Source dates:** ${owner}`, '',
    `## ${presentation.category}`, '',
    '| Metric | Key | Value | Unit | Days | Rule |',
    '|---|---:|---:|---|---:|---|',
    `| ${presentation.display_name} | \`${presentation.key}\` | ${primary} | ${presentation.unit} | ${daysCounted}/${daysExpected} | sum |`, '',
    '<details>',
    `<summary>${presentation.category} statistics</summary>`, '',
    '| Key | Statistic | Value |',
    '|---|---:|---:|',
    ...statistics.map(({ name, value }) => `| \`${presentation.key}\` | ${name} | ${value} |`),
    '', '</details>', '',
    '## Roll-up notes', '',
    '- Missing daily values are ignored and reported through the days-counted columns.',
    '- Daily averages divide by days with data, not by calendar days.',
    '- Weighted workout metrics use daily workout duration when available, then fall back to unweighted daily values.',
    '- Summary files are derived artifacts and can be regenerated from HealthKit daily aggregates plus the data dictionary.',
    '',
  ].join('\n'))!;
}

/** Private comparison for the sealed native weekly steps operation. */
export async function planAppleV7WeeklySteps(
  configuration: Uint8Array,
  batch: Uint8Array,
  semanticResult: Uint8Array,
  sha256: AppleV7HistoricalSha256,
) {
  const [config, renderBatch, semantic] = await Promise.all([parseFrame(configuration), parseFrame(batch), parseFrame(semanticResult)]);
  if (!matches(config, configurationShape)) invalid();

  const rollupValue = at(semantic, ['rollups', 0, 'values', 0]);
  const decimal = at(rollupValue, ['primary_value', 'number', 'decimal']);
  const bits = at(rollupValue, ['statistics', 'average_of_daily_values', 'number', 'bits']);
  if (decimal?.kind !== 'string' || bits?.kind !== 'string') invalid();
  const count = exactScalars.parseU64(decimal.value);
  const average = exactScalars.binary64FromBits(bits.value);
  if (count !== 4_321n || average === undefined || !Object.is(average, Number(count)) ||
      !matches(renderBatch, batchShape(Number(count))) ||
      !matches(semantic, semanticShape(decimal.value, bits.value))) invalid();

  const primary = groupInteger(decimal.value);
  const statistics = statisticOrder.map(name => {
    const semanticName = name === 'daily_average' ? 'average_of_daily_values' : name;
    const path = name === 'daily_average' ? 'bits' : 'decimal';
    const source = at(rollupValue, ['statistics', semanticName, 'number', path]);
    if (source?.kind !== 'string') invalid();
    return { name, value: groupInteger(name === 'daily_average' ? String(average) : source.value) };
  });
  const json = weeklyJson(primary, statistics);
  const markdown = weeklyMarkdown(primary, statistics);
  const identity = { requestIdBytes: encodeUtf8(requestId)!, sessionIdBytes: encodeUtf8(sessionId)! };
  const prefix = `${configurationShape.paths.base_directory}/${configurationShape.paths.rollup_directory}/Weekly/${periodId}`;
  const items = [
    await identifyAppleV7HistoricalArtifact(identity, prefix + '.json', 'application/json', 'overwrite', json, sha256),
    await identifyAppleV7HistoricalArtifact(identity, prefix + '.md', 'text/markdown; charset=utf-8', 'overwrite', markdown, sha256),
  ] as const;
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 1,
      request_id: requestId,
      session_id: sessionId,
      profile,
      items,
      total_byte_count: json.length + markdown.length,
    } as const,
    artifactBytes: [json, markdown] as const,
  };
}
