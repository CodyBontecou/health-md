import type { V7Units } from './android-v7-units.js';
import type { V7Clock } from './android-v7-preview-presentation.js';
import type { JsonEntry, JsonValue } from '../../encoding/types.js';
import { double, entry, exactIdentity, exactTimestamp, fields, localDateTime, object, sample, sortedStringMap, string, text } from './android-v7-body-json-preview.js';
import type { Fields } from './android-v7-body-json-preview.js';
import type { V7Detail } from './android-v7-detail-selection.js';
import { fixed, items, nativeDouble, timestamp } from './android-v7-preview-presentation.js';

const heartRules = [
  ['restingHeartRate', 'resting_heart_rate', 'Resting HR', 'Resting Heart Rate'],
  ['averageHeartRate', 'average_heart_rate', 'Average HR', 'Average Heart Rate'],
  ['walkingHeartRateAverage', 'walking_heart_rate', 'Walking HR Avg', 'Walking Heart Rate Average'],
  ['heartRateMin', 'heart_rate_min', 'Min HR', 'Min Heart Rate'],
  ['heartRateMax', 'heart_rate_max', 'Max HR', 'Max Heart Rate'],
  ['hrv', 'hrv_ms', 'HRV (RMSSD)', 'HRV'],
] as const;

const vitalsRules = [
  ['respiratoryRate', 'respiratory_rate', 'Respiratory Rate', 'breaths/min', 'decimal'],
  ['bloodOxygen', 'blood_oxygen', 'Blood Oxygen', 'percent', 'percent'],
  ['bodyTemperature', 'body_temperature', 'Body Temperature', '°C', 'decimal'],
  ['bloodPressureSystolic', 'blood_pressure_systolic', 'Blood Pressure Systolic', 'mmHg', 'whole'],
  ['bloodPressureDiastolic', 'blood_pressure_diastolic', 'Blood Pressure Diastolic', 'mmHg', 'whole'],
  ['bloodGlucose', 'blood_glucose', 'Blood Glucose', 'mg/dL', 'decimal'],
] as const;
const statistics = ['Avg', 'Min', 'Max'] as const;
const extras = ['basalBodyTemperature', 'skinTemperatureDelta', 'skinTemperatureBaseline'] as const;
const heartRecords = [
  ['samples', 'heartRateSamples', 'Heart Rate Sample', 'bpm', 'BPM', 'whole'],
  ['hrvSamples', 'hrvSamples', 'HRV Sample', 'ms', 'HRV (ms)', 'decimal'],
] as const;
const vitalsRecords = [
  ['bloodOxygenSamples', 'Blood Oxygen Sample', 'percent', 'SpO2 (%)', 'percent'],
  ['bloodPressureSamples', 'Blood Pressure Sample', 'mmHg', 'Systolic | Diastolic', 'pressure'],
  ['bloodGlucoseSamples', 'Blood Glucose Sample', 'mg/dL', 'Glucose (mg/dL)', 'decimal'],
  ['respiratoryRateSamples', 'Respiratory Rate Sample', 'breaths/min', 'Respiratory Rate', 'decimal'],
  ['bodyTemperatureSamples', 'Body Temperature Sample', '°C', 'Temperature', 'decimal'],
  ['basalBodyTemperatureSamples', '', '', '', 'decimal'],
  ['skinTemperatureDeltas', '', '', '', 'decimal'],
] as const;
type Append = (category: string, label: string, value: string, unit: string, at?: string) => void;
type Format = 'decimal' | 'percent' | 'whole' | 'pressure';

function heartFields(raw: JsonValue): Fields {
  return fields(raw, [...heartRules.map(([key]) => key), ...heartRecords.map(([key]) => key)]);
}
function vitalsFields(raw: JsonValue): Fields {
  return fields(raw, [...vitalsRules.flatMap(([key]) => statistics.map(stat => key + stat)), ...extras,
    ...vitalsRecords.map(([key]) => key)]);
}
function number(data: Fields, key: string): number | undefined {
  const node = data.get(key);
  return node === undefined ? undefined : Number(double(node).lexeme);
}
function getNumber(data: Fields, key: string): number {
  return Number(double(data.get(key)).lexeme);
}
function addArray(target: JsonEntry[], key: string, input: JsonValue | undefined, project: (member: JsonValue) => JsonValue) {
  const rows = items(input);
  if (rows.length) target.push(entry(key, { kind: 'array', items: rows.map(project) }));
}
function bloodPressure(raw: JsonValue): Fields {
  return fields(raw, ['time', 'systolic', 'diastolic', 'measurementLocation', 'bodyPosition', 'source', 'metadata', 'exactTime', 'identity']);
}
function renderBloodPressure(raw: JsonValue) {
  const data = bloodPressure(raw);
  const children = [entry('timestamp', string(localDateTime(data.get('time')))),
    entry('systolic', double(data.get('systolic'))), entry('diastolic', double(data.get('diastolic')))];
  for (const key of ['measurementLocation', 'bodyPosition', 'source']) {
    if (data.has(key)) children.push(entry(key, string(text(data.get(key)))));
  }
  const metadata = data.get('metadata');
  if (metadata !== undefined) {
    const sorted = sortedStringMap(metadata);
    if (sorted.entries.length) children.push(entry('metadata', sorted));
  }
  if (data.has('exactTime')) children.push(entry('exactTime', exactTimestamp(data.get('exactTime'))));
  if (data.has('identity')) children.push(entry('identity', exactIdentity(data.get('identity')!)));
  return object(children);
}

