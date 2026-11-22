import type { JsonEntry, JsonValue } from '../../encoding/types.js';
import { double, entry, fields, integer, invalid, localDateTime, object, string, text } from './android-v7-body-json-preview.js';
import type { Fields } from './android-v7-body-json-preview.js';
import {
  durationSeconds, fixed, formatDuration, intervalFields, intervalKeys, items, nativeDouble, timestamp,
} from './android-v7-preview-presentation.js';

type Append = (category: string, label: string, value: string, unit: string, at?: string) => void;

const reproductiveTextKeys = [
  'menstrualFlow', 'cervicalMucusAppearance', 'cervicalMucusSensation', 'ovulationTestResult', 'sexualActivityProtectionUsed',
] as const;
const mindfulnessTextKeys = ['sessionType', 'title', 'notes'] as const;
const reproductiveLabel = 'Reproductive Health';
const mindfulnessLabel = 'Mindfulness';

function optionalText(record: Fields, key: string): string | undefined {
  const value = record.get(key);
  return value === undefined ? undefined : text(value);
}

function enabled(record: Fields, key: string): boolean {
  const value = record.get(key);
  if (value === undefined) return false;
  if (value.kind !== 'boolean') invalid();
  return value.value;
}

function count(record: Fields, key: string): number | undefined {
  return record.has(key) ? integer(record.get(key), -2_147_483_648, 2_147_483_647) : undefined;
}

function intervalJson(record: Fields, extra: readonly JsonEntry[]): JsonValue {
  const values = [
    entry('startTimeISO', string(localDateTime(record.get('startTime')))),
    entry('endTimeISO', string(localDateTime(record.get('endTime')))),
    ...extra,
  ];
  const source = optionalText(record, 'source');
  if (source !== undefined) values.push(entry('source', string(source)));
  return object([...values, ...intervalFields(record)]);
}

function number(value: number): JsonValue {
  return { kind: 'number', lexeme: String(value) };
}

function reproductive(raw: JsonValue) {
  const record = fields(raw, [...reproductiveTextKeys, 'intermenstrualBleeding', 'sexualActivityRecorded',
    'menstruationPeriodCount', 'menstruationPeriodDuration', 'menstruationPeriods']);
  const [flow, appearance, sensation, ovulation, protection] = reproductiveTextKeys.map(key => optionalText(record, key));
  const duration = durationSeconds(record.get('menstruationPeriodDuration'));
  const periods = items(record.get('menstruationPeriods'));
  const activity = enabled(record, 'sexualActivityRecorded');
  const periodCount = count(record, 'menstruationPeriodCount');
  return {
    flow, appearance, sensation, ovulation, duration, periods, activity, periodCount,
    mucus: appearance ?? sensation,
    protection: activity ? protection : undefined,
    bleeding: enabled(record, 'intermenstrualBleeding'),
    hours: Math.trunc(duration / 3600),
  };
}

function mindfulness(raw: JsonValue) {
  const record = fields(raw, ['mindfulnessMinutes', 'mindfulSessions', 'sessions']);
  const minutes = record.has('mindfulnessMinutes') ? double(record.get('mindfulnessMinutes')) : undefined;
  const sessions = items(record.get('sessions')).map(value => fields(value, [...intervalKeys, ...mindfulnessTextKeys]));
  return { minutes, count: count(record, 'mindfulSessions'), sessions };
}

export function reproductiveJson(raw: JsonValue, detailed: boolean): JsonEntry[] {
  const data = reproductive(raw);
  const output: JsonEntry[] = [];
  for (const [key, value] of [
    ['menstrual_flow', data.flow], ['cervical_mucus', data.mucus], ['cervicalMucusAppearance', data.appearance],
    ['cervicalMucusSensation', data.sensation], ['ovulation_test', data.ovulation],
  ] as const) {
    if (value !== undefined) output.push(entry(key, string(value)));
  }
  if (data.bleeding) output.push(entry('intermenstrual_bleeding', { kind: 'boolean', value: true }));
  if (data.activity) output.push(entry('sexual_activity', { kind: 'boolean', value: true }));
  if (data.protection !== undefined) output.push(entry('protectionUsed', string(data.protection)));
  if (data.periodCount !== undefined) output.push(entry('menstruationPeriodCount', number(data.periodCount)));
  if (data.duration > 0) {
    output.push(entry('menstruationPeriodDuration', number(Math.trunc(data.duration))),
      entry('menstruationPeriodDays', { kind: 'number', lexeme: nativeDouble(data.hours / 24) }));
  }
  if (detailed && data.periods.length) {
    const records = data.periods.map(raw => {
      const record = fields(raw, [...intervalKeys, 'duration']);
      if (!record.has('duration')) invalid();
      return intervalJson(record, [entry('duration', number(Math.trunc(durationSeconds(record.get('duration')))))]);
    });
    output.push(entry('menstruationPeriods', { kind: 'array', items: records }));
  }
  return output.length || data.periods.length ? [entry('reproductiveHealth', object(output))] : [];
}

