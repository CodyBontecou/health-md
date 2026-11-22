import type { V7Clock } from './android-v7-preview-presentation.js';
import type { JsonEntry, JsonValue } from '../../encoding/types.js';
import { entry, exactTimestamp, fields, integer, invalid, localDateTime, object, string, text } from './android-v7-body-json-preview.js';
import type { Fields } from './android-v7-body-json-preview.js';
import { durationSeconds, formatDuration, intervalFields, intervalKeys, items } from './android-v7-preview-presentation.js';

type Append = (category: string, label: string, value: string, unit: string, at?: string) => void;
const medicalKeys = [
  'type', 'typeRaw', 'dataSourceId', 'medicalResourceId', 'fhirVersion', 'fhirResourceType',
  'fhirResourceTypeRaw', 'fhirResourceId', 'fhirResourceJson',
] as const;

function number(value: number): JsonValue {
  return { kind: 'number', lexeme: String(value) };
}

function whole(value: JsonValue | undefined): number {
  return integer(value, -2_147_483_648, 2_147_483_647);
}

function optionalText(facts: Fields, key: string): string | undefined {
  return facts.has(key) ? text(facts.get(key)) : undefined;
}

export function workoutDisplayName(type: JsonValue | undefined): string {
  const name = text(type);
  if (!/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/u.test(name)) invalid();
  return name.toLowerCase().split('_').map(word => word === 'hiit' ? 'HIIT' : word[0]!.toUpperCase() + word.slice(1)).join(' ');
}

function plans(raw: JsonValue | undefined) {
  return items(raw).map(value => {
    const record = fields(value, [...intervalKeys.filter(key => key !== 'source'), 'workoutType', 'duration', 'hasExplicitTime',
      'exerciseTypeRaw', 'id', 'completedExerciseSessionId', 'title', 'notes', 'blockCount', 'stepCount', 'blockDescriptions']);
    const explicit = record.get('hasExplicitTime');
    if (explicit?.kind !== 'boolean' || !record.has('duration')) invalid();
    return {
      record, explicit,
      name: workoutDisplayName(record.get('workoutType')),
      start: localDateTime(record.get('startTime')),
      end: localDateTime(record.get('endTime')),
      seconds: Math.trunc(durationSeconds(record.get('duration'))),
      completed: optionalText(record, 'completedExerciseSessionId'),
      title: optionalText(record, 'title'),
      notes: optionalText(record, 'notes'),
      blocks: record.has('blockCount') ? whole(record.get('blockCount')) : 0,
    };
  });
}

function medical(raw: JsonValue | undefined) {
  const record = raw === undefined ? new Map<string, JsonValue>() : fields(raw, ['countsByType', 'resources']);
  const resources = items(record.get('resources'));
  const counts = record.has('countsByType') ? fields(record.get('countsByType')) : new Map<string, JsonValue>();
  const entries = [...counts.keys()].sort().map(type => [type, whole(counts.get(type))] as const);
  return { resources, entries, hasData: resources.length > 0 || entries.length > 0 };
}