export function heartVitalsJson(source: Fields, detail: V7Detail): JsonEntry[] {
  const result: JsonEntry[] = [];
  const heart = source.get('heart');
  if (heart !== undefined) {
    const facts = heartFields(heart);
    const content: JsonEntry[] = [];
    for (const [key] of heartRules) {
      if (facts.has(key)) content.push(entry(key, double(facts.get(key))));
    }
    if (detail.detailed('heart')) for (const [key, output,,,, format] of heartRecords) {
      addArray(content, output, facts.get(key), row => sample(row, true, format === 'whole'));
    }
    if (content.length) result.push(entry('heart', object(content)));
  }
  const vitals = source.get('vitals');
  if (vitals !== undefined) {
    const facts = vitalsFields(vitals);
    const content: JsonEntry[] = [];
    for (const [prefix,,,, format] of vitalsRules) {
      for (const statistic of statistics) {
        const key = prefix + statistic;
        const raw = facts.get(key);
        if (raw === undefined) continue;
        const value = double(raw);
        content.push(entry(key, value));
        if (statistic === 'Avg') content.push(entry(prefix, value));
        if (format === 'percent') {
          const alias = statistic === 'Avg' ? prefix : key;
          content.push(entry(alias + 'Percent', { kind: 'number', lexeme: nativeDouble(Number(value.lexeme) * 100) }));
        }
      }
    }
    for (const key of extras) {
      if (facts.has(key)) content.push(entry(key, double(facts.get(key))));
    }
    if (detail.detailed('vitals')) for (const [key,,,, format] of vitalsRecords) {
      addArray(content, key, facts.get(key), format === 'pressure' ? renderBloodPressure : row => sample(row, true));
    }
    if (content.length) result.push(entry('vitals', object(content)));
  }
  return result;
}

function sampleValue(raw: JsonValue, format: Format, separator: string, convert?: (value: number) => number) {
  if (format === 'pressure') {
    const record = bloodPressure(raw);
    return [record, Math.trunc(getNumber(record, 'systolic')) + separator + Math.trunc(getNumber(record, 'diastolic'))] as const;
  }
  sample(raw, true);
  const record = fields(raw);
  const rawValue = getNumber(record, 'value');
  const value = convert?.(rawValue) ?? rawValue;
  const rendered = format === 'whole' ? String(Math.trunc(value)) :
    format === 'percent' ? nativeDouble(value * 100) : fixed(value, 1);
  return [record, rendered] as const;
}

export function appendHeartCsv(append: Append, raw: JsonValue, detailed: boolean) {
  const facts = heartFields(raw);
  for (const [key,,, label] of heartRules) {
    if (facts.has(key)) append('Heart', label, double(facts.get(key)).lexeme, key === 'hrv' ? 'ms' : 'bpm');
  }
  if (detailed) for (const [key,, label, unit,, format] of heartRecords) {
    for (const row of items(facts.get(key))) {
      const [record, value] = sampleValue(row, format, '/');
      append('Heart', label, value, unit, timestamp(record));
    }
  }
}

export function appendVitalsCsv(append: Append, raw: JsonValue, detailed: boolean, units: V7Units) {
  const facts = vitalsFields(raw);
  for (const [prefix,, label, unit, format] of vitalsRules) {
    for (const statistic of statistics) {
      const raw = facts.get(prefix + statistic);
      if (raw === undefined) continue;
      const value = double(raw).lexeme;
      const rendered = format === 'percent' ? nativeDouble(Number(value) * 100) : prefix === 'bodyTemperature' ? fixed(units.temperature(Number(value)), 1) : value;
      append('Vitals', label + ' ' + statistic, rendered, prefix === 'bodyTemperature' ? units.temperatureUnit : unit);
    }
  }
  const basal = number(facts, 'basalBodyTemperature');
  if (basal !== undefined) append('Vitals', 'Basal Body Temperature', fixed(units.temperature(basal), 1), units.temperatureUnit);
  const delta = number(facts, 'skinTemperatureDelta');
  if (delta !== undefined) append('Vitals', 'Skin Temperature Delta', fixed(delta, 2), '°C');
  if (detailed) for (const [key, label, unit,, format] of vitalsRecords) {
    if (!label) continue;
    for (const row of items(facts.get(key))) {
      const temperature = key === 'bodyTemperatureSamples';
      const [record, value] = sampleValue(row, format, '/', temperature ? units.temperature : undefined);
      append('Vitals', label, value, temperature ? units.temperatureUnit : unit, timestamp(record));
    }
  }
}

