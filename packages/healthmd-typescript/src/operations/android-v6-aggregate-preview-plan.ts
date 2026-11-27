import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { ExactNumber, JsonValue } from '../encoding/types.js';
import { compareStrings, encodeUtf8 } from '../encoding/utf8.js';
import { calendarZoneTableIds } from '../generated/calendar-zone-table-ids.js';
import { renderKotlinOrderedJson } from '../render/kotlin-ordered-json.js';
import { DAILY_SHADOW_LIMITS, type ShadowSha256Port } from './android-frozen-daily-shadow.types.js';
import {
  AndroidV6WakeDatePreviewJsonFailure, expandWakeDateV6MarkdownTemplate, identifyWakeDateV6PreviewArtifact,
  wakeDateV6Authority, wakeDateV6FormatOrder,
  wakeDateV6IdentityBytes, wakeDateV6PreviewPlan, type WakeDateV6PreviewArtifact, type WakeDateV6PreviewFormat,
} from './android-v6-wake-date-preview-json-plan.js';

export const MAX_ANDROID_V6_AGGREGATE_BATCH_BYTES = 65_536;

const zones = new Set(calendarZoneTableIds.map(([id]) => id));
const categoryEmojis = new Map([
  ['sleep', '😴 '], ['activity', '🏃 '], ['heart', '❤️ '], ['respiratory', ''], ['vitals', '🩺 '], ['body', '📏 '],
]);
type Fields = ReadonlyMap<string, JsonValue>;
type Literal = string | number | boolean | null;

function invalid(): never {
  throw new AndroidV6WakeDatePreviewJsonFailure('invalid_request');
}
function tooLarge(): never {
  throw new AndroidV6WakeDatePreviewJsonFailure('request_too_large');
}
function object(value: JsonValue | undefined): Fields {
  if (value?.kind !== 'object') return invalid();
  const fields = new Map(value.entries.map(({ key, value }) => [key, value]));
  if (fields.size !== value.entries.length) return invalid();
  return fields;
}
function array(value: JsonValue | undefined): readonly JsonValue[] {
  if (value?.kind !== 'array') return invalid();
  return value.items;
}
function text(value: JsonValue | undefined): string {
  if (value?.kind !== 'string') return invalid();
  return value.value;
}
function flag(value: JsonValue | undefined): boolean {
  if (value?.kind !== 'boolean') return invalid();
  return value.value;
}
function number(value: JsonValue | undefined): string {
  if (value?.kind !== 'number') return invalid();
  const exact = exactScalars.parseSerdeNumber(value.lexeme);
  const canonical = exact && exactScalars.formatSerdeNumber(exact);
  return canonical ?? invalid();
}
function publicNumber(token: string): ExactNumber {
  // Successor render v2 reparses decimal, exponent and negative-zero tokens as f64.
  if (/[.eE]/u.test(token) || token === '-0') {
    const bits = exactScalars.binary64Bits(Number(token));
    return bits === undefined ? invalid() : { representation: 'binary64', bits };
  }
  return exactScalars.parseSerdeNumber(token) ?? invalid();
}

function semanticNumber(source: JsonValue | undefined, key: string, presented: ExactNumber): ExactNumber {
  const field = object(source);
  expect(field, { output_key: key });
  const value = object(field.get('value'));
  expect(value, { value_type: 'number' });
  const number = object(value.get('number'));
  const representation = text(number.get('representation'));
  if (representation === 'binary64') {
    const bits = text(number.get('bits'));
    if (presented.representation !== 'binary64' || bits !== presented.bits) invalid();
    return { representation, bits };
  }
  if (representation !== 'signed_integer' && representation !== 'unsigned_integer') invalid();
  const decimal = text(number.get('decimal'));
  const integer = representation === 'signed_integer' ? exactScalars.parseI64(decimal) : exactScalars.parseU64(decimal);
  if (integer === undefined || presented.representation === 'binary64' || presented.decimal !== decimal) invalid();
  return { representation, decimal };
}

function expect(fields: Fields, expected: Record<string, Literal>): void {
  for (const [key, literal] of Object.entries(expected)) {
    const value = fields.get(key);
    if (typeof literal === 'number' ? value?.kind !== 'number' || value.lexeme !== String(literal)
      : literal === null ? value?.kind !== 'null' : (value?.kind !== 'string' && value?.kind !== 'boolean') || value.value !== literal) invalid();
  }
}
async function parseFrame(bytes: Uint8Array, maximumBytes: number, yieldToHost: () => Promise<void>): Promise<Fields> {
  if (bytes.length > maximumBytes) return tooLarge();
  const result = await losslessJson.parse(bytes, { maximumBytes, yieldToHost });
  return result.ok ? object(result.value) : invalid();
}

