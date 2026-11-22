import type { V7Units } from './android-v7-units.js';
import type { V7Clock } from './android-v7-preview-presentation.js';
import type { JsonEntry, JsonValue } from '../../encoding/types.js';
import {
  entry, exactIdentity, exactTimestamp, fields, integer, invalid, localDateTime, object,
  sample, string, text,
} from './android-v7-body-json-preview.js';
import type { Fields } from './android-v7-body-json-preview.js';
import { workoutDisplayName } from './android-v7-planned-medical-preview.js';
import {
  durationSeconds, fixed, formatDuration, intervalFields, intervalKeys, nativeDouble, timestamp,
} from './android-v7-preview-presentation.js';

const intervalFacts = intervalKeys.filter(key => key !== 'source' && key !== 'metadata');
const positiveFields = [
  ['distance', 'distance'], ['calories', 'calories'], ['elevationGained', 'elevationGainMeters'],
  ['elevationLoss', 'elevationLossMeters'],
] as const;
const heartFields = [
  ['averageHeartRate', 'avgHeartRate'], ['heartRateMin', 'minHeartRate'], ['heartRateMax', 'maxHeartRate'],
] as const;
const performanceFields = [
  ['cyclingCadenceAvg', 'avgCyclingCadence'], ['cyclingCadenceMax', 'maxCyclingCadence'],
  ['stepsCadenceAvg', 'avgRunningCadence'], ['stepsCadenceMax', 'maxStepsCadence'], ['powerAvg', 'avgPower'], ['powerMax', 'maxPower'],
] as const;
const seriesFields = [
  ['heartRateSamples', 'heartRate'], ['speedSamples', 'speed'], ['powerSamples', 'power'],
  ['cyclingCadenceSamples', 'cyclingCadence'], ['stepsCadenceSamples', 'stepsCadence'], ['elevationSamples', 'altitude'],
] as const;
const workoutKeys = [
  ...intervalFacts, 'workoutType', 'isIndoor', 'id', 'metadata', 'duration', 'routeAccess', 'route', 'laps', 'splits', 'segments',
  'correlatedSourceIds', 'averageSpeed', 'maxSpeed', 'averagePaceSecondsPerKm',
  ...positiveFields.map(([key]) => key), ...heartFields.map(([key]) => key),
  ...performanceFields.map(([key]) => key), ...seriesFields.map(([key]) => key),
];

function int(value: number): JsonValue {
  return { kind: 'number', lexeme: String(value) };
}

function decimal(value: number): JsonValue {
  return { kind: 'number', lexeme: nativeDouble(value) };
}

function list(values: readonly JsonValue[]): JsonValue {
  return { kind: 'array', items: values };
}

// The enclosing capture has already passed the private folder byte limit.
function items(value: JsonValue | undefined): readonly JsonValue[] {
  if (value === undefined) return [];
  if (value.kind !== 'array') invalid();
  return value.items;
}

function workoutDouble(value: JsonValue | undefined): Extract<JsonValue, { kind: 'number' }> {
  if (value?.kind !== 'number' || !Number.isFinite(Number(value.lexeme))) invalid();
  return value;
}

function optionalDouble(record: Fields, key: string) {
  const value = record.get(key);
  return value === undefined ? undefined : workoutDouble(value);
}

function rounded(record: Fields, entries: JsonEntry[], rules: readonly (readonly [string, string])[]) {
  for (const [source, destination] of rules) {
    const reading = optionalDouble(record, source);
    if (reading !== undefined) entries.push(entry(destination, int(Math.round(Number(reading.lexeme)))));
  }
}

function splitLocal(value: string) {
  return { seconds: Date.parse(value.slice(0, 19) + 'Z') / 1000, fraction: value.slice(20) };
}

function elapsed(start: string, end: string): number {
  const from = splitLocal(start);
  const to = splitLocal(end);
  return to.seconds - from.seconds - Number(to.fraction.padEnd(9, '0') < from.fraction.padEnd(9, '0'));
}