function table(facts: Fields, key: string, header: string, unit: string, format: Format, clock: V7Clock, convert?: (value: number) => number) {
  const rows = items(facts.get(key));
  if (!rows.length) return [];
  const separators = header.split(' | ').map(label => '-'.repeat(label.length + 2)).join('|');
  return ['', '| Time | ' + header + ' |', '|------|' + separators + '|', ...rows.map(row => {
    const [record, value] = sampleValue(row, format, ' | ', convert);
    return '| ' + clock(localDateTime(record.get('time'))) + ' | ' + value + unit + ' |';
  })];
}

export function heartText(raw: JsonValue, detailed: boolean, clock: V7Clock) {
  const facts = heartFields(raw);
  const markdown: string[] = [];
  const yaml: string[] = [];
  for (const [key, field, label] of heartRules) {
    const value = number(facts, key);
    if (value === undefined) continue;
    const rate = key === 'hrv' ? fixed(value, 1) : String(Math.trunc(value));
    markdown.push('- **' + label + ':** ' + rate + (key === 'hrv' ? ' ms' : ' bpm'));
    yaml.push(field + ': ' + rate);
  }
  const summary = markdown.slice();
  if (detailed) for (const [key,,,, header, format] of heartRecords) markdown.push(...table(facts, key, header, '', format, clock));
  return { markdown, yaml, summary, hasData: markdown.length > 0 || yaml.length > 0 || heartRecords.some(([key]) => items(facts.get(key)).length > 0) };
}

export function vitalsText(raw: JsonValue, detailed: boolean, clock: V7Clock, units: V7Units) {
  const facts = vitalsFields(raw);
  const markdown: string[] = [];
  const yaml: string[] = [];
  const push = (label: string, value: string) => markdown.push('- **' + label + ':** ' + value);
  for (const [key, yamlKey, label, unit, format] of vitalsRules) {
    for (const statistic of statistics) {
      const raw = number(facts, key + statistic);
      if (raw === undefined) continue;
      const value = format === 'percent' ? String(Math.trunc(raw * 100)) : format === 'whole' ? String(Math.trunc(raw)) : fixed(key === 'bodyTemperature' ? units.temperature(raw) : raw, 1);
      if (statistic === 'Avg') yaml.push(yamlKey + ': ' + value);
      yaml.push(yamlKey + '_' + statistic.toLowerCase() + ': ' + value);
    }
    if (key === 'bloodPressureDiastolic') continue;
    const avg = number(facts, key + 'Avg');
    if (avg === undefined) continue;
    const min = number(facts, key + 'Min');
    const max = number(facts, key + 'Max');
    if (key === 'bloodPressureSystolic') {
      const dia = number(facts, 'bloodPressureDiastolicAvg');
      if (dia === undefined) continue;
      const low = number(facts, 'bloodPressureDiastolicMin');
      const high = number(facts, 'bloodPressureDiastolicMax');
      push('Blood Pressure', Math.trunc(avg) + '/' + Math.trunc(dia) + ' mmHg' +
        (min !== undefined && max !== undefined && low !== undefined && high !== undefined
          ? ' (range: ' + Math.trunc(min) + '/' + Math.trunc(low) + '–' + Math.trunc(max) + '/' + Math.trunc(high) + ')' : ''));
      continue;
    }
    const suffix = format === 'percent' ? '%' : key === 'bodyTemperature' ? units.temperatureUnit : '';
    const display = (value: number) => (format === 'percent' ? String(Math.trunc(value * 100)) : fixed(key === 'bodyTemperature' ? units.temperature(value) : value, 1)) + suffix;
    push(format === 'percent' ? 'SpO2' : label, display(avg) + (suffix ? '' : ' ' + unit) +
      (min !== undefined && max !== undefined && min !== max ? ' (range: ' + display(min) + '–' + display(max) + ')' : ''));
  }
  const basal = number(facts, 'basalBodyTemperature');
  if (basal !== undefined) {
    push('Basal Body Temperature', units.temperatureText(basal));
    yaml.push('basal_body_temperature: ' + fixed(units.temperature(basal), 1));
  }
  const delta = number(facts, 'skinTemperatureDelta');
  if (delta !== undefined) {
    push('Skin Temperature Delta', fixed(delta, 2) + ' °C');
    yaml.push('skin_temperature_delta: ' + fixed(delta, 2));
  }
  const baseline = number(facts, 'skinTemperatureBaseline');
  if (baseline !== undefined) push('Skin Temperature Baseline', units.temperatureText(baseline));
  const summary = markdown.slice();
  if (detailed) for (const [key,,, header, format] of vitalsRecords) {
    const temperature = key === 'bodyTemperatureSamples';
    if (header) markdown.push(...table(facts, key, header, temperature ? units.temperatureUnit : '', format, clock,
      temperature ? units.temperature : undefined));
  }
  const hasData = vitalsRules.some(([key]) => facts.has(key + 'Avg')) ||
    extras.some(key => facts.has(key)) || vitalsRecords.some(([key]) => items(facts.get(key)).length > 0);
  return { markdown, yaml, summary, hasData };
}