function readConfig(fields: Fields) {
  const authority = wakeDateV6Authority;
  expect(fields, {
    schema: 'healthmd.render_session_config', render_input_version: authority.render_input_version,
    artifact_plan_version: authority.artifact_plan_version, canonical_model_version: authority.canonical_model_version,
    registry_version: authority.registry_version, registry_sha256: authority.registry_sha256,
    profile_revision: authority.profile_revision, render_profile_revision: authority.render_profile_revision,
    profile: authority.profile, locale: 'en-US', include_platform_extensions: false, raw_capture_status: 'not_requested',
    write_mode: 'overwrite', rollups: null, api: null,
  });
  const requestId = text(fields.get('request_id'));
  const sessionId = text(fields.get('session_id'));
  const requestIdBytes = wakeDateV6IdentityBytes(requestId);
  const sessionIdBytes = wakeDateV6IdentityBytes(sessionId);
  const zone = text(fields.get('calendar_time_zone'));
  if (!zones.has(zone)) invalid();
  if (!['metric', 'imperial'].includes(text(fields.get('unit_system')))) invalid();
  const selected = array(fields.get('formats')).map(text);
  const formats = wakeDateV6FormatOrder.filter(format => selected.includes(format));
  if (!formats.length || formats.length !== selected.length) invalid();

  const paths = object(fields.get('paths'));
  expect(paths, { folder_template: '', rollup_directory: 'rollups', bases_suffix: '-bases' });
  expect(object(paths.get('format_folders')), { markdown: '', obsidian_bases: '', json: '', csv: '' });
  const basename = text(paths.get('filename_template'));
  if (!basename || /[/{}]/u.test(basename)) invalid();
  const directory = text(paths.get('base_directory'));
  const markdown = object(fields.get('markdown'));
  const bullet = text(markdown.get('bullet'));
  if (!['-', '*', '+'].includes(bullet)) invalid();
  const headingLevel = Number(number(markdown.get('section_header_level')));
  if (!Number.isInteger(headingLevel) || headingLevel < 1 || headingLevel > 6) invalid();
  const template = markdown.get('custom_template');
  const customTemplate = template?.kind === 'null' ? null : text(template);

  const frontmatter = object(fields.get('frontmatter'));
  const custom = object(fields.get('custom_frontmatter'));
  return {
    requestId, sessionId, requestIdBytes, sessionIdBytes, zone, formats, layout: { basename, directory },
    includeMetadata: flag(fields.get('include_metadata')),
    groupByCategory: flag(fields.get('group_by_category')), bullet, heading: '#'.repeat(headingLevel),
    includeSummary: flag(markdown.get('include_summary')), useEmoji: flag(markdown.get('use_emoji')), customTemplate,
    dateKey: flag(frontmatter.get('include_date')) ? text(frontmatter.get('date_key')) : null,
    typeKey: flag(frontmatter.get('include_type')) ? text(frontmatter.get('type_key')) : null,
    typeValue: text(frontmatter.get('type_value')),
    customEntries: [...custom].sort(([left], [right]) => compareStrings(left, right))
      .map(([key, value]) => [key, text(value)] as const),
    placeholders: array(fields.get('placeholder_frontmatter')).map(text).filter(key => !custom.has(key)),
    disabled: new Set(array(fields.get('disabled_frontmatter_keys')).map(text)),
  };
}
type Config = ReturnType<typeof readConfig>;

