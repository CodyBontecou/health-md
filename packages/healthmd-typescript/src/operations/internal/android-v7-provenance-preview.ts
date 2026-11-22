import type { JsonEntry, JsonValue } from '../../encoding/types.js';
import { entry, fields, invalid, object, string, text } from './android-v7-body-json-preview.js';
import { items } from './android-v7-preview-presentation.js';

type Append = (category: string, label: string, value: string, unit: string) => void;
const provenanceKeys = [
  'mergePolicyId', 'providerIdsAttempted', 'providerIdsSucceeded', 'providerFailures', 'categorySelections',
  'workoutDetailSources', 'workoutSources', 'workoutDedupeDecisions',
];

const strings = (value: JsonValue | undefined): string[] => items(value).map(text);
const array = (values: readonly JsonValue[]): JsonValue => ({ kind: 'array', items: values });
const stringList = (values: readonly string[]) => array(values.map(string));

function provenance(raw: JsonValue) {
  const facts = fields(raw, provenanceKeys);
  if (!facts.has('providerIdsAttempted')) invalid();
  const failures = items(facts.get('providerFailures')).map(value => {
    const record = fields(value, ['providerId', 'operation', 'errorType', 'message']);
    return {
      providerId: text(record.get('providerId')), operation: text(record.get('operation')), errorType: text(record.get('errorType')),
      message: record.has('message') ? text(record.get('message')) : undefined,
    };
  });
  const categories = items(facts.get('categorySelections')).map(value => {
    const record = fields(value, ['category', 'chosenProviderId', 'omittedOverlappingProviderIds']);
    return {
      category: text(record.get('category')),
      chosen: record.has('chosenProviderId') ? text(record.get('chosenProviderId')) : undefined,
      omitted: strings(record.get('omittedOverlappingProviderIds')),
    };
  });
  const detailSources = items(facts.get('workoutDetailSources')).map(value => {
    const record = fields(value, ['workoutId', 'sourceIdsByDetail']);
    const sources = fields(record.get('sourceIdsByDetail'));
    return {
      workoutId: text(record.get('workoutId')),
      details: [...sources.keys()].sort().map(key => [key, strings(sources.get(key))] as const),
    };
  });
  const workoutSources = items(facts.get('workoutSources')).map(value => {
    const record = fields(value, ['workoutId', 'providerId', 'providerWorkoutId']);
    return {
      workoutId: text(record.get('workoutId')), providerId: text(record.get('providerId')),
      providerWorkoutId: text(record.get('providerWorkoutId')),
    };
  });
  const dedupe = items(facts.get('workoutDedupeDecisions')).map(value => {
    const record = fields(value, ['keptProviderId', 'keptWorkoutId', 'omittedProviderId', 'omittedWorkoutId', 'reason']);
    return {
      keptProviderId: text(record.get('keptProviderId')), keptWorkoutId: text(record.get('keptWorkoutId')),
      omittedProviderId: text(record.get('omittedProviderId')), omittedWorkoutId: text(record.get('omittedWorkoutId')),
      reason: text(record.get('reason')),
    };
  });
  return {
    policy: text(facts.get('mergePolicyId')),
    attempted: strings(facts.get('providerIdsAttempted')), succeeded: strings(facts.get('providerIdsSucceeded')),
    failures, categories, detailSources, workoutSources, dedupe,
  };
}

function textObject(record: Readonly<Record<string, string | undefined>>) {
  return object(Object.entries(record).flatMap(([key, value]) => value === undefined ? [] : [entry(key, string(value))]));
}

export function provenanceJson(raw: JsonValue): JsonEntry {
  const data = provenance(raw);
  return entry('metadata', object([entry('provenance', object([
    entry('mergePolicyId', string(data.policy)),
    entry('providerIdsAttempted', stringList(data.attempted)),
    entry('providerIdsSucceeded', stringList(data.succeeded)),
    entry('providerFailures', array(data.failures.map(textObject))),
    entry('categorySelections', array(data.categories.map(({ category, chosen, omitted }) => {
      const entries = [entry('category', string(category))];
      if (chosen !== undefined) entries.push(entry('chosenProviderId', string(chosen)));
      return object([...entries, entry('omittedOverlappingProviderIds', stringList(omitted))]);
    }))),
    entry('workoutDetailSources', array(data.detailSources.map(({ workoutId, details }) => object([
      entry('workoutId', string(workoutId)),
      entry('sourceIdsByDetail', object(details.map(([key, ids]) => entry(key, stringList([...ids].sort()))))),
    ])))),
    entry('workoutSources', array(data.workoutSources.map(textObject))),
    entry('workoutDedupeDecisions', array(data.dedupe.map(textObject))),
  ]))]));
}

