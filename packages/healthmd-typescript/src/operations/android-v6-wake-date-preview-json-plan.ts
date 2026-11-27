import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { compareStrings, decodeUtf8, encodeUtf8 } from '../encoding/utf8.js';
import { DAILY_SHADOW_CHUNK_BYTES, DAILY_SHADOW_LIMITS } from './android-frozen-daily-shadow.types.js';
import { calendarZoneTableIds } from '../generated/calendar-zone-table-ids.js';
import type { Sha256Handle, ShadowSha256Port } from './android-frozen-daily-shadow.types.js';

const authority = {
  profile: 'android_sleep_v6',
  public_schema: 'healthmd.health_data',
  public_profile: 'android-sleep-v6',
  public_schema_version: 6,
  core_api_version: 4,
  semantic_input_version: 2,
  canonical_model_version: 2,
  render_input_version: 2,
  artifact_plan_version: 2,
  registry_version: 2,
  registry_sha256: '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78',
  profile_revision: 1,
  render_profile_revision: 2,
  timestamp_timezone: 'UTC',
  sleep_day_attribution: 'morning_ends',
  sleep_owner_day_rule: 'session_end_date',
  sleep_interval_clipping: 'none',
  unit_system: 'metric',
} as const;

const legacyCalendarTimezone = 'America/Los_Angeles';
const calendarZoneNames = new Set(calendarZoneTableIds.map(([name]) => name));
const jsonSchema = 'healthmd.android_v6_wake_date_summary_json_preview';
const formatsSchema = 'healthmd.android_v6_wake_date_summary_format_preview';
const formatOrder = ['markdown', 'obsidian_bases', 'json', 'csv'] as const;
type PreviewFormat = typeof formatOrder[number];
const formatMedia = {
  markdown: 'text/markdown; charset=utf-8', obsidian_bases: 'text/markdown; charset=utf-8',
  json: 'application/json', csv: 'text/csv; charset=utf-8',
} as const;
const timeKeys = ['calendar_timezone', 'timestamp_timezone', 'sleep_day_attribution',
  'sleep_owner_day_rule', 'sleep_interval_clipping'] as const;
const writeMode = 'overwrite';
const maximumRequestBytes = 2048;
const maximumLayoutRequestBytes = 10240;
export const MAX_ANDROID_V6_CONFIGURED_REQUEST_BYTES = 32768;
const maximumFrontmatterArtifactBytes = 16384;
export const MAX_ANDROID_V6_MARKDOWN_TEMPLATE_BYTES = 65536;
const defaultMarkdown = { groupByCategory: true, includeSummary: true, useEmoji: false, headingLevel: 2, bullet: '-' };
const maximumSleepSeconds = 48 * 3600;
const nanosPerSecond = 1_000_000_000;
const nanosPerHour = 3600 * nanosPerSecond;
const sleepClockDefinitions = [
  { input: 'bedtime', key: 'sleep_bedtime', output: 'bedtime', label: 'Bedtime' },
  { input: 'wake_time', key: 'sleep_wake', output: 'wakeTime', label: 'Wake Time' },
] as const;
const reservedFrontmatterKeys = new Set(['schema', 'schema_version', 'schema_profile', 'healthmd_schema_profile', 'date',
  'type', 'raw_capture_status', 'time_context', 'unit_system', 'units', 'sleep_day_attribution',
  'sleep_owner_day_rule', 'sleep_interval_clipping']);
const sleepDurations = [
  { input: 'total_sleep_seconds', output: 'totalDuration', unit: 'sleep_total_hours', label: 'Total Sleep', legacy: true },
  { input: 'deep_sleep_seconds', output: 'deepSleep', unit: 'sleep_deep_hours', label: 'Deep Sleep', legacy: false },
  { input: 'rem_sleep_seconds', output: 'remSleep', unit: 'sleep_rem_hours', label: 'REM Sleep', legacy: false },
  { input: 'light_sleep_seconds', output: 'lightSleep', unit: 'sleep_light_hours', label: 'Light Sleep', legacy: true },
  { input: 'awake_seconds', output: 'awakeTime', unit: 'sleep_awake_hours', label: 'Awake During Sleep', legacy: false },
  { input: 'in_bed_seconds', output: 'inBedTime', unit: 'sleep_in_bed_hours', label: 'Time in Bed', legacy: false },
] as const;
const frontmatterMetricKeys: readonly string[] = [...sleepDurations.map(item => item.unit),
  ...sleepClockDefinitions.map(clock => clock.key), 'steps'];