function addSeconds(value: string, seconds: number): string {
  const time = splitLocal(value);
  const shifted = new Date((time.seconds + seconds) * 1000);
  if (!Number.isFinite(shifted.valueOf())) invalid();
  const iso = shifted.toISOString();
  if (iso.length !== 24) invalid();
  return localDateTime(string(iso.slice(0, 19) + (time.fraction ? '.' + time.fraction : '')));
}

function addNumber(entries: JsonEntry[], record: Fields, source: string, target = source) {
  const value = optionalDouble(record, source);
  if (value !== undefined) entries.push(entry(target, value));
}

function workoutInterval(value: JsonValue, keys: readonly string[]) {
  const record = fields(value, [...intervalFacts, ...keys]);
  return {
    record, start: localDateTime(record.get('startTime')), end: localDateTime(record.get('endTime')),
    exact: intervalFields(record),
  };
}

function lapJson(value: JsonValue, index: number, detailed: boolean) {
  const lap = workoutInterval(value, ['length']);
  const entries = [
    entry('index', int(index + 1)), entry('startTimeISO', string(lap.start)), entry('endTimeISO', string(lap.end)),
    entry('duration', decimal(elapsed(lap.start, lap.end))),
  ];
  addNumber(entries, lap.record, 'length', 'distance');
  return object([...entries, ...(detailed ? lap.exact : [])]);
}

function splitJson(value: JsonValue, detailed: boolean) {
  const split = workoutInterval(value, ['index', 'duration', 'distance', 'averageHeartRate']);
  if (!split.record.has('duration')) invalid();
  const entries = [
    entry('index', int(integer(split.record.get('index'), -2_147_483_648, 2_147_483_647))),
    entry('startTimeISO', string(split.start)), entry('endTimeISO', string(split.end)),
    entry('duration', decimal(Math.trunc(durationSeconds(split.record.get('duration'))))),
  ];
  addNumber(entries, split.record, 'distance');
  rounded(split.record, entries, [['averageHeartRate', 'avgHeartRate']]);
  return object([...entries, ...(detailed ? split.exact : [])]);
}

function segmentJson(value: JsonValue, detailed: boolean) {
  const segment = workoutInterval(value, ['type', 'repetitions']);
  const entries = [
    entry('startTime', string(segment.start)), entry('endTime', string(segment.end)),
    entry('durationSeconds', decimal(elapsed(segment.start, segment.end))), entry('type', string(text(segment.record.get('type')))),
  ];
  if (segment.record.has('repetitions')) {
    entries.push(entry('repetitions', int(integer(segment.record.get('repetitions'), -2_147_483_648, 2_147_483_647))));
  }
  return object([...entries, ...(detailed ? segment.exact : [])]);
}

function routeJson(value: JsonValue) {
  const route = fields(value, ['time', 'latitude', 'longitude', 'altitude', 'horizontalAccuracy', 'verticalAccuracy', 'exactTime', 'identity']);
  const entries = [
    entry('timestamp', string(localDateTime(route.get('time')))),
    entry('latitude', workoutDouble(route.get('latitude'))), entry('longitude', workoutDouble(route.get('longitude'))),
  ];
  for (const key of ['altitude', 'horizontalAccuracy', 'verticalAccuracy']) addNumber(entries, route, key);
  if (route.has('exactTime')) entries.push(entry('exactTime', exactTimestamp(route.get('exactTime'))));
  if (route.has('identity')) entries.push(entry('identity', exactIdentity(route.get('identity')!)));
  return object(entries);
}