function readDay(batch: Fields, config: Config, semantic?: WakeDateV6SemanticBinding) {
  expect(batch, { schema: 'healthmd.render_input', render_input_version: wakeDateV6Authority.render_input_version,
    session_id: config.sessionId, batch_index: 0, final_batch: true });
  const days = array(batch.get('days'));
  if (days.length !== 1) invalid();
  const day = object(days[0]);
  expect(day, { archive_diagnostics: null, daily_note: null });
  if (day.has('native_details') && day.get('native_details')?.kind !== 'null') invalid();
  for (const key of ['bases_frontmatter_fields', 'bases_frontmatter_blocks', 'extensions', 'individual_entries']) {
    if (array(day.get(key)).length !== 0) invalid();
  }
  const date = text(day.get('owner_date'));
  if (parseAgentDataStoredDate(date)?.text !== date) invalid();
  const title = text(day.get('title'));
  const seenKeys = new Set<string>();
  const renderMetrics = array(day.get('metrics'));
  if (semantic && semantic.values.length !== renderMetrics.length) invalid();
  const metrics = renderMetrics.map((value, index) => {
    const metric = object(value);
    expect(metric, { ordinal: index });
    const key = text(metric.get('output_key'));
    const category = text(metric.get('category_id'));
    if (!/^[a-z][a-z0-9_]*$/u.test(key) || seenKeys.has(key) || !categoryEmojis.has(category)) invalid();
    seenKeys.add(key);
    const fieldPath = array(metric.get('json_path')).map(text);
    if (fieldPath.length !== 2 || fieldPath[0] !== category || fieldPath[1] !== key) invalid();
    const nativeDisplay = text(metric.get('display_value'));
    const publicValue = metric.get('public_value');
    if (publicValue?.kind !== 'number') invalid();
    const presented = publicNumber(publicValue.lexeme);
    const projected = semantic ? semanticNumber(semantic.values[index], key, presented) : presented;
    const canonical = exactScalars.formatSerdeNumber(projected) ?? invalid();
    const timestamp = metric.get('timestamp');
    const instant = timestamp?.kind === 'null' ? '' : text(timestamp);
    const clock = (key === 'sleep_bedtime' || key === 'sleep_wake') && instant !== '';
    // Kotlin preserves its original Double.toString spelling in CSV and frontmatter.
    if (semantic && !clock && nativeDisplay !== publicValue.lexeme) invalid();
    const display = semantic && !clock && projected.representation !== 'binary64' ? canonical : nativeDisplay;
    const unit = text(metric.get('unit'));
    const presentation = metric.get('human_presentation');
    const human = presentation === undefined ? null : object(presentation);
    return {
      key, category, display, unit, categoryLabel: text(metric.get('category_label')), label: text(metric.get('label')),
      frontmatterKey: text(metric.get('frontmatter_key')), value: canonical,
      humanValue: human === null ? display : text(human.get('display_value')),
      humanUnit: human === null ? unit : text(human.get('unit')),
      timestamp: instant,
    };
  });

  const documents = object(day.get('profile_documents'));
  expect(documents, { markdown_body: null, csv_rows: null });
  const keys = array(documents.get('semantic_output_keys')).map(text);
  if (config.formats.includes('json')) {
    if (new Set(keys).size !== keys.length || keys.length !== seenKeys.size || keys.some(key => !seenKeys.has(key))) invalid();
  } else {
    if (keys.length !== 0) invalid();
    expect(documents, { json_root: null });
  }
  return { date, title, metrics, json: documents.get('json_root') };
}
type Day = ReturnType<typeof readDay>;