type FailureCode = 'invalid_request' | 'request_too_large' | 'hash_unavailable';

export class AndroidV6WakeDatePreviewJsonFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AndroidV6WakeDatePreviewJsonFailure';
  }
}

interface Artifact {
  readonly artifact_id: string;
  readonly relative_path: string;
  readonly media_type: typeof formatMedia[PreviewFormat];
  readonly write_mode: typeof writeMode;
  readonly byte_count: number;
  readonly sha256: string;
}

export interface WakeDateV6PreviewPlan<Items extends readonly Artifact[]> {
  readonly schema: 'healthmd.artifact_plan';
  readonly artifact_plan_version: 2;
  readonly request_id: string;
  readonly session_id: string;
  readonly profile: typeof authority.profile;
  readonly items: Items;
  readonly total_byte_count: number;
}

function invalid(): never {
  throw new AndroidV6WakeDatePreviewJsonFailure('invalid_request');
}

function identityBytes(value: string): Uint8Array {
  if (value.length > 128 || /[\/\\{}\u0000-\u001f\u007f-\u009f]/u.test(value)) invalid();
  const bytes = encodeUtf8(value);
  if (!bytes?.length || bytes.length > 128) invalid();
  return bytes;
}

async function readRequest(input: Uint8Array, withFormats: boolean, configured = false) {
  if (!(input instanceof Uint8Array)) invalid();
  const maximumBytes = configured ? MAX_ANDROID_V6_CONFIGURED_REQUEST_BYTES : maximumRequestBytes;
  if (input.byteLength > maximumBytes) {
    throw new AndroidV6WakeDatePreviewJsonFailure('request_too_large');
  }
  const parsed = await losslessJson.parse(new Uint8Array(input), {
    maximumBytes,
    yieldToHost: async () => {},
  });
  if (!parsed.ok || parsed.value.kind !== 'object') invalid();
  const fields = new Map<string, JsonValue>();
  for (const { key, value } of parsed.value.entries) {
    if (fields.has(key)) invalid();
    fields.set(key, value);
  }
  const version = fields.get('interface_version');
  const schema = fields.get('schema');
  if (schema?.kind !== 'string' || schema.value !== (withFormats ? formatsSchema : jsonSchema) ||
      version?.kind !== 'number' ||
      (configured ? !['7', '8', '9'].includes(version.lexeme) : withFormats ? !['3', '4', '5', '6'].includes(version.lexeme)
        : version.lexeme !== '1' && version.lexeme !== '2')) invalid();
  const customMarkdown = version.lexeme === '9';
  const withFrontmatter = version.lexeme === '8' || customMarkdown;
  if (configured && !withFrontmatter && input.byteLength > maximumLayoutRequestBytes) {
    throw new AndroidV6WakeDatePreviewJsonFailure('request_too_large');
  }
  const legacy = version.lexeme === '1';
  const exactClocks = configured || version.lexeme === '6';
  const namedTimezone = exactClocks || version.lexeme === '5';
  const hasMetadataFlag = namedTimezone || version.lexeme === '4';
  const shapeSize = customMarkdown ? 20 : withFrontmatter ? 18 : configured ? 17 : exactClocks ? 16
    : hasMetadataFlag ? 14 : withFormats ? 13 : legacy ? 8 : 12;
  if (fields.size !== Object.keys(authority).length + 1 + shapeSize) invalid();
  let includeMetadata = false;
  if (hasMetadataFlag) {
    const flag = fields.get('include_metadata');
    if (flag?.kind !== 'boolean' || (!namedTimezone && !flag.value)) invalid();
    includeMetadata = flag.value;
  }
  for (const [key, expected] of Object.entries(authority)) {
    const actual = fields.get(key);
    if (typeof expected === 'number' ? actual?.kind !== 'number' || actual.lexeme !== String(expected)
      : actual?.kind !== 'string' || actual.value !== expected) invalid();
  }
  function text(key: string): string {
    const field = fields.get(key);
    if (field?.kind !== 'string') invalid();
    return field.value;
  }
  function integer(key: string, maximum: number, allowZero = false): number {
    const field = fields.get(key);
    if (field?.kind !== 'number' || !/^(?:0|[1-9][0-9]{0,14})$/u.test(field.lexeme)) invalid();
    const value = Number(field.lexeme);
    if (value > maximum || (!allowZero && value === 0)) invalid();
    return value;
  }
  function summaryValue(key: string, maximum: number, allowZero = false): number | null {
    return !legacy && fields.get(key)?.kind === 'null' ? null : integer(key, maximum, allowZero);
  }

  const requestId = text('request_id');
  const sessionId = text('session_id');
  const requestIdBytes = identityBytes(requestId);
  const sessionIdBytes = identityBytes(sessionId);
  const calendarTimezone = text('calendar_timezone');
  if (namedTimezone ? !calendarZoneNames.has(calendarTimezone) : calendarTimezone !== legacyCalendarTimezone) invalid();
  const date = text('owner_date');
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || date.startsWith('0000-') || date.startsWith('9999-') ||
      parseAgentDataStoredDate(date)?.text !== date) invalid();
  if (legacy && integer('light_sleep_seconds', maximumSleepSeconds) >
      integer('total_sleep_seconds', maximumSleepSeconds)) invalid();
  const durations = sleepDurations.flatMap(duration => {
    if (legacy && !duration.legacy) return [];
    const key = exactClocks ? duration.input.replace(/_seconds$/u, '_nanoseconds') : duration.input;
    const amount = summaryValue(key, exactClocks ? maximumSleepSeconds * nanosPerSecond : maximumSleepSeconds);
    return amount === null ? [] : [{
      ...duration,
      seconds: exactClocks ? amount / nanosPerSecond : amount,
      hours: exactClocks ? amount / nanosPerHour : amount / 3600,
      minutes: exactClocks ? Math.floor(amount / (60 * nanosPerSecond)) : Math.floor(amount / 60),
    }];
  });
  const clocks = exactClocks ? sleepClockDefinitions.flatMap(clock => {
    const value = fields.get(clock.input);
    if (value?.kind === 'null') return [];
    if (value?.kind !== 'object' || value.entries.length !== 3) invalid();
    const minute = value.entries.find(entry => entry.key === 'local_minute')?.value;
    const instant = value.entries.find(entry => entry.key === 'instant')?.value;
    const display = value.entries.find(entry => entry.key === 'display')?.value;
    if (minute?.kind !== 'number' || !/^(?:0|[1-9][0-9]{0,3})$/u.test(minute.lexeme) ||
        Number(minute.lexeme) > 1439 || instant?.kind !== 'string' || !validSleepInstant(instant.value) ||
        display?.kind !== 'string') invalid();
    const minutes = Number(minute.lexeme);
    const hour = Math.floor(minutes / 60);
    const minuteText = String(minutes % 60).padStart(2, '0');
    const hour24 = `${String(hour).padStart(2, '0')}:${minuteText}`;
    const hour12 = `${hour % 12 || 12}:${minuteText} ${hour < 12 ? 'AM' : 'PM'}`;
    if (display.value !== hour24 && display.value !== hour12) invalid();
    return [{ ...clock, minutes, display: display.value, instant: instant.value }];
  }) : [];
  const steps = summaryValue('steps', 2147483647, !legacy);
  if (!durations.length && !clocks.length && steps === null) invalid();
  const formats: PreviewFormat[] = [];
  if (withFormats) {
    const selection = fields.get('formats');
    if (selection?.kind !== 'array' || !selection.items.length || selection.items.length > formatOrder.length) invalid();
    let lastIndex = -1;
    for (const entry of selection.items) {
      if (entry.kind !== 'string') invalid();
      const index = formatOrder.findIndex(format => format === entry.value);
      if (index <= lastIndex) invalid();
      formats.push(formatOrder[index]!);
      lastIndex = index;
    }
  }
  const layout = configured ? readLayout(fields.get('layout')) : undefined;
  const rawFrontmatter = fields.get('frontmatter');
  const frontmatter = withFrontmatter && (!customMarkdown || rawFrontmatter?.kind !== 'null')
    ? readFrontmatter(rawFrontmatter) : undefined;
  let template: { bytes: number; sha256: string } | undefined;
  if (customMarkdown) {
    const digest = fields.get('markdown_template_sha256');
    if (!formats.includes('markdown') || digest?.kind !== 'string' || !/^[0-9a-f]{64}$/u.test(digest.value)) invalid();
    template = { bytes: integer('markdown_template_bytes', MAX_ANDROID_V6_MARKDOWN_TEMPLATE_BYTES, true), sha256: digest.value };
  }
  if (frontmatter) {
    const selectedKeys: string[] = [...durations.map(item => item.unit), ...clocks.map(clock => clock.key)];
    if (steps !== null) selectedKeys.push('steps');
    const present = selectedKeys.map(key => frontmatter.metricKeys.get(key)).filter(key => typeof key === 'string');
    if (present.some(key => reservedFrontmatterKeys.has(key)) || new Set(present).size !== present.length) invalid();
  }
  return { requestId, requestIdBytes, sessionId, sessionIdBytes, calendarTimezone, date, durations, clocks, steps, formats,
    includeMetadata, layout, frontmatter, template };
}

