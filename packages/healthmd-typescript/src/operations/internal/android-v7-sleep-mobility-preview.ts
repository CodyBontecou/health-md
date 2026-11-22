import type { JsonEntry, JsonValue } from '../../encoding/types.js';
import {
  double, entry, exactIdentity, exactTimestamp, fields, integer, invalid, localDateTime, object, sortedStringMap, string, text,
} from './android-v7-body-json-preview.js';
import type { Fields } from './android-v7-body-json-preview.js';
import type { V7Units } from './android-v7-units.js';
import type { V7Clock } from './android-v7-preview-presentation.js';
import type { SleepDetail } from './android-v7-detail-selection.js';
import { durationSeconds, fixed, formatDuration, items, nativeDouble, timestamp } from './android-v7-preview-presentation.js';

const durations = [
  ['totalDuration', 'totalDuration', 'sleep_total_hours', 'Total Duration', 'Total'],
  ['deepSleep', 'deepSleep', 'sleep_deep_hours', 'Deep Sleep', 'Deep'],
  ['remSleep', 'remSleep', 'sleep_rem_hours', 'REM Sleep', 'REM'],
  ['lightSleep', 'coreSleep', 'sleep_core_hours', 'Core Sleep', 'Light'],
  ['awakeTime', 'awakeTime', 'sleep_awake_hours', 'Awake Time', 'Awake'],
  ['inBedTime', 'inBedTime', 'sleep_in_bed_hours', 'In Bed Time', 'In Bed'],
] as const;

const intervalKeys = ['startTime', 'endTime', 'exactStartTime', 'exactEndTime', 'identity'];
type Append = (category: string, label: string, value: string, unit: string, at?: string) => void;

function localParts(iso: string): { seconds: number; nanos: number } {
  return {
    seconds: Date.parse(iso.slice(0, 19) + 'Z') / 1000,
    nanos: Number(iso.slice(20).padEnd(9, '0')),
  };
}

function instantParts(value: JsonValue): { seconds: number; nanos: number } {
  const record = fields(value);
  return {
    seconds: integer(record.get('epochSecond'), -62_135_596_800, 253_402_300_799),
    nanos: integer(record.get('nano'), 0, 999_999_999),
  };
}

function difference(start: ReturnType<typeof localParts>, end: ReturnType<typeof localParts>): number {
  return end.seconds - start.seconds - Number(end.nanos < start.nanos);
}

function interval(record: Fields) {
  const start = localDateTime(record.get('startTime'));
  const end = localDateTime(record.get('endTime'));
  const exactStart = record.get('exactStartTime');
  const exactEnd = record.get('exactEndTime');
  const exact: JsonEntry[] = [];
  if (exactStart !== undefined) exact.push(entry('exactStartTime', exactTimestamp(exactStart)));
  if (exactEnd !== undefined) exact.push(entry('exactEndTime', exactTimestamp(exactEnd)));
  const identity = record.get('identity');
  if (identity !== undefined) exact.push(entry('identity', exactIdentity(identity)));
  return { start, end, exact, exactStart, exactEnd };
}

function sleep(raw: JsonValue) {
  const record = fields(raw, [...durations.map(([key]) => key), 'sessionStart', 'sessionEnd', 'stages', 'sessions']);
  const spans = durations.map(([input, ...labels]) => ({ labels, seconds: durationSeconds(record.get(input)) }));
  const stages = items(record.get('stages')).map(value => {
    const row = fields(value, [...intervalKeys, 'stage']);
    const stamp = interval(row);
    return {
      ...stamp, label: text(row.get('stage')), seconds: difference(localParts(stamp.start), localParts(stamp.end)),
      at: timestamp(row, 'startTime', 'exactStartTime'),
    };
  });
  const sessions = items(record.get('sessions')).map(value => {
    const row = fields(value, [...intervalKeys, 'title', 'notes', 'source', 'metadata']);
    return { row, ...interval(row) };
  });
  const explicitStart = record.has('sessionStart') ? localDateTime(record.get('sessionStart')) : undefined;
  const explicitEnd = record.has('sessionEnd') ? localDateTime(record.get('sessionEnd')) : undefined;
  const first = stages.map(stage => stage.start).sort()[0];
  const last = stages.map(stage => stage.end).sort().at(-1);
  return {
    spans, stages, sessions, explicitStart, explicitEnd,
    first, last, bedtime: explicitStart ?? first, wake: explicitEnd ?? last,
  };
}

