import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { decodeUtf8, encodeUtf8 } from '../../encoding/utf8.js';

export function invalidDailyRequest(): never {
  throw Error('invalid_daily_json_request');
}

export function fields(value: JsonValue | undefined, count?: number) {
  if (value?.kind !== 'object' || (count !== undefined && value.entries.length !== count)) return invalidDailyRequest();
  const members = new Map(value.entries.map(({ key, value }) => [key, value]));
  if (members.size !== value.entries.length) return invalidDailyRequest();
  return members;
}

export function string(value: JsonValue | undefined) {
  if (value?.kind !== 'string') return invalidDailyRequest();
  const bytes = encodeUtf8(value.value);
  if (bytes === undefined || bytes.length > 65_536 || value.value.includes('\0')) return invalidDailyRequest();
  return value.value;
}

export function list(value: JsonValue | undefined, limit: number) {
  if (value?.kind !== 'array' || value.items.length > limit) return invalidDailyRequest();
  return value.items;
}

function flag(value: JsonValue | undefined) {
  if (value?.kind !== 'boolean') return invalidDailyRequest();
  return value.value;
}

function uint(value: JsonValue | undefined, maximum = 0xffff_ffffn) {
  if (value?.kind !== 'number') return invalidDailyRequest();
  const number = exactScalars.parseU64(value.lexeme);
  if (number === undefined || number > maximum) return invalidDailyRequest();
  return value.lexeme;
}

function nullableText(value: JsonValue | undefined) {
  return value?.kind === 'null' ? undefined : string(value);
}

const compare = exactScalars.compareStrings;
const byOrder = <T extends { ordinal: number }>(a: T, b: T) => a.ordinal - b.ordinal;
const formats = ['csv', 'json', 'markdown', 'obsidian_bases'] as const;
export type DailyFormat = typeof formats[number];
type TextFormat = Exclude<DailyFormat, 'json'>;
const rawStatus = ['not_requested', 'complete', 'partial', 'legacy_unavailable'];
const diagnosticKeys = ['raw_capture_status', 'raw_record_count', 'raw_query_failure_count',
  'raw_integrity_warning_count', 'raw_record_schema', 'raw_record_schema_version'];

export function presentationSettings(value: JsonValue | undefined) {
  const settings = fields(value, 9);
  const requested = list(settings.get('formats'), 4).map(string);
  const orderedFormats = formats.filter(format => requested.includes(format));
  if (orderedFormats.length === 0 || orderedFormats.length !== requested.length) invalidDailyRequest();
  const status = string(settings.get('raw_capture_status'));
  if (!rawStatus.includes(status)) invalidDailyRequest();
  const frontmatter = fields(settings.get('frontmatter'), 5);
  const markdown = fields(settings.get('markdown'), 5);
  const dateKey = string(frontmatter.get('date_key'));
  const typeKey = string(frontmatter.get('type_key'));
  const custom = [...fields(settings.get('custom_frontmatter'))].map(([key, value]) => [key, string(value)] as const)
    .sort(([left], [right]) => compare(left, right));
  const level = Number(uint(markdown.get('section_header_level'), 6n));
  if (level === 0) invalidDailyRequest();
  return {
    formats: orderedFormats, status, metadata: flag(settings.get('include_metadata')),
    grouped: flag(settings.get('group_by_category')),
    disabled: new Set(list(settings.get('disabled_frontmatter_keys'), 4_096).map(string)),
    custom, placeholders: list(settings.get('placeholder_frontmatter'), 4_096).map(string),
    dateKey: flag(frontmatter.get('include_date')) ? dateKey : undefined,
    typeKey: flag(frontmatter.get('include_type')) ? typeKey : undefined,
    typeValue: string(frontmatter.get('type_value')),
    emoji: flag(markdown.get('use_emoji')), header: '#'.repeat(level),
    bullet: string(markdown.get('bullet')), summary: flag(markdown.get('include_summary')),
    template: nullableText(markdown.get('custom_template')),
  };
}

type Settings = ReturnType<typeof presentationSettings>;