function objectFields(value: JsonValue | undefined) {
  if (value?.kind !== 'object') invalid();
  const fields = new Map(value.entries.map(({ key, value }) => [key, value]));
  if (fields.size !== value.entries.length) invalid();
  return fields;
}

function readLayout(value: JsonValue | undefined) {
  const fields = objectFields(value);
  if (fields.size !== 7) invalid();
  function flag(key: string): boolean {
    const item = fields.get(key);
    if (item?.kind !== 'boolean') invalid();
    return item.value;
  }
  function text(key: string): string {
    const item = fields.get(key);
    if (item?.kind !== 'string') invalid();
    return item.value;
  }
  const directory = text('directory');
  const basename = text('basename');
  const bullet = text('bullet');
  if (!basename || basename.includes('/') || !['-', '*', '+'].includes(bullet)) invalid();
  const ordinal = fields.get('section_header_level');
  if (ordinal?.kind !== 'number' || !/^[1-6]$/u.test(ordinal.lexeme)) invalid();
  return { directory, basename, bullet, headingLevel: Number(ordinal.lexeme),
    groupByCategory: flag('group_by_category'), includeSummary: flag('include_summary'), useEmoji: flag('use_emoji') };
}

function readFrontmatter(value: JsonValue | undefined) {
  const fields = objectFields(value);
  if (fields.size !== 6) invalid();
  function nullableKey(value: JsonValue | undefined, header = false): string | null {
    if (value?.kind === 'null') return null;
    if (value?.kind !== 'string' || !value.value || value.value.includes('\0')) invalid();
    const key = value.value;
    if (header) {
      if (key !== 'date' && key !== 'type' && reservedFrontmatterKeys.has(key)) invalid();
      identityBytes(key);
    }
    return key;
  }
  const dateKey = nullableKey(fields.get('date_key'), true);
  const typeKey = nullableKey(fields.get('type_key'), true);
  const typeValue = fields.get('type_value');
  if (typeValue?.kind !== 'string' || typeValue.value.includes('\0')) invalid();
  const metrics = objectFields(fields.get('metric_keys'));
  if (metrics.size !== frontmatterMetricKeys.length) invalid();
  const metricKeys = new Map(frontmatterMetricKeys.map(key => [key, nullableKey(metrics.get(key))]));
  const custom = objectFields(fields.get('custom'));
  const placeholders = fields.get('placeholders');
  if (custom.size > 256 || placeholders?.kind !== 'array' || placeholders.items.length > 256) invalid();
  const claimed = new Set<string>();
  function extraKey(item: JsonValue | undefined): string {
    const name = nullableKey(item);
    if (name === null || reservedFrontmatterKeys.has(name) || claimed.has(name)) invalid();
    claimed.add(name);
    return name;
  }
  const customEntries = [...custom].map(([key, item]) => {
    const name = extraKey({ kind: 'string', value: key });
    if (item.kind !== 'string' || item.value.includes('\0')) invalid();
    return [name, item.value] as const;
  }).sort(([left], [right]) => compareStrings(left, right));
  return { dateKey, typeKey, typeValue: typeValue.value, metricKeys, customEntries,
    placeholders: placeholders.items.map(extraKey) };
}