export function sleepJson(raw: JsonValue, detail: SleepDetail, clock: V7Clock): JsonEntry[] {
  const data = sleep(raw);
  const output: JsonEntry[] = [];
  const appendTime = (key: string, iso: string) => {
    output.push(entry(key, string(clock(iso))), entry(key + 'ISO', string(iso)));
  };
  for (const [index, { labels: [key], seconds }] of data.spans.entries()) {
    if (seconds > 0) {
      output.push(entry(key, { kind: 'number', lexeme: nativeDouble(Math.trunc(seconds)) }),
        entry(key + 'Formatted', string(formatDuration(seconds))));
    }
    if (index !== 0) continue;
    if (data.explicitStart) appendTime('bedtime', data.explicitStart);
    if (data.explicitEnd) appendTime('wakeTime', !data.explicitStart && data.last ? data.last : data.explicitEnd);
    if (!data.explicitStart && data.first && data.last) {
      appendTime('bedtime', data.first);
      if (!data.explicitEnd) appendTime('wakeTime', data.last);
    }
  }
  if (detail === 'detailed' && data.stages.length) {
    output.push(entry('sleepStages', { kind: 'array', items: data.stages.map(stage => object([
      entry('stage', string(stage.label)), entry('startDate', string(stage.start)), entry('endDate', string(stage.end)),
      entry('durationSeconds', { kind: 'number', lexeme: nativeDouble(stage.seconds) }), ...stage.exact,
    ])) }));
  }
  if (detail !== 'summary' && data.sessions.length) {
    output.push(entry('sleepSessions', { kind: 'array', items: data.sessions.map(session => {
      const row = [entry('startTimeISO', string(session.start)), entry('endTimeISO', string(session.end))];
      for (const key of ['title', 'notes', 'source']) {
        if (session.row.has(key)) row.push(entry(key, string(text(session.row.get(key)))));
      }
      const rawMetadata = session.row.get('metadata');
      if (rawMetadata !== undefined) {
        const metadata = sortedStringMap(rawMetadata);
        if (metadata.entries.length) row.push(entry('metadata', metadata));
      }
      return object([...row, ...session.exact]);
    }) }));
  }
  return output.length || data.sessions.length ? [entry('sleep', object(output))] : [];
}

export function appendSleepCsv(append: Append, raw: JsonValue, detailed: boolean, clock: V7Clock): void {
  const data = sleep(raw);
  for (const { labels: [, , label], seconds } of data.spans) {
    if (seconds > 0) append('Sleep', label, String(Math.trunc(seconds)), 'seconds');
  }
  if (data.bedtime) append('Sleep', 'Bedtime', clock(data.bedtime), 'time');
  if (data.wake) append('Sleep', 'Wake Time', clock(data.wake), 'time');
  if (detailed) for (const stage of data.stages) append('Sleep', 'Sleep Stage', stage.label + ' (' + stage.seconds + 's)', 'seconds', stage.at);
}

function markdownStamp(iso: string, exact: JsonValue | undefined, formatDate: (day: string) => string, clock: V7Clock): string {
  const local = formatDate(iso.slice(0, 10)) + ' ' + clock(iso);
  const offset = exact === undefined ? undefined : fields(exact).get('offset');
  if (offset === undefined || offset.kind === 'null') return local;
  const zone = text(offset);
  return local + ' (UTC' + (zone === 'Z' ? '+00:00' : zone) + ')';
}

export function sleepText(raw: JsonValue, detail: SleepDetail, formatDate: (day: string) => string, clock: V7Clock) {
  const data = sleep(raw);
  const yaml: string[] = [];
  for (const [index, { labels: [, key], seconds }] of data.spans.entries()) {
    if (seconds > 0) yaml.push(key + ': ' + fixed(Math.trunc(seconds / 60) / 60, 2));
    if (index !== 0) continue;
    if (data.bedtime) yaml.push('sleep_bedtime: ' + clock(data.bedtime));
    if (data.wake) yaml.push('sleep_wake: ' + clock(data.wake));
  }
  const markdown: string[] = [];
  for (const index of [0, 5, 1, 2, 3, 4]) {
    const { labels: [, , , name], seconds } = data.spans[index]!;
    if (seconds > 0) markdown.push('- **' + name + ':** ' + formatDuration(seconds));
  }
  const summary = markdown.slice();
  if (detail !== 'summary' && data.sessions.length) {
    markdown.push('', '| Session start | Session end | Duration | Source |', '|---------------|-------------|----------|--------|');
    data.sessions.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : Number(a.end > b.end)));
    for (const { row, start, end, exactStart, exactEnd } of data.sessions) {
      const title = row.has('title') ? text(row.get('title')) : undefined;
      const source = row.has('source') ? text(row.get('source')) : undefined;
      const display = [title, source].filter(value => value !== undefined).join(' · ').replace(/\|/gu, '\\|');
      const elapsed = exactStart && exactEnd ? difference(instantParts(exactStart), instantParts(exactEnd))
        : difference(localParts(start), localParts(end));
      const duration = elapsed < 0 ? '' : formatDuration(elapsed);
      markdown.push('| ' + markdownStamp(start, exactStart, formatDate, clock) + ' | ' + markdownStamp(end, exactEnd, formatDate, clock) + ' | ' + duration + ' | ' + display + ' |');
    }
  }
  if (detail === 'detailed' && data.stages.length) {
    markdown.push('', '| Start | End | Stage |', '|-------|-----|-------|');
    for (const stage of data.stages) markdown.push('| ' + clock(stage.start) + ' | ' + clock(stage.end) + ' | ' + stage.label + ' |');
  }
  return { yaml, markdown, summary, hasData: yaml.length > 0 || data.sessions.length > 0 || data.stages.length > 0 };
}