function workoutJson(value: JsonValue, detailed: boolean, clock: V7Clock, units: V7Units) {
  const record = fields(value, workoutKeys);
  const kind = text(record.get('workoutType'));
  const start = localDateTime(record.get('startTime'));
  if (!record.has('duration')) invalid();
  const seconds = Math.trunc(durationSeconds(record.get('duration')));
  const out = [
    entry('type', string(workoutDisplayName(record.get('workoutType')))),
    entry('startTime', string(clock(start))), entry('startTimeISO', string(start)),
  ];
  if (record.has('endTime')) out.push(entry('endTimeISO', string(localDateTime(record.get('endTime')))));
  const route = items(record.get('route'));
  const indoor = record.get('isIndoor');
  if (indoor !== undefined) {
    if (indoor.kind !== 'boolean') invalid();
    out.push(entry('isIndoor', indoor), entry('locationType', string(indoor.value ? 'indoor' : 'outdoor')));
  } else if (route.length) out.push(entry('locationType', string('outdoor')));
  if (!record.has('endTime')) out.push(entry('endTimeISO', string(addSeconds(start, seconds))));
  const metadata = record.get('metadata');
  const notes = metadata === undefined ? new Map() : fields(metadata);
  out.push(...intervalFields(record, detailed));
  const rawSources = record.get('correlatedSourceIds');
  if (detailed && rawSources !== undefined) {
    const ids = fields(rawSources);
    if (ids.size) out.push(entry('correlatedSourceIds', object([...ids.keys()].sort().map(key =>
      entry(key, list(items(ids.get(key)).map(text).sort().map(string)))))));
  }
  const access = record.has('routeAccess') ? text(record.get('routeAccess')) : 'NO_DATA';
  if (!['DATA', 'CONSENT_REQUIRED', 'NO_DATA'].includes(access)) invalid();
  out.push(entry('routeAccess', string(access.toLowerCase())));
  if (route.length) out.push(entry('routePointCount', int(route.length)));
  for (const key of ['title', 'notes']) {
    if (notes.has(key)) out.push(entry(key, string(text(notes.get(key)))));
  }
  out.push(entry('duration', decimal(seconds)),
    entry('durationFormatted', string(seconds < 0 ? Math.trunc(seconds / 60) + 'm' : formatDuration(seconds))));
  for (const [source, destination] of positiveFields) {
    const reading = optionalDouble(record, source);
    if (reading === undefined || Number(reading.lexeme) <= 0) continue;
    out.push(entry(destination, reading));
    if (source === 'distance') out.push(entry('distanceFormatted', string(units.distanceText(Number(reading.lexeme)))));
  }
  rounded(record, out, heartFields);
  const speed = optionalDouble(record, 'averageSpeed');
  if (speed !== undefined) {
    out.push(entry('averageSpeed', speed));
    const pace = optionalDouble(record, 'averagePaceSecondsPerKm') ?? decimal(1000 / Number(speed.lexeme));
    out.push(entry('averagePaceSecondsPerKm', pace));
  }
  addNumber(out, record, 'maxSpeed');
  rounded(record, out, performanceFields.filter(([key]) => key !== 'stepsCadenceAvg' || kind === 'RUNNING'));
  const laps = items(record.get('laps'));
  if (laps.length) out.push(entry('laps', list(laps.map((lap, index) => lapJson(lap, index, detailed)))));
  const splits = items(record.get('splits'));
  if (splits.length) out.push(entry('splits', list(splits.map(split => splitJson(split, detailed)))));
  const segments = items(record.get('segments'));
  if (segments.length) out.push(entry('segments', list(segments.map(segment => segmentJson(segment, detailed)))));
  if (detailed) {
    if (route.length) out.push(entry('route', list(route.map(routeJson))));
    const series: JsonEntry[] = [];
    for (const [source, destination] of seriesFields) {
      const samples = items(record.get(source));
      if (samples.length) series.push(entry(destination, list(samples.map(value => sample(value, true, false, workoutDouble)))));
    }
    if (series.length) out.push(entry('timeSeries', object(series)));
  }
  return object(out);
}

export function completedWorkoutsJson(raw: JsonValue | undefined, detailed: boolean, clock: V7Clock, units: V7Units): JsonEntry[] {
  const workouts = items(raw);
  return workouts.length ? [entry('workouts', list(workouts.map(value => workoutJson(value, detailed, clock, units))))] : [];
}

function measured(record: Fields, key: string): number | undefined {
  const value = optionalDouble(record, key);
  return value === undefined ? undefined : Number(value.lexeme);
}

function recordDuration(record: Fields): number {
  if (!record.has('duration')) invalid();
  return Math.trunc(durationSeconds(record.get('duration')));
}

function metadataText(metadata: Fields, key: string): string | undefined {
  const value = metadata.has(key) ? text(metadata.get(key)) : undefined;
  return value && /[^\p{White_Space}\u001c-\u001f]/u.test(value) ? value : undefined;
}