function validRelativePath(path: string): boolean {
  const bytes = encodeUtf8(path);
  return bytes !== undefined && bytes.length <= 4096 &&
    !/^[A-Za-z]:/u.test(path) && !/[\\{}\u0000-\u001f\u007f-\u009f]/u.test(path) &&
    path.split('/').every(segment => segment && segment !== '.' && segment !== '..');
}

function validSleepInstant(value: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{3}|\d{6}|\d{9}))?Z$/u.exec(value);
  return match !== null && parseAgentDataStoredDate(match[1]!)?.text === match[1] &&
    (match[2] === undefined || !match[2].endsWith('000'));
}

type PreviewRequest = Awaited<ReturnType<typeof readRequest>>;

function formatDuration(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours && minutes) return `${hours}h ${minutes}m`;
  if (hours) return `${hours}h`;
  return `${minutes}m`;
}

function renderJson(request: PreviewRequest): Uint8Array {
  // Native v6 orders duration fields by presentation and unit keys lexically.
  const durationFields = ({ output, seconds, minutes }: PreviewRequest['durations'][number]) => [
    `        "${output}": ${canonicalNumber(seconds)}`,
    `        "${output}Formatted": "${formatDuration(minutes)}"`,
  ];
  const sleep = [...request.durations.filter(item => item.output === 'totalDuration').flatMap(durationFields),
    ...request.clocks.flatMap(({ output, display, instant }) => [
      `        "${output}": "${display}"`, `        "${output}ISO": "${instant}"`,
    ]),
    ...request.durations.filter(item => item.output !== 'totalDuration').flatMap(durationFields),
  ];
  const sleepGroup = sleep.length ? `    "sleep": {\n${sleep.join(',\n')}\n    },\n` : '';
  const activityGroup = request.steps === null ? '' : `    "activity": {\n        "steps": ${request.steps}\n    },\n`;
  const units = request.durations.map(({ unit }) => `        "${unit}": "hours"`);
  if (request.steps !== null) units.push('        "steps": "steps"');
  const body = `{
    "date": "${request.date}",
    "type": "health-data",
${sleepGroup}${activityGroup}    "schema": "${authority.public_schema}",
    "schema_version": ${authority.public_schema_version},
    "schema_profile": "${authority.public_profile}",
    "time_context": {
        "calendar_timezone": "${request.calendarTimezone}",
        "timestamp_timezone": "${authority.timestamp_timezone}",
        "sleep_day_attribution": "${authority.sleep_day_attribution}",
        "sleep_owner_day_rule": "${authority.sleep_owner_day_rule}",
        "sleep_interval_clipping": "${authority.sleep_interval_clipping}"
    },
    "unit_system": "${authority.unit_system}",
    "units": {
${units.sort().join(',\n')}
    }
}`;
  return encodeUtf8(body)!;
}