function metric(value: JsonValue) {
  const row = fields(value);
  const human = row.get('human_presentation');
  if (row.size !== (human === undefined ? 10 : 11)) invalidDailyRequest();
  const display = string(row.get('display_value'));
  const unit = string(row.get('unit'));
  const prose = human === undefined ? undefined : fields(human, 2);
  const facts = row.get('public_value');
  if (facts === undefined) return invalidDailyRequest();
  return {
    key: string(row.get('output_key')), frontmatter: string(row.get('frontmatter_key')),
    category: string(row.get('category_id')), categoryLabel: string(row.get('category_label')), label: string(row.get('label')),
    display, unit, facts, timestamp: nullableText(row.get('timestamp')) ?? '',
    ordinal: Number(uint(row.get('ordinal'))),
    humanDisplay: prose === undefined ? display : string(prose.get('display_value')),
    humanUnit: prose === undefined ? unit : string(prose.get('unit')),
  };
}

type Metric = ReturnType<typeof metric>;

function block(value: JsonValue, name: 'key' | 'heading') {
  const entry = fields(value, 3);
  return { name: string(entry.get(name)), lines: list(entry.get('lines'), 4_096).map(string),
    ordinal: Number(uint(entry.get('ordinal'))) };
}

function archive(value: JsonValue | undefined, status: string) {
  if (value?.kind === 'null') return [status, '0', '0', '0'];
  const entry = fields(value, 6);
  const capture = string(entry.get('capture_status'));
  const schema = nullableText(entry.get('record_schema'));
  const revision = entry.get('record_schema_version');
  if (!rawStatus.includes(capture) || (schema === undefined) !== (revision?.kind === 'null')) return invalidDailyRequest();
  return [capture, ...['record_count', 'query_failure_count', 'integrity_warning_count']
    .map(key => uint(entry.get(key), (1n << 64n) - 1n)), ...(schema === undefined ? [] : [schema, uint(revision)])];
}

function details(value: JsonValue | undefined, owner: string) {
  if (value?.kind === 'null') return { csv: [], markdown: [], bases: [] };
  const native = fields(value, 4);
  list(native.get('output_keys'), 4_096).map(string);
  const csv = list(native.get('csv_rows'), 100_000).map(raw => {
    const row = fields(raw, 7);
    const cells = ['date', 'category', 'metric', 'value', 'unit', 'timestamp'].map(key => string(row.get(key)));
    if (cells[0] !== owner) invalidDailyRequest();
    return { cells, ordinal: Number(uint(row.get('ordinal'))) };
  }).sort((left, right) => byOrder(left, right) ||
    compare(left.cells[1]!, right.cells[1]!) || compare(left.cells[2]!, right.cells[2]!));
  return { csv, markdown: list(native.get('markdown_blocks'), 4_096).map(value => block(value, 'heading')),
    bases: list(native.get('bases_frontmatter_blocks'), 4_096).map(value => block(value, 'key')) };
}

function orderBlocks<T extends { name: string; ordinal: number }>(left: T, right: T) {
  return byOrder(left, right) || compare(left.name, right.name);
}

const emoji = new Map([
  ['sleep', '😴 '], ['activity', '🏃 '], ['heart', '❤️ '], ['vitals', '🩺 '], ['body', '📏 '],
  ['nutrition', '🍎 '], ['mindfulness', '🧘 '], ['mobility', '🚶 '], ['hearing', '👂 '], ['workouts', '💪 '], ['medications', '💊 '],
]);
const categories = [
  'sleep', 'activity', 'heart', 'vitals', 'body', 'nutrition', 'mindfulness', 'mobility', 'hearing',
  'workouts', 'reproductive_health', 'cycling', 'vitamins', 'minerals', 'symptoms', 'medications', 'other',
];

function enabled(settings: Settings, row: Metric) {
  return !settings.disabled.has(row.key) && !settings.disabled.has(row.frontmatter);
}

function yamlKey(key: string) {
  return /^[A-Za-z0-9_-]*$/u.test(key) ? key
    : '"' + key.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\r', '\\r') + '"';
}