export function completedWorkoutsText(raw: JsonValue | undefined, clock: V7Clock, units: V7Units) {
  const workouts = items(raw).map(value => fields(value, workoutKeys));
  const yaml: string[] = [];
  const markdown: string[] = [];
  if (!workouts.length) return { yaml, markdown };
  const durations = workouts.map(recordDuration);
  const sum = (group: readonly Fields[], key: string) => group.reduce((total, record) => total + (measured(record, key) ?? 0), 0);
  const weightedAverage = (key: string, kind?: string) => {
    let numerator = 0;
    let denominator = 0;
    for (const [index, record] of workouts.entries()) {
      if (kind !== undefined && text(record.get('workoutType')) !== kind) continue;
      const seconds = durations[index]!;
      const value = measured(record, key);
      if (value === undefined || seconds <= 0) continue;
      denominator += seconds;
      numerator += value * seconds;
    }
    return denominator > 0 ? Math.round(numerator / denominator) : undefined;
  };
  const extreme = (key: string, aggregate: (values: number[]) => number) => {
    const values = workouts.flatMap(record => {
      const value = measured(record, key);
      return value === undefined ? [] : [value];
    });
    return values.length ? Math.round(aggregate(values)) : undefined;
  };
  const calories = sum(workouts, 'calories');
  const distance = sum(workouts, 'distance');
  const types = [...new Set(workouts.map(record => text(record.get('workoutType')).toLowerCase().replaceAll('_', '-')))].sort();
  for (const [key, value] of [
    ['workout_count', workouts.length],
    ['workout_minutes', durations.reduce((total, seconds) => total + Math.trunc(seconds / 60), 0)],
    ['workout_calories', calories > 0 ? Math.trunc(calories) : undefined],
    ['workout_distance_km', distance > 0 ? fixed(distance / 1000, 2) : undefined],
    ['workout_avg_heart_rate', weightedAverage('averageHeartRate')],
    ['workout_max_heart_rate', extreme('heartRateMax', values => Math.max(...values))],
    ['workout_min_heart_rate', extreme('heartRateMin', values => Math.min(...values))],
    ['workout_running_cadence', weightedAverage('stepsCadenceAvg', 'RUNNING')],
    ['workout_cycling_cadence', weightedAverage('cyclingCadenceAvg', 'CYCLING')],
    ['workout_avg_power', weightedAverage('powerAvg')],
    ['workout_max_power', extreme('powerMax', values => Math.max(...values))],
    ['workouts', '[' + types.join(', ') + ']'],
  ] as const) {
    if (value !== undefined) yaml.push(key + ': ' + value);
  }
  markdown.push('', '## Workouts', '');
  for (const [index, record] of workouts.entries()) {
    const rawMetadata = record.get('metadata');
    const metadata = rawMetadata === undefined ? new Map() : fields(rawMetadata);
    const title = metadataText(metadata, 'title');
    const notes = metadataText(metadata, 'notes');
    const name = workoutDisplayName(record.get('workoutType'));
    const start = localDateTime(record.get('startTime'));
    const end = record.has('endTime') ? localDateTime(record.get('endTime')) : undefined;
    const seconds = durations[index]!;
    const duration = seconds < 0 ? Math.trunc(seconds / 60) + 'm' : formatDuration(seconds);
    const indoor = record.get('isIndoor');
    let line = '- **' + (title ?? name) + '**' + (title === undefined ? '' : ' (' + name + ')') +
      ' — ' + duration + ' (at ' + clock(start) + ')';
    if (end !== undefined) line += ' to ' + clock(end);
    if (indoor !== undefined) {
      if (indoor.kind !== 'boolean') invalid();
      line += indoor.value ? ' — indoor' : ' — outdoor';
    }
    for (const [key, positive, format] of [
      ['distance', true, units.distanceText], ['calories', true, (value: number) => Math.trunc(value) + ' kcal'],
      ['averageHeartRate', false, (value: number) => 'avg HR ' + Math.trunc(value) + ' bpm'],
      ['averageSpeed', false, (value: number) => 'avg speed ' + units.speedText(value)],
      ['powerAvg', false, (value: number) => 'avg power ' + fixed(value, 0) + ' W'],
      ['elevationGained', true, (value: number) => 'ascent ' + fixed(value, 0) + ' m'],
      ['elevationLoss', true, (value: number) => 'descent ' + fixed(value, 0) + ' m'],
    ] as const) {
      const value = measured(record, key);
      if (value !== undefined && (!positive || value > 0)) line += ' — ' + format(value);
    }
    markdown.push(line);
    if (notes !== undefined) markdown.push('  - Notes: ' + notes);
    for (const [key, label, measure] of [['laps', 'Laps', 'length'], ['splits', 'Splits', 'distance']] as const) {
      const records = items(record.get(key));
      if (!records.length) continue;
      const distance = sum(records.map(value => fields(value)), measure);
      markdown.push('  - ' + label + ': ' + records.length + (distance > 0 ? ' ('  + units.distanceText(distance) + ')' : ''));
    }
    const route = items(record.get('route'));
    const routeAccess = record.has('routeAccess') ? text(record.get('routeAccess')) : 'NO_DATA';
    if (routeAccess !== 'NO_DATA' || route.length) {
      markdown.push('  - Route: ' + routeAccess.toLowerCase().replaceAll('_', ' ') + (route.length ? ' (' + route.length + ' points)' : ''));
    }
    const segments = items(record.get('segments'));
    if (segments.length) {
      const reps = segments.reduce((total, value) => {
        const segment = fields(value);
        return total + (segment.has('repetitions') ? integer(segment.get('repetitions'), -2_147_483_648, 2_147_483_647) : 0);
      }, 0);
      markdown.push('  - Segments: ' + segments.length + (reps > 0 ? ' • ' + reps + ' reps' : ''));
    }
  }
  return { yaml, markdown };
}