function canonicalNumber(value: number): string {
  // Android prints binary64 values using Java's decimal and exponent notation.
  if (value < 0.001) {
    const [digits, exponent] = value.toExponential().split('e') as [string, string];
    return `${digits.includes('.') ? digits : digits + '.0'}E${Number(exponent)}`;
  }
  return Number.isInteger(value) ? `${value}.0` : String(value);
}

const templateSections = ['sleep', 'activity', 'heart', 'vitals', 'body', 'nutrition', 'mindfulness',
  'mobility', 'hearing', 'workouts', 'reproductive_health', 'cycling', 'vitamins', 'minerals',
  'symptoms', 'medications', 'other'] as const;

function replaceTemplateToken(input: string, token: string, replacement: string): string {
  let count = 0;
  for (let offset = input.indexOf(token); offset !== -1; offset = input.indexOf(token, offset + token.length)) count++;
  if (count === 0) return input;
  const growth = ((encodeUtf8(replacement) ?? invalid()).length - token.length) * count;
  if (growth > 0 && (encodeUtf8(input) ?? invalid()).length + growth > DAILY_SHADOW_LIMITS.artifactBytes) {
    throw new AndroidV6WakeDatePreviewJsonFailure('request_too_large');
  }
  return input.replaceAll(token, () => replacement);
}