export function plannedMedicalJson(source: Fields, detailed: boolean): JsonEntry[] {
  const output: JsonEntry[] = [];
  const planned = plans(source.get('plannedWorkouts'));
  if (planned.length) {
    output.push(entry('plannedWorkouts', { kind: 'array', items: planned.map(plan => {
      const keys = [
        entry('type', string(plan.name)),
        entry('startTimeISO', string(plan.start)),
        entry('endTimeISO', string(plan.end)),
        entry('duration', number(plan.seconds)),
        entry('hasExplicitTime', plan.explicit),
        entry('exerciseTypeRaw', number(whole(plan.record.get('exerciseTypeRaw')))),
      ];
      for (const [key, value] of [['completedExerciseSessionId', plan.completed], ['title', plan.title], ['notes', plan.notes]] as const) {
        if (value !== undefined) keys.push(entry(key, string(value)));
      }
      keys.push(entry('blockCount', number(plan.blocks)),
        entry('stepCount', number(plan.record.has('stepCount') ? whole(plan.record.get('stepCount')) : 0)));
      const descriptions = items(plan.record.get('blockDescriptions'));
      if (descriptions.length) keys.push(entry('blockDescriptions', { kind: 'array', items: descriptions.map(item => string(text(item))) }));
      return object([...keys, ...intervalFields(plan.record, detailed)]);
    }) }));
  }
  const records = medical(source.get('medicalResources'));
  if (records.hasData) {
    const resources = records.resources.map(raw => {
      const record = fields(raw, medicalKeys);
      return object(medicalKeys.map(key => entry(key, key === 'typeRaw' || key === 'fhirResourceTypeRaw'
        ? number(whole(record.get(key))) : string(text(record.get(key))))));
    });
    output.push(entry('medicalResources', object([
      entry('count', number(resources.length)),
      entry('countsByType', object(records.entries.map(([type, count]) => entry(type, number(count))))),
      entry('resources', { kind: 'array', items: resources }),
    ])));
  }
  return output;
}

export function appendPlannedMedicalCsv(append: Append, source: Fields, detailed: boolean, clock: V7Clock): void {
  for (const plan of plans(source.get('plannedWorkouts'))) {
    const exact = plan.record.get('exactStartTime');
    const at = !detailed || exact === undefined ? '' : text(exactTimestamp(exact).entries[0]!.value);
    const row = (label: string, value: string, unit: string, at = '') => append('Planned Workouts', plan.name + ' ' + label, value, unit, at);
    row('Start Time', clock(plan.start), 'time', at);
    row('Duration', String(plan.seconds), 'seconds');
    row('Has Explicit Time', String(plan.explicit.value), 'boolean');
    if (plan.title !== undefined) row('Title', plan.title, 'text');
    if (plan.notes !== undefined) row('Notes', plan.notes, 'text');
    row('Blocks', String(plan.blocks), 'count');
  }
  const records = medical(source.get('medicalResources'));
  if (records.hasData) {
    append('Medical Resources', 'Resource Count', String(records.resources.length), 'count');
    for (const [type, count] of records.entries) append('Medical Resources', type, String(count), 'count');
  }
}

export function plannedMedicalText(source: Fields, clock: V7Clock) {
  const plansMarkdown: string[] = [];
  const medicalMarkdown: string[] = [];
  const yaml: string[] = [];
  const planned = plans(source.get('plannedWorkouts'));
  if (planned.length) {
    yaml.push('planned_workout_count: ' + planned.length);
    for (const plan of planned) {
      const duration = plan.seconds < 0 ? Math.trunc(plan.seconds / 60) + 'm' : formatDuration(plan.seconds);
      let bullet = '- **' + (plan.title ?? plan.name) + '** — ' + duration + ' (at ' + clock(plan.start) + ')';
      if (!plan.explicit.value) bullet += ' — flexible time';
      if (plan.blocks > 0) bullet += ' — ' + plan.blocks + ' blocks';
      if (plan.completed !== undefined) bullet += ' — completed';
      plansMarkdown.push(bullet);
      if (plan.notes && /[^\p{White_Space}\u001c-\u001f]/u.test(plan.notes)) plansMarkdown.push('  - Notes: ' + plan.notes);
    }
  }
  const records = medical(source.get('medicalResources'));
  if (records.hasData) {
    if (records.resources.length) yaml.push('medical_resource_count: ' + records.resources.length);
    medicalMarkdown.push('- **FHIR resources:** ' + records.resources.length);
    for (const [type, count] of records.entries) {
      const label = type.replaceAll('_', ' ');
      medicalMarkdown.push('- **' + label.slice(0, 1).toUpperCase() + label.slice(1) + ':** ' + count);
    }
  }
  return { yaml, plansMarkdown, medicalMarkdown };
}