export function appendProvenanceCsv(append: Append, raw: JsonValue): void {
  const data = provenance(raw);
  const row = (label: string, value: string) => append('Metadata', label, value, '');
  row('Merge Policy', data.policy);
  row('Providers Attempted', data.attempted.join(';'));
  row('Providers Succeeded', data.succeeded.join(';'));
  for (const { providerId, errorType } of data.failures) row('Provider Failure', providerId + ':' + errorType);
  for (const { category, chosen, omitted } of data.categories) {
    row('Category Source ' + category, (chosen ?? 'none') + (omitted.length ? '; omitted=' + omitted.join('|') : ''));
  }
  for (const { workoutId, details } of data.detailSources) {
    for (const [key, ids] of details) row('Workout Source ' + key, workoutId + ':' + ids.join('|'));
  }
  for (const { workoutId, providerId, providerWorkoutId } of data.workoutSources) {
    row('Workout Provider', workoutId + ':' + providerId + ':' + providerWorkoutId);
  }
  for (const decision of data.dedupe) {
    row('Workout Dedupe', decision.keptProviderId + ':' + decision.keptWorkoutId + '<-' +
      decision.omittedProviderId + ':' + decision.omittedWorkoutId + ':' + decision.reason);
  }
}

function yamlList(values: readonly string[]): string {
  return '[' + values.map(value => '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"').join(', ') + ']';
}

export function provenanceText(raw: JsonValue) {
  const data = provenance(raw);
  const workoutSources = data.workoutSources.map(({ workoutId, providerId, providerWorkoutId }) =>
    workoutId + '=' + providerId + ':' + providerWorkoutId);
  const yaml = [
    'merge_policy: ' + data.policy,
    'providers_attempted: ' + yamlList(data.attempted),
    'providers_succeeded: ' + yamlList(data.succeeded),
    'providers_failed: ' + yamlList(data.failures.map(({ providerId, errorType }) => providerId + ':' + errorType)),
    'category_selections: ' + yamlList(data.categories.map(({ category, chosen, omitted }) =>
      category + '=' + (chosen ?? 'none') + ';omitted=' + omitted.join('|'))),
    'workout_sources: ' + yamlList(workoutSources),
    'workout_detail_sources: ' + yamlList(data.detailSources.flatMap(({ workoutId, details }) =>
      details.map(([detail, ids]) => workoutId + ':' + detail + '=' + ids.join('|')))),
    'workout_dedupe_decisions: ' + yamlList(data.dedupe.map(decision =>
      'keep=' + decision.keptProviderId + ':' + decision.keptWorkoutId +
      ';omit=' + decision.omittedProviderId + ':' + decision.omittedWorkoutId + ';reason=' + decision.reason)),
  ].map(line => 'healthmd_all_connected_' + line);
  const markdown = [
    '> All-connected provenance: attempted=' + data.attempted.join(',') + '; succeeded=' + data.succeeded.join(',') +
      '; failed=' + data.failures.map(({ providerId, errorType }) => providerId + '(' + errorType + ')').join(',') +
      '; merge-policy=' + data.policy + '.',
    '> Category selections: ' + (data.categories.map(({ category, chosen, omitted }) =>
      category + '=' + (chosen ?? 'none') + (omitted.length ? ' (omitted ' + omitted.join('|') + ')' : '')).join('; ') || 'none') + '.',
    '> Workout sources: ' + (workoutSources.join('; ') || 'none') + '.',
  ];
  if (data.detailSources.length) {
    markdown.push('> Workout detail sources: ' + data.detailSources.map(({ workoutId, details }) =>
      workoutId + '=' + details.map(([detail, ids]) => detail + ':' + ids.join(',')).join('|')).join('; ') + '.');
  }
  markdown.push('> Workout dedupe decisions: ' + (data.dedupe.map(decision =>
    'kept ' + decision.keptProviderId + ':' + decision.keptWorkoutId + ', omitted ' +
    decision.omittedProviderId + ':' + decision.omittedWorkoutId + ' (' + decision.reason + ')').join('; ') || 'none') + '.', '');
  return { markdown, yaml };
}