function enabled(config: Config, metric: Pick<Day['metrics'][number], 'key' | 'frontmatterKey'>): boolean {
  return !config.disabled.has(metric.key) && !config.disabled.has(metric.frontmatterKey);
}
function schemaFields(): [string, string][] {
  return [['schema', wakeDateV6Authority.public_schema],
    ['schema_version', String(wakeDateV6Authority.public_schema_version)], ['schema_profile', wakeDateV6Authority.public_profile]];
}
function timeFields(zone: string): [string, string][] {
  return [['calendar_timezone', zone], ['timestamp_timezone', wakeDateV6Authority.timestamp_timezone],
    ['sleep_day_attribution', wakeDateV6Authority.sleep_day_attribution], ['sleep_owner_day_rule', wakeDateV6Authority.sleep_owner_day_rule],
    ['sleep_interval_clipping', wakeDateV6Authority.sleep_interval_clipping]];
}
function renderCsv(config: Config, day: Day): string {
  const row = (cells: string[]) => cells.map(cell => /[,"\r\n]/u.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell).join(',');
  const metadata: [string, string][] = [...schemaFields(), ['unit_system', wakeDateV6Authority.unit_system],
    ...timeFields(config.zone).map(([name, value]): [string, string] => ['time_context.' + name, value])];
  return ['Date,Category,Metric,Value,Unit,Timestamp',
    ...metadata.map(([key, value]) => row([day.date, 'Metadata', key, value, '', ''])),
    ...day.metrics.map(metric => row([day.date, metric.categoryLabel, metric.label, metric.display, metric.unit, metric.timestamp])),
  ].join('\n') + '\n';
}
function renderFrontmatter(config: Config, day: Day): string {
  const lines = [...schemaFields().map(([key, value]) => `${key}: ${value}`), 'time_context:',
    ...timeFields(config.zone).map(([key, value]) => `  ${key}: ${value}`)];
  if (config.dateKey !== null) lines.push(`${config.dateKey}: ${day.date}`);
  if (config.typeKey !== null) lines.push(`${config.typeKey}: ${config.typeValue}`);
  for (const [key, value] of config.customEntries) lines.push(`${key}: ${value}`);
  for (const key of config.placeholders) lines.push(`${key}: `);
  for (const metric of day.metrics) {
    const { frontmatterKey, display } = metric;
    if (enabled(config, metric)) {
      lines.push(`${frontmatterKey}:${display.includes('\n') ? '\n' : ' '}${display}`);
    }
  }
  return ['---', ...lines, '---', ''].join('\n');
}
function markdownPreamble(config: Config, day: Day): string {
  if (config.includeMetadata) return renderFrontmatter(config, day) + '\n';
  const facts = day.metrics.filter(metric => metric.category === 'sleep' && enabled(config, metric))
    .sort((left, right) => compareStrings(left.key, right.key))
    .map(metric => JSON.stringify(metric.key) + ':' + metric.value).join(',');
  return '> Health.md sleep attribution: `morning_ends` (Morning ends); whole sessions by wake-up date.\n' +
    `> Profile: \`android-sleep-v6\`; calendar timezone: \`${config.zone}\`; timestamp timezone: \`UTC\`; owner rule: \`session_end_date\`; clipping: \`none\`.\n\n` +
    `> Sleep summary facts: \`{${facts}}\`\n\n`;
}
function renderMarkdown(config: Config, day: Day): string {
  const lines = [`# Health Data — ${day.title}`];
  if (config.includeSummary && day.metrics.length > 0) lines.push('', `${day.metrics.length} metrics recorded.`);
  const categories = new Map<string, { label: string; lines: string[] }>();
  const flatLines = day.metrics.map(metric => {
    const line = `**${metric.label}:** ${metric.humanValue}${metric.humanUnit ? ' ' + metric.humanUnit : ''}`;
    let category = categories.get(metric.category);
    if (category === undefined) {
      category = { label: metric.categoryLabel, lines: [] };
      categories.set(metric.category, category);
    }
    category.lines.push(line);
    return line;
  });
  if (config.groupByCategory) {
    for (const [id, { label, lines: metrics }] of categories) {
      lines.push('', `${config.heading} ${config.useEmoji ? categoryEmojis.get(id)! : ''}${label}`,
        ...metrics.map(line => config.bullet + ' ' + line));
    }
  } else lines.push('', config.heading + ' Metrics', ...flatLines.map(line => config.bullet + ' ' + line));
  const standard = lines.join('\n') + '\n';
  const body = config.customTemplate === null ? standard : expandWakeDateV6MarkdownTemplate(
    config.customTemplate, day.date, standard, new Map([...categories].map(([id, group]) => [id, group.lines])),
  );
  return markdownPreamble(config, day) + body;
}
function render(format: WakeDateV6PreviewFormat, config: Config, day: Day): string {
  switch (format) {
    case 'json': return renderKotlinOrderedJson(day.json, invalid);
    case 'csv': return renderCsv(config, day);
    case 'obsidian_bases': return renderFrontmatter(config, day);
    case 'markdown': return renderMarkdown(config, day);
  }
}

export interface WakeDateV6SemanticBinding {
  readonly sessionId: string;
  readonly ownerDate: string;
  readonly calendarTimezone: string;
  readonly values: readonly JsonValue[];
}

/** Render a single scoped native-owned v6 day. The caller retains semantic and publication authority. */
export async function planAndroidV6AggregatePreview(
  configuration: Uint8Array, batch: Uint8Array, sha256: ShadowSha256Port, yieldToHost: () => Promise<void>,
  semantic?: WakeDateV6SemanticBinding,
) {
  const config = readConfig(await parseFrame(configuration, DAILY_SHADOW_LIMITS.renderConfigurationBytes, yieldToHost));
  const day = readDay(await parseFrame(batch, MAX_ANDROID_V6_AGGREGATE_BATCH_BYTES, yieldToHost), config, semantic);
  if (semantic && (semantic.sessionId !== config.sessionId ||
      semantic.ownerDate !== day.date || semantic.calendarTimezone !== config.zone)) invalid();
  const artifactBytes: Uint8Array[] = [];
  const items: WakeDateV6PreviewArtifact[] = [];
  let total = 0;
  for (const format of config.formats) {
    const content = encodeUtf8(render(format, config, day));
    if (content === undefined) invalid();
    total += content.length;
    if (content.length > DAILY_SHADOW_LIMITS.artifactBytes || total > DAILY_SHADOW_LIMITS.totalArtifactBytes) tooLarge();
    const item = await identifyWakeDateV6PreviewArtifact({ ...config, date: day.date }, format, content, sha256, config.layout);
    items.push(item);
    artifactBytes.push(content);
  }
  return { plan: wakeDateV6PreviewPlan(config, items), artifactBytes };
}