type Append = (category: string, label: string, value: string, unit: string, at?: string) => void;

export function appendCompletedWorkoutsCsv(append: Append, raw: JsonValue | undefined, detailed: boolean, clock: V7Clock, units: V7Units): void {
  for (const value of items(raw)) {
    const record = fields(value, workoutKeys);
    const name = workoutDisplayName(record.get('workoutType'));
    const row = (label: string, value: string | number, unit: string, at = '') => append('Workouts', name + ' ' + label, String(value), unit, at);
    for (const [key, exactKey, prefix] of [['startTime', 'exactStartTime', 'Start'], ['endTime', 'exactEndTime', 'End']] as const) {
      if (!record.has(key)) continue;
      row(prefix + ' Time', clock(localDateTime(record.get(key))), 'time', detailed && record.has(exactKey) ? timestamp(record, key, exactKey) : '');
    }
    const indoor = record.get('isIndoor');
    if (indoor !== undefined) {
      if (indoor.kind !== 'boolean') invalid();
      row('Indoor', String(indoor.value), 'boolean');
    }
    const rawMetadata = record.get('metadata');
    const metadata = rawMetadata === undefined ? new Map() : fields(rawMetadata);
    for (const [key, label] of [['title', 'Title'], ['notes', 'Notes']] as const) {
      if (metadata.has(key)) row(label, text(metadata.get(key)), 'text');
    }
    row('Duration', recordDuration(record), 'seconds');
    for (const [key, label, unit, rule] of [
      ['distance', 'Distance', 'km', 'distance'],
      ['calories', 'Calories', 'kcal', 'positive'],
      ['elevationGained', 'Elevation Gain', 'meters', 'positive'],
      ['elevationLoss', 'Elevation Loss', 'meters', 'positive'],
      ['averageHeartRate', 'Avg Heart Rate', 'bpm', 'rounded'],
      ['heartRateMin', 'Min Heart Rate', 'bpm', 'rounded'],
      ['heartRateMax', 'Max Heart Rate', 'bpm', 'rounded'],
      ['averageSpeed', 'Average Speed', 'm/s', 'raw'],
      ['averagePaceSecondsPerKm', 'Average Pace', 'sec/km', 'raw'],
      ['maxSpeed', 'Max Speed', 'm/s', 'raw'],
      ['cyclingCadenceAvg', 'Avg Cadence', 'rpm', 'rounded'],
      ['cyclingCadenceMax', 'Max Cycling Cadence', 'rpm', 'rounded'],
      ['stepsCadenceAvg', 'Avg Cadence', 'spm', 'rounded'],
      ['stepsCadenceMax', 'Max Steps Cadence', 'steps/min', 'rounded'],
      ['powerAvg', 'Avg Power', 'W', 'rounded'],
      ['powerMax', 'Max Power', 'W', 'rounded'],
    ] as const) {
      const reading = optionalDouble(record, key);
      if (reading === undefined) continue;
      const number = Number(reading.lexeme);
      if ((rule === 'distance' || rule === 'positive') && number <= 0) continue;
      if (rule === 'rounded') row(label, Math.round(number), unit);
      else if (rule === 'distance') row(label, fixed(units.distance(number), 2), units.distanceUnit);
      else row(label, reading.lexeme, unit);
    }
    const access = record.has('routeAccess') ? text(record.get('routeAccess')) : 'NO_DATA';
    const route = items(record.get('route'));
    row('Route Access', access.toLowerCase(), '');
    if (route.length) row('Route Points', route.length, 'count');
    for (const [index, value] of items(record.get('laps')).entries()) {
      const lap = workoutInterval(value, ['length']);
      const at = detailed ? timestamp(lap.record, 'startTime', 'exactStartTime') : lap.start;
      row('Lap ' + (index + 1) + ' Duration', elapsed(lap.start, lap.end), 'seconds', at);
      const distance = optionalDouble(lap.record, 'length');
      if (distance !== undefined) row('Lap ' + (index + 1) + ' Distance', distance.lexeme, 'meters', at);
    }
    for (const value of items(record.get('splits'))) {
      const split = workoutInterval(value, ['index', 'duration', 'distance', 'averageHeartRate']);
      const index = integer(split.record.get('index'), -2_147_483_648, 2_147_483_647);
      const at = detailed ? timestamp(split.record, 'startTime', 'exactStartTime') : split.start;
      row('Split ' + index + ' Duration', recordDuration(split.record), 'seconds', at);
      const distance = optionalDouble(split.record, 'distance');
      const hr = optionalDouble(split.record, 'averageHeartRate');
      if (distance !== undefined) row('Split ' + index + ' Distance', distance.lexeme, 'meters', at);
      if (hr !== undefined) row('Split ' + index + ' Average Heart Rate', hr.lexeme, 'bpm', at);
    }
    for (const value of items(record.get('segments'))) {
      const segment = workoutInterval(value, ['type', 'repetitions']);
      const facts = segment.record;
      if (facts.has('repetitions')) row(text(facts.get('type')) + ' Repetitions',
        integer(facts.get('repetitions'), -2_147_483_648, 2_147_483_647), 'count',
        detailed ? timestamp(facts, 'startTime', 'exactStartTime') : segment.start);
    }
    if (!detailed) continue;
    for (const point of route) {
      const facts = fields(point);
      const at = timestamp(facts);
      const latitude = workoutDouble(facts.get('latitude')).lexeme;
      const longitude = workoutDouble(facts.get('longitude')).lexeme;
      row('Route Point', latitude + ';' + longitude, 'lat;lon', at);
      const altitude = optionalDouble(facts, 'altitude');
      if (altitude !== undefined) row('Route Altitude', altitude.lexeme, 'meters', at);
    }
    for (const [key, label, unit] of [
      ['heartRateSamples', 'Heart Rate', 'bpm'], ['speedSamples', 'Speed', 'm/s'],
      ['cyclingCadenceSamples', 'Cycling Cadence', 'rpm'], ['stepsCadenceSamples', 'Steps Cadence', 'steps/min'],
      ['powerSamples', 'Power', 'W'], ['elevationSamples', 'Elevation', 'meters'],
    ] as const) {
      for (const value of items(record.get(key))) {
        const facts = fields(value);
        row(label + ' Sample', workoutDouble(facts.get('value')).lexeme, unit, timestamp(facts));
      }
    }
  }
}