const mobilityMetrics = [
  ['walkingSpeed', 'walking_speed', 'Walking Speed', 'm/s'],
  ['vo2Max', 'vo2_max', 'VO2 Max', 'mL/kg/min'],
  ['cyclingCadenceAvg', 'cycling_cadence', 'Cycling Cadence', 'rpm'],
  ['cyclingCadenceMax', 'cycling_cadence_max', 'Max Cycling Cadence', 'rpm'],
  ['stepsCadenceAvg', 'steps_cadence', 'Steps Cadence', 'steps/min'],
  ['stepsCadenceMax', 'steps_cadence_max', 'Max Steps Cadence', 'steps/min'],
  ['powerAvg', null, 'Average Power', 'W'],
  ['powerMax', 'power_max', 'Max Power', 'W'],
  ['runningSpeed', 'running_speed', 'Running Speed', 'm/s'],
  ['runningPowerAvg', 'running_power_w', 'Running Power Avg', 'W'],
  ['runningPowerMax', 'running_power_max', 'Running Power Max', 'W'],
] as const;

const methodKey = 'vo2MaxMeasurementMethod';

export function mobilityFacts(raw: JsonValue | undefined): Fields {
  return raw === undefined ? new Map() : fields(raw, [...mobilityMetrics.map(([key]) => key), methodKey]);
}

export const cyclingMetrics = [
  ['cyclingCadenceAvg', 'cycling_cadence_rpm', 'Cycling Cadence', 'rpm'],
  ['powerAvg', 'cycling_power_w', 'Cycling Power', 'W'],
] as const;

export function mobilityJson(facts: Fields, detailed: boolean): JsonEntry[] {
  if (!facts.size) return [];
  const result: JsonEntry[] = [];
  for (const [key] of mobilityMetrics) {
    const value = facts.get(key);
    if (value === undefined || key === 'vo2Max' || key === 'cyclingCadenceAvg' || key === 'powerAvg') continue;
    result.push(entry(key === 'runningPowerAvg' ? 'runningPowerW' : key, double(value)));
  }
  const method = facts.get(methodKey);
  if (detailed && method !== undefined) result.push(entry(methodKey, string(text(method))));
  return [entry('mobility', object(result))];
}

export function appendMobilityCsv(append: Append, facts: Fields): void {
  for (const [key, , label, unit] of mobilityMetrics) {
    const value = facts.get(key);
    if (value === undefined || key === 'vo2Max' || key === 'cyclingCadenceAvg' || key === 'powerAvg') continue;
    const lexeme = double(value).lexeme;
    if (key === 'runningPowerAvg') append('Mobility', 'Running Power', fixed(Number(lexeme), 0), unit);
    else append('Mobility', label, lexeme, unit);
  }
}

export function mobilityText(facts: Fields, units: V7Units) {
  const yaml: string[] = [];
  const markdown: string[] = [];
  const method = facts.has(methodKey) ? text(facts.get(methodKey)) : undefined;
  for (const [key, yamlKey, label, unit] of mobilityMetrics) {
    const value = facts.get(key);
    if (value !== undefined) {
      const measured = Number(double(value).lexeme);
      const speed = unit === 'm/s';
      if (yamlKey !== null) yaml.push(yamlKey + ': ' + fixed(measured, speed ? 2 : key === 'runningPowerAvg' ? 0 : 1));
      const reading = speed ? units.speedText(measured) : fixed(measured, 1) + ' ' + unit;
      markdown.push('- **' + label + ':** ' + reading + (key === 'vo2Max' && method !== undefined ? ' (' + method + ')' : ''));
    }
    if (key === 'vo2Max' && method !== undefined) yaml.push('vo2_max_measurement_method: ' + method);
  }
  return { yaml, markdown };
}