export function mindfulnessJson(raw: JsonValue, detailed: boolean): JsonEntry[] {
  const data = mindfulness(raw);
  const output: JsonEntry[] = [];
  if (data.minutes !== undefined) output.push(entry('mindfulMinutes', data.minutes));
  if (data.count !== undefined) output.push(entry('mindfulSessions', number(data.count)));
  if (detailed && data.sessions.length) {
    const records = data.sessions.map(record => intervalJson(record, mindfulnessTextKeys.flatMap(key => {
      const value = optionalText(record, key);
      return value === undefined ? [] : [entry(key, string(value))];
    })));
    output.push(entry('sessions', { kind: 'array', items: records }));
  }
  return output.length || data.sessions.length ? [entry('mindfulness', object(output))] : [];
}

export function appendReproductiveCsv(append: Append, raw: JsonValue): void {
  const data = reproductive(raw);
  for (const [label, value, unit] of [
    ['Menstrual Flow', data.flow, ''], ['Cervical Mucus', data.mucus, ''],
    ['Cervical Mucus Appearance', data.appearance, ''], ['Cervical Mucus Sensation', data.sensation, ''],
    ['Ovulation Test', data.ovulation, ''], ['Menstruation Periods', data.periodCount, 'count'],
    ['Menstruation Period Days', data.duration > 0 ? fixed(data.hours / 24, 2) : undefined, 'days'],
    ['Intermenstrual Bleeding', data.bleeding ? 'true' : undefined, ''],
    ['Sexual Activity', data.activity ? 'true' : undefined, ''], ['Protection Used', data.protection, ''],
  ] as const) {
    if (value !== undefined) append(reproductiveLabel, label, String(value), unit);
  }
}

export function appendMindfulnessCsv(append: Append, raw: JsonValue, detailed: boolean): void {
  const data = mindfulness(raw);
  if (data.minutes !== undefined) append(mindfulnessLabel, 'Mindful Minutes', data.minutes.lexeme, 'minutes');
  if (data.count !== undefined) append(mindfulnessLabel, 'Mindful Sessions', String(data.count), 'count');
  if (detailed) for (const record of data.sessions) {
    const at = timestamp(record, 'startTime', 'exactStartTime');
    for (const [key, label] of [['sessionType', 'Type'], ['title', 'Title'], ['notes', 'Notes']] as const) {
      const value = optionalText(record, key);
      if (value !== undefined) append(mindfulnessLabel, 'Session ' + label, value, '', at);
    }
  }
}

export function reproductiveText(raw: JsonValue) {
  const data = reproductive(raw);
  const yaml: string[] = [];
  for (const [key, value] of [
    ['menstrual_flow', data.flow], ['cervical_mucus', data.mucus], ['cervical_mucus_appearance', data.appearance],
    ['cervical_mucus_sensation', data.sensation], ['ovulation_test', data.ovulation],
    ['intermenstrual_bleeding', data.bleeding || undefined], ['sexual_activity', data.activity || undefined],
    ['protection_used', data.protection], ['menstruation_period_count', data.periodCount],
    ['menstruation_period_days', data.duration > 0 ? fixed(data.hours / 24, 2) : undefined],
    ['menstruation_period_hours', data.duration > 0 ? data.hours : undefined],
  ] as const) {
    if (value !== undefined) yaml.push(key + ': ' + value);
  }
  const markdown: string[] = [];
  const activity = data.activity ? 'yes' + (data.protection === undefined ? '' : ' (' + data.protection + ')') : undefined;
  for (const [label, value] of [
    ['Menstrual Flow', data.flow], ['Cervical Mucus Appearance', data.appearance], ['Cervical Mucus Sensation', data.sensation],
    ['Ovulation Test', data.ovulation], ['Menstruation Periods', data.periodCount],
    ['Menstruation Period Duration', data.duration > 0 ? formatDuration(data.duration) : undefined],
    ['Intermenstrual Bleeding', data.bleeding ? 'yes' : undefined], ['Sexual Activity', activity],
  ] as const) {
    if (value !== undefined) markdown.push('- **' + label + ':** ' + value);
  }
  return { yaml, markdown, hasData: yaml.length > 0 || data.periods.length > 0 };
}

export function mindfulnessText(raw: JsonValue) {
  const data = mindfulness(raw);
  const yaml: string[] = [];
  const markdown: string[] = [];
  if (data.minutes !== undefined) {
    const minutes = Math.trunc(Number(data.minutes.lexeme));
    yaml.push('mindful_minutes: ' + minutes);
    markdown.push('- **Mindful Minutes:** ' + minutes + ' min');
  }
  if (data.count !== undefined) {
    yaml.push('mindful_sessions: ' + data.count);
    markdown.push('- **Mindful Sessions:** ' + data.count);
  }
  const last = data.sessions.find(record => record.has('sessionType') || record.has('title'));
  if (last) {
    for (const [key, label] of [['sessionType', 'Type'], ['title', 'Title']] as const) {
      const value = optionalText(last, key);
      if (value !== undefined) markdown.push('- **Last Session ' + label + ':** ' + value);
    }
  }
  return { yaml, markdown, hasData: yaml.length > 0 || data.sessions.length > 0 };
}