export function expandWakeDateV6MarkdownTemplate(
  template: string, date: string, standard: string, categories: ReadonlyMap<string, readonly string[]>,
): string {
  if ((encodeUtf8(template) ?? invalid()).length > MAX_ANDROID_V6_MARKDOWN_TEMPLATE_BYTES) invalid();
  let rendered = template;
  for (const category of templateSections) {
    const open = `{{#${category}}}`;
    const close = `{{/${category}}}`;
    let start = rendered.indexOf(open);
    while (start !== -1) {
      const content = start + open.length;
      const end = rendered.indexOf(close, content);
      if (end === -1) invalid();
      rendered = rendered.slice(0, start) + (categories.has(category) ? rendered.slice(content, end) : '') +
        rendered.slice(end + close.length);
      start = rendered.indexOf(open);
    }
  }
  rendered = replaceTemplateToken(rendered.replaceAll('{{date}}', () => date).replaceAll('{{summary}}', ''), '{{metrics}}', standard);
  for (const [category, lines] of [...categories].sort(([left], [right]) => compareStrings(left, right))) {
    const metrics = lines.map(line => ('- ' + line)
      .replace(/[\u0009-\u000d \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/u, '')).join('\n');
    rendered = replaceTemplateToken(rendered, `{{${category}_metrics}}`, metrics);
  }
  return rendered;
}

function renderText(request: PreviewRequest, format: Exclude<PreviewFormat, 'json'>, template?: string): Uint8Array {
  const frontmatter = request.frontmatter;
  const frontmatterKey = (key: string) => frontmatter ? frontmatter.metricKeys.get(key) ?? null : key;
  const durationField = ({ unit: key, label, minutes, hours }: PreviewRequest['durations'][number]) => ({
    key, label, machineValue: hours, value: canonicalNumber(hours), unit: 'hours', timestamp: '',
    human: (Math.round(minutes * 5 / 3) / 100).toFixed(2),
  });
  const sleep = [
    ...request.durations.filter(item => item.output === 'totalDuration').map(durationField),
    ...request.clocks.map(clock => ({
      key: clock.key, label: clock.label, machineValue: clock.minutes, value: clock.display,
      unit: 'time', timestamp: clock.instant, human: clock.display,
    })),
    ...request.durations.filter(item => item.output !== 'totalDuration').map(durationField),
  ];
  const { calendarTimezone, date, steps } = request;
  const publicFields = [
    ['schema', authority.public_schema], ['schema_version', String(authority.public_schema_version)],
    ['schema_profile', authority.public_profile],
  ];
  const timeContext = timeKeys.map(key => [key, key === 'calendar_timezone' ? calendarTimezone : authority[key]]);
  const lines: string[] = [];
  if (format === 'csv') {
    lines.push('Date,Category,Metric,Value,Unit,Timestamp');
    for (const [key, value] of [...publicFields, ['unit_system', authority.unit_system],
      ...timeContext.map(([key, value]) => [`time_context.${key}`, value])]) {
      lines.push(`${date},Metadata,${key},${value},,`);
    }
    for (const field of sleep) lines.push(`${date},Sleep,${field.label},${field.value},${field.unit},${field.timestamp}`);
    if (steps !== null) lines.push(`${date},Activity,Steps,${steps},steps,`);
    return encodeUtf8(lines.join('\n') + '\n')!;
  }
  if (format === 'obsidian_bases' || request.includeMetadata) {
    lines.push('---', ...publicFields.map(([key, value]) => `${key}: ${value}`), 'time_context:',
      ...timeContext.map(([key, value]) => `  ${key}: ${value}`));
    if (!frontmatter) lines.push(`date: ${date}`, 'type: health-data');
    else {
      if (frontmatter.dateKey !== null) lines.push(`${frontmatter.dateKey}: ${date}`);
      if (frontmatter.typeKey !== null) lines.push(`${frontmatter.typeKey}: ${frontmatter.typeValue}`);
      for (const [key, value] of frontmatter.customEntries) lines.push(`${key}: ${value}`);
      for (const key of frontmatter.placeholders) lines.push(`${key}: `);
    }
    for (const field of sleep) {
      const key = frontmatterKey(field.key);
      if (key !== null) lines.push(`${key}: ${field.value}`);
    }
    const stepKey = frontmatterKey('steps');
    if (steps !== null && stepKey !== null) lines.push(`${stepKey}: ${steps}`);
    lines.push('---');
  } else {
    const facts = sleep.filter(({ key }) => frontmatterKey(key) !== null).map(({ key, machineValue }) => {
      const bits = exactScalars.binary64Bits(machineValue)!;
      const number = exactScalars.formatSerdeNumber({ representation: 'binary64', bits })!;
      return `"${key}":${number}`;
    }).sort().join(',');
    lines.push('> Health.md sleep attribution: `morning_ends` (Morning ends); whole sessions by wake-up date.',
      `> Profile: \`android-sleep-v6\`; calendar timezone: \`${calendarTimezone}\`; timestamp timezone: \`UTC\`; owner rule: \`session_end_date\`; clipping: \`none\`.`,
      '', `> Sleep summary facts: \`{${facts}}\``);
  }
  if (format === 'markdown') {
    const { groupByCategory, includeSummary, useEmoji, headingLevel, bullet } = request.layout ?? defaultMarkdown;
    const heading = '#'.repeat(headingLevel);
    const standard = [`# Health Data — ${date}`];
    const categories = new Map<string, readonly string[]>();
    const sleepMetrics = sleep.map(field => `**${field.label}:** ${field.human} ${field.unit}`);
    if (includeSummary) standard.push('', `${sleep.length + (steps === null ? 0 : 1)} metrics recorded.`);
    if (!groupByCategory) standard.push('', `${heading} Metrics`);
    if (sleep.length) {
      categories.set('sleep', sleepMetrics);
      if (groupByCategory) standard.push('', `${heading} ${useEmoji ? '😴 ' : ''}Sleep`);
    }
    for (const metric of sleepMetrics) standard.push(`${bullet} ${metric}`);
    if (steps !== null) {
      const metric = `**Steps:** ${steps} count`;
      categories.set('activity', [metric]);
      if (groupByCategory) standard.push('', `${heading} ${useEmoji ? '🏃 ' : ''}Activity`);
      standard.push(`${bullet} ${metric}`);
    }
    const standardBody = standard.join('\n') + '\n';
    const body = template === undefined ? standardBody : expandWakeDateV6MarkdownTemplate(template, date, standardBody, categories);
    return encodeUtf8(lines.join('\n') + '\n\n' + body)!;
  }
  return encodeUtf8(lines.join('\n') + '\n')!;
}

async function hash(port: ShadowSha256Port, chunks: readonly Uint8Array[]): Promise<string> {
  let handle: Sha256Handle | undefined;
  try {
    handle = await port.create();
    for (const chunk of chunks) {
      for (let offset = 0; offset < chunk.length; offset += DAILY_SHADOW_CHUNK_BYTES) {
        await port.update(handle, chunk.subarray(offset, offset + DAILY_SHADOW_CHUNK_BYTES));
      }
    }
    const digest = await port.finish(handle);
    handle = undefined;
    if (typeof digest === 'string' && digest.length === 64 && /^[0-9a-f]{64}$/u.test(digest)) return digest;
  } catch {
    // Fixed domain errors keep provider diagnostics outside the read-only result.
  } finally {
    if (handle !== undefined) {
      try { await port.discard(handle); } catch { /* The caller owns the port lifetime. */ }
    }
  }
  throw new AndroidV6WakeDatePreviewJsonFailure('hash_unavailable');
}

/** Private comparison from native-owned summary facts. Admission, destination and engine pins are outside this boundary. */
export async function planAndroidV6WakeDatePreviewJson(
  typedRequest: Uint8Array,
  sha256Port: ShadowSha256Port,
): Promise<{ readonly plan: WakeDateV6PreviewPlan<readonly [Artifact]>; readonly artifactBytes: Uint8Array }> {
  const request = await readRequest(typedRequest, false);
  const artifactBytes = renderJson(request);
  const item = await identify(request, 'json', artifactBytes, sha256Port);
  return { plan: previewPlan(request, [item] as const), artifactBytes };
}

async function identify(
  request: Pick<PreviewRequest, 'requestIdBytes' | 'sessionIdBytes' | 'formats' | 'date'>,
  format: PreviewFormat,
  artifactBytes: Uint8Array,
  sha256Port: ShadowSha256Port,
  layout?: { directory: string; basename: string },
): Promise<Artifact> {
  const suffix = format === 'markdown' ? '.md' : format === 'obsidian_bases' ?
    (request.formats.includes('markdown') ? '-bases.md' : '.md') : `.${format}`;
  const directory = layout?.directory ?? 'health';
  const basename = layout?.basename ?? request.date;
  const relativePath = (directory ? directory + '/' : '') + basename + suffix;
  if (!validRelativePath(relativePath)) invalid();
  const mediaType = formatMedia[format];
  const sha256 = await hash(sha256Port, [new Uint8Array(artifactBytes)]);
  const fields = [request.requestIdBytes, request.sessionIdBytes,
    ...[authority.profile, relativePath, mediaType, writeMode, sha256].map(value => encodeUtf8(value)!)];
  // Rust and Kotlin retain this identity grammar for artifact-plan version 2.
  const preimage = [encodeUtf8('healthmd.artifact_id.v1\0')!];
  for (const field of fields) {
    const length = new Uint8Array(8);
    new DataView(length.buffer).setUint32(4, field.length, false);
    preimage.push(length, field);
  }
  const artifactId = await hash(sha256Port, preimage);
  return { artifact_id: artifactId, relative_path: relativePath, media_type: mediaType,
    write_mode: writeMode, byte_count: artifactBytes.length, sha256 };
}

function previewPlan<Items extends readonly Artifact[]>(
  request: Pick<PreviewRequest, 'requestId' | 'sessionId'>, items: Items,
): WakeDateV6PreviewPlan<Items> {
  return {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: authority.artifact_plan_version,
      request_id: request.requestId,
      session_id: request.sessionId,
      profile: authority.profile,
      items,
      total_byte_count: items.reduce((bytes, item) => bytes + item.byte_count, 0),
  };
}

export async function planAndroidV6WakeDatePreviewFormats(
  typedRequest: Uint8Array,
  sha256Port: ShadowSha256Port,
  configured = false,
  templateBytes?: Uint8Array,
): Promise<{ readonly plan: WakeDateV6PreviewPlan<readonly Artifact[]>; readonly artifactBytes: readonly Uint8Array[] }> {
  const request = await readRequest(typedRequest, true, configured);
  let template: string | undefined;
  if (request.template) {
    if (!templateBytes || templateBytes.length !== request.template.bytes ||
        await hash(sha256Port, [templateBytes]) !== request.template.sha256) invalid();
    template = decodeUtf8(templateBytes);
    if (template === undefined) invalid();
  } else if (templateBytes !== undefined) invalid();
  const items: Artifact[] = [];
  const artifactBytes: Uint8Array[] = [];
  for (const format of request.formats) {
    const bytes = format === 'json' ? renderJson(request) : renderText(request, format, template);
    const limit = request.template ? DAILY_SHADOW_LIMITS.artifactBytes : maximumFrontmatterArtifactBytes;
    if ((request.template || request.frontmatter) && bytes.length > limit) {
      throw new AndroidV6WakeDatePreviewJsonFailure('request_too_large');
    }
    items.push(await identify(request, format, bytes, sha256Port, request.layout));
    artifactBytes.push(bytes);
  }
  return { plan: previewPlan(request, items), artifactBytes };
}

export {
  authority as wakeDateV6Authority,
  formatOrder as wakeDateV6FormatOrder,
  identityBytes as wakeDateV6IdentityBytes,
  identify as identifyWakeDateV6PreviewArtifact,
  previewPlan as wakeDateV6PreviewPlan,
  type Artifact as WakeDateV6PreviewArtifact,
  type PreviewFormat as WakeDateV6PreviewFormat,
};