function csvRow(cells: readonly string[]) {
  return cells.map(text => /[,"\r\n]/u.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text).join(',') + '\n';
}

function markdownLine(row: Metric, bullet: string) {
  return `${bullet} **${row.label}:** ${row.humanDisplay}${row.humanUnit ? ' ' + row.humanUnit : ''}`;
}

function replaceBounded(text: string, token: string, replacement: string, limit: number) {
  const parts = text.split(token);
  if (text.length + (parts.length - 1) * (replacement.length - token.length) > limit) invalidDailyRequest();
  return parts.join(replacement);
}

function applyTemplate(template: string, owner: string, standard: string, groups: ReadonlyMap<string, Metric[]>, limit: number) {
  let text = template;
  for (const name of categories) {
    const open = '{{#' + name + '}}', close = '{{/' + name + '}}';
    let start = text.indexOf(open);
    while (start !== -1) {
      const end = text.indexOf(close, start + open.length);
      if (end === -1) invalidDailyRequest();
      text = text.slice(0, start) + (groups.has(name) ? text.slice(start + open.length, end) : '') + text.slice(end + close.length);
      start = text.indexOf(open);
    }
  }
  text = replaceBounded(text, '{{date}}', owner, limit);
  text = replaceBounded(text, '{{summary}}', '', limit);
  text = replaceBounded(text, '{{metrics}}', standard, limit);
  for (const key of [...groups.keys()].sort(compare)) {
    const lines = groups.get(key)!.map(row =>
      `- **${row.label}:** ${row.humanDisplay} ${row.humanUnit}`.replace(/\p{White_Space}+$/u, '')).join('\n');
    text = replaceBounded(text, '{{' + key + '_metrics}}', lines, limit);
  }
  return text;
}

export function dailyTextPresentation(value: JsonValue | undefined, owner: string, calendar: string, settings: Settings) {
  const day = fields(value, 6);
  const title = string(day.get('title'));
  const metrics = list(day.get('metrics'), 4_096).map(metric).sort(byOrder);
  if (new Set(metrics.map(row => row.ordinal)).size !== metrics.length ||
      new Set(metrics.map(row => row.key)).size !== metrics.length ||
      new Set(metrics.map(row => row.frontmatter)).size !== metrics.length) invalidDailyRequest();
  const diagnostics = archive(day.get('archive_diagnostics'), settings.status);
  const native = details(day.get('native_details'), owner);
  const fieldsOnly = list(day.get('bases_frontmatter_fields'), 4_096).map(raw => {
    const field = fields(raw, 3);
    return { name: string(field.get('key')), value: string(field.get('value')), ordinal: Number(uint(field.get('ordinal'))) };
  }).sort(orderBlocks);
  const frontmatterBlocks = list(day.get('bases_frontmatter_blocks'), 4_096).map(raw => ({...block(raw, 'key'), native: false}));
  const context = [
    ['calendar_timezone', calendar], ['timestamp_timezone', 'UTC'], ['sleep_day_attribution', 'morning_ends'],
    ['sleep_owner_day_rule', 'session_end_date'], ['sleep_interval_clipping', 'none'],
  ] as const;
  const selected = metrics.filter(row => enabled(settings, row)).sort((a, b) => compare(a.key, b.key));
  const customKeys = new Set(settings.custom.map(([key]) => key));
  const reserved = new Set(diagnosticKeys);
  function frontmatter(bases: boolean) {
    const lines = ['---', 'schema: healthmd.health_data', 'schema_version: 11', 'schema_profile: apple-v11', 'time_context:',
      ...context.map(([key, value]) => '  ' + key + ': ' + value)];
    if (settings.dateKey !== undefined) lines.push(settings.dateKey + ': ' + owner);
    if (settings.typeKey !== undefined) lines.push(settings.typeKey + ': ' + settings.typeValue);
    for (const [key, value] of settings.custom) if (!reserved.has(key)) lines.push(key + ': ' + value);
    for (const key of settings.placeholders) if (!customKeys.has(key) && !reserved.has(key)) lines.push(key + ': ');
    if (bases) for (const field of fieldsOnly) lines.push(field.name + ': ' + field.value);
    diagnostics.forEach((value, index) => lines.push(diagnosticKeys[index] + ': ' + value));
    for (const row of selected) lines.push(row.frontmatter + ':' + (row.display.includes('\n') ? '\n' : ' ') + row.display);
    const units = [['raw_record_count', 'records'], ['raw_query_failure_count', 'queries'], ['raw_integrity_warning_count', 'warnings'],
      ...selected.filter(row => row.unit).map(row => [row.frontmatter, row.unit])];
    units.sort(([lk, lv], [rk, rv]) => compare(lk!, rk!) || compare(lv!, rv!));
    lines.push('units:');
    let previous: string | undefined;
    for (const [key, unit] of units) {
      if (key !== previous) lines.push('  ' + key + ': ' + unit);
      previous = key;
    }
    if (bases) {
      const blocks = [...frontmatterBlocks, ...native.bases.map(block => ({ ...block, native: true }))].sort(orderBlocks);
      for (const block of blocks) lines.push((block.native ? yamlKey(block.name) : block.name) + ':', ...block.lines);
    }
    return lines.join('\n') + '\n---\n' + (bases ? '' : '\n');
  }

  return async (format: TextFormat, limit: number, checkpoint: () => void) => {
    if (format === 'obsidian_bases') return frontmatter(true);
    if (format === 'csv') {
      const rows = [['schema', 'healthmd.health_data'], ['schema_version', '11'], ['schema_profile', 'apple-v11'],
        ['unit_system', 'metric'], ...context.map(([key, value]) => ['time_context.' + key, value])];
      return 'Date,Category,Metric,Value,Unit,Timestamp\n' +
        rows.map(([key, value]) => csvRow([owner, 'Metadata', key!, value!, '', ''])).join('') +
        csvRow([owner, 'Raw HealthKit', 'Raw Capture Status', settings.status, 'status', '']) +
        metrics.map(row => csvRow([owner, row.categoryLabel, row.label, row.display, row.unit, row.timestamp])).join('') +
        native.csv.map(({ cells }) => csvRow(cells)).join('');
    }

    let prefix: string;
    if (settings.metadata) {
      prefix = frontmatter(false);
    } else {
      const chunks: Uint8Array[] = [];
      let size = 0;
      const entries = selected.filter(row => row.category === 'sleep').map(row => ({ key: row.key, value: row.facts }));
      await losslessJson.writeCanonical({ kind: 'object', entries }, { async write(bytes) {
        checkpoint();
        size += bytes.length;
        if (size > limit) invalidDailyRequest();
        chunks.push(bytes.slice());
      } }, async () => checkpoint());
      const facts = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { facts.set(chunk, offset); offset += chunk.length; }
      prefix = '> Health.md sleep attribution: `morning_ends` (Morning ends); whole sessions by wake-up date.\n' +
        `> Profile: \`apple-v11\`; calendar timezone: \`${calendar}\`; timestamp timezone: \`UTC\`; owner rule: \`session_end_date\`; clipping: \`none\`.\n\n` +
        '> Sleep summary facts: `' + (decodeUtf8(facts) ?? invalidDailyRequest()).replaceAll('`', '\\u0060') + '`\n\n';
    }
    const groups = new Map<string, Metric[]>();
    for (const row of metrics) {
      const group = groups.get(row.category);
      if (group) group.push(row);
      else groups.set(row.category, [row]);
    }
    let standard = '# Health Data — ' + title + '\n';
    if (settings.summary && metrics.length > 0) standard += '\n' + metrics.length + ' metrics recorded.\n';
    const body = (heading: string, rows: Metric[]) => '\n' + settings.header + ' ' + heading + '\n' +
      rows.map(row => markdownLine(row, settings.bullet) + '\n').join('');
    if (settings.grouped) {
      for (const [key, rows] of groups) standard += body((settings.emoji ? emoji.get(key) ?? '' : '') + rows[0]!.categoryLabel, rows);
    } else {
      standard += body('Metrics', metrics);
    }
    const text = settings.template === undefined ? standard : applyTemplate(settings.template, owner, standard, groups, limit);
    return prefix + text + native.markdown.sort(orderBlocks).map(block =>
      '\n' + settings.header + ' ' + block.name + '\n' + block.lines.map(line => line + '\n').join('')).join('');
  };
}
