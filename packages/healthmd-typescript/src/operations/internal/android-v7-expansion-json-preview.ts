import type { JsonEntry, JsonValue } from '../../encoding/types.js';
import {
  bodyPreview, date, double, entry, fields, integer, invalid,
  localDateTime, object, parse, pretty, previewDocument, sample, savedSettings, string, text,
} from './android-v7-body-json-preview.js';
import type { Fields, ObjectValue } from './android-v7-body-json-preview.js';
import { cyclingMetrics, mobilityFacts, mobilityJson, sleepJson } from './android-v7-sleep-mobility-preview.js';
import { metricV7Units } from './android-v7-units.js';
import type { V7Units } from './android-v7-units.js';
import type { V7Clock } from './android-v7-preview-presentation.js';
import { defaultV7Clock, intervalFields, intervalKeys } from './android-v7-preview-presentation.js';
import { mindfulnessJson, reproductiveJson } from './android-v7-reproductive-mindfulness-preview.js';
import { plannedMedicalJson } from './android-v7-planned-medical-preview.js';
import { provenanceJson } from './android-v7-provenance-preview.js';
import { completedWorkoutsJson } from './android-v7-completed-workouts-preview.js';
import { defaultExpansionDetail } from './android-v7-detail-selection.js';
import type { V7Detail } from './android-v7-detail-selection.js';
import { heartVitalsJson } from './android-v7-heart-vitals-preview.js';

const activityOrder = [
  'steps', 'activeCalories', 'totalCalories', 'basalEnergyBurned', 'exerciseMinutes', 'flightsClimbed',
  'walkingRunningDistance', 'cyclingDistance', 'elevationGained', 'wheelchairPushes', 'swimmingDistance',
  'swimmingStrokes', 'wheelchairDistance', 'downhillSnowSportsDistance', 'activityIntensityMinutes',
  'moderateActivityMinutes', 'vigorousActivityMinutes',
];
const activityDetails = ['activeCaloriesSamples', 'totalCaloriesSamples', 'distanceSamples', 'floorsSamples', 'elevationSamples'];
const activityCounts = new Set(['steps', 'flightsClimbed', 'wheelchairPushes', 'swimmingStrokes', 'activityIntensityMinutes']);
const distanceKeys = new Set(['walkingRunningDistance', 'cyclingDistance', 'wheelchairDistance', 'downhillSnowSportsDistance']);
const nutritionOrder = [
  'dietaryEnergy', 'energyFromFat', 'protein', 'carbohydrates', 'fat', 'saturatedFat', 'monounsaturatedFat',
  'polyunsaturatedFat', 'unsaturatedFat', 'transFat', 'fiber', 'sugar', 'sodium', 'potassium', 'calcium', 'iron',
  'magnesium', 'zinc', 'phosphorus', 'iodine', 'selenium', 'copper', 'manganese', 'chromium', 'molybdenum', 'chloride',
  'vitaminA', 'vitaminB6', 'vitaminB12', 'vitaminC', 'vitaminD', 'vitaminE', 'vitaminK', 'thiamin', 'riboflavin',
  'niacin', 'folate', 'folicAcid', 'pantothenicAcid', 'biotin', 'cholesterol', 'water', 'caffeine',
];
const vitamins = [
  ['vitaminA', 'vitamin_a_ug', 1], ['vitaminB6', 'vitamin_b6_mg', 2], ['vitaminB12', 'vitamin_b12_ug', 2],
  ['vitaminC', 'vitamin_c_mg', 1], ['vitaminD', 'vitamin_d_ug', 1], ['vitaminE', 'vitamin_e_mg', 2],
  ['vitaminK', 'vitamin_k_ug', 1], ['thiamin', 'thiamin_mg', 2], ['riboflavin', 'riboflavin_mg', 2],
  ['niacin', 'niacin_mg', 1], ['folate', 'folate_ug', 1], ['biotin', 'biotin_ug', 1], ['pantothenicAcid', 'pantothenic_acid_mg', 2],
] as const;
const minerals = [
  ['calcium', 'calcium_mg', 1], ['iron', 'iron_mg', 2], ['potassium', 'potassium_mg', 1],
  ['magnesium', 'magnesium_mg', 1], ['phosphorus', 'phosphorus_mg', 1], ['zinc', 'zinc_mg', 2],
  ['selenium', 'selenium_ug', 1], ['copper', 'copper_mg', 3], ['manganese', 'manganese_mg', 2],
  ['chromium', 'chromium_ug', 1], ['molybdenum', 'molybdenum_ug', 1], ['chloride', 'chloride_mg', 1], ['iodine', 'iodine_ug', 1],
] as const;

function computedDouble(value: number): JsonValue {
  const magnitude = Math.abs(value);
  if (!Number.isFinite(value) || magnitude >= 10_000_000 || (magnitude > 0 && magnitude < 0.001)) invalid();
  const lexeme = Object.is(value, -0) ? '-0.0' : Number.isInteger(value) ? `${value}.0` : String(value);
  return { kind: 'number', lexeme };
}

function roundKotlin(value: number, decimals: number): JsonValue {
  const scale = 10 ** decimals;
  const scaled = value * scale;
  const floor = Math.floor(scaled);
  const rounded = scaled - floor === 0.5 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(scaled);
  return computedDouble(rounded === 0 && value < 0 ? -0 : rounded / scale);
}

function doubles(source: Fields, keys: readonly string[]): JsonEntry[] {
  const entries: JsonEntry[] = [];
  for (const key of keys) {
    const value = source.get(key);
    if (value !== undefined) entries.push(entry(key, double(value)));
  }
  return entries;
}

function strings(source: Fields, keys: readonly string[]): JsonEntry[] {
  const entries: JsonEntry[] = [];
  for (const key of keys) {
    const value = source.get(key);
    if (value !== undefined) entries.push(entry(key, string(text(value))));
  }
  return entries;
}

function interval(value: JsonValue, extras: readonly string[]): { record: Fields; times: JsonEntry[] } {
  const record = fields(value, [...intervalKeys, ...extras]);
  return { record, times: [
    entry('startTimeISO', string(localDateTime(record.get('startTime')))),
    entry('endTimeISO', string(localDateTime(record.get('endTime')))),
  ] };
}

function intensity(value: JsonValue): ObjectValue {
  const { record, times } = interval(value, ['duration', 'intensity']);
  const duration = Math.trunc(Number(double(record.get('duration')).lexeme));
  if (duration < 0) invalid();
  return object([...times, entry('duration', { kind: 'number', lexeme: String(duration) }),
    entry('intensity', string(text(record.get('intensity')))), ...strings(record, ['source']), ...intervalFields(record)]);
}

const mealMeasurements = ['dietaryEnergy', 'energyFromFat', 'protein', 'carbohydrates', 'fat'];
function meal(value: JsonValue): ObjectValue {
  const { record, times } = interval(value, ['name', 'mealType', ...mealMeasurements]);
  return object([...times, ...strings(record, ['name', 'mealType']), ...doubles(record, mealMeasurements),
    ...strings(record, ['source']), ...intervalFields(record)]);
}

function addRecords(entries: JsonEntry[], key: string, value: JsonValue | undefined, render: (value: JsonValue) => ObjectValue) {
  if (value === undefined) return;
  if (value.kind !== 'array' || value.items.length > 32) invalid();
  if (value.items.length) entries.push(entry(key, { kind: 'array', items: value.items.map(render) }));
}

function activity(facts: Fields, mobility: Fields, detail: V7Detail): JsonEntry[] {
  const output: JsonEntry[] = [];
  for (const key of activityOrder) {
    const number = facts.get(key);
    if (number === undefined) continue;
    if (activityCounts.has(key)) integer(number, -2147483648, 2147483647);
    else double(number);
    if (key !== 'wheelchairDistance' && key !== 'downhillSnowSportsDistance') {
      output.push(entry(key === 'wheelchairPushes' ? 'pushCount' : key, number));
    }
    if (distanceKeys.has(key)) output.push(entry(key + 'Km', computedDouble(Number(double(number).lexeme) / 1000)));
  }
  output.push(...doubles(mobility, ['vo2Max']));
  if (detail.detailed('mobility')) output.push(...strings(mobility, ['vo2MaxMeasurementMethod']));
  if (detail.detailed('activity')) {
    addRecords(output, 'stepSamples', facts.get('stepSamples'), record => sample(record, true, true));
    addRecords(output, 'activityIntensity', facts.get('activityIntensityEntries'), intensity);
    for (const key of activityDetails) addRecords(output, key, facts.get(key), record => sample(record, true));
  }
  return output.length === 0 ? [] : [entry('activity', object(output))];
}

function cycling(activity: Fields, mobility: Fields): JsonEntry[] {
  const output: JsonEntry[] = [];
  const distance = activity.get('cyclingDistance');
  if (distance !== undefined) output.push(entry('cycling_km', roundKotlin(Number(double(distance).lexeme) / 1000, 2)));
  for (const [key, label] of cyclingMetrics) {
    const value = mobility.get(key);
    if (value !== undefined) output.push(entry(label, roundKotlin(Number(double(value).lexeme), 0)));
  }
  return output.length ? [entry('cyclingPerformance', object(output))] : [];
}

function nutrition(value: JsonValue, detailed: boolean): JsonEntry[] {
  const facts = fields(value, [...nutritionOrder, 'meals', 'hydrationSamples']);
  const output = doubles(facts, nutritionOrder);
  if (detailed) {
    addRecords(output, 'meals', facts.get('meals'), meal);
    addRecords(output, 'hydrationSamples', facts.get('hydrationSamples'), record => sample(record, true));
  }
  const sections = output.length === 0 ? [] : [entry('nutrition', object(output))];
  for (const [name, metrics] of [['vitamins', vitamins], ['minerals', minerals]] as const) {
    const others: JsonEntry[] = [];
    for (const [field, key, precision] of metrics) {
      const number = facts.get(field);
      if (number !== undefined) others.push(entry(key, roundKotlin(Number(double(number).lexeme), precision)));
    }
    if (others.length) sections.push(entry(name, object(others)));
  }
  return sections;
}

/** Private comparison for the three explicit Android expansion groups. */
export async function renderAndroidV7ExpansionJsonPreview(settings: Uint8Array, capture: Uint8Array): Promise<Uint8Array> {
  const expectedKeys = Object.keys(savedSettings);
  const saved = fields(await parse(settings), expectedKeys);
  const details = fields(saved.get('detailOverrides'), ['activity', 'body', 'nutrition']);
  if (details.size !== 3 || [...details.values()].some(value => text(value) !== 'detailed')) invalid();
  for (const key of expectedKeys as (keyof typeof savedSettings)[]) {
    if (key === 'detailOverrides') continue;
    const value = saved.get(key);
    if (!value || pretty(value) !== JSON.stringify(savedSettings[key], null, 4)) invalid();
  }

  const captured = fields(await parse(capture), ['date', 'activity', 'body', 'nutrition']);
  return renderAndroidV7ExpansionJsonDocument(captured, 32_768);
}

export function renderAndroidV7ExpansionJsonDocument(
  captured: Fields, maximumBytes: number, detail = defaultExpansionDetail, displayDate = date(captured.get('date')),
  clock: V7Clock = defaultV7Clock, units: V7Units = metricV7Units,
): Uint8Array {
  const output: JsonEntry[] = [];
  const provenance = captured.get('compatibilityProvenance');
  if (provenance !== undefined) output.push(provenanceJson(provenance));
  const sleepFacts = captured.get('sleep');
  if (sleepFacts !== undefined) output.push(...sleepJson(sleepFacts, detail.sleep, clock));
  const rawActivity = captured.get('activity');
  const activityFacts = rawActivity === undefined ? new Map()
    : fields(rawActivity, [...activityOrder, ...activityDetails, 'stepSamples', 'activityIntensityEntries']);
  const mobility = mobilityFacts(captured.get('mobility'));
  output.push(...activity(activityFacts, mobility, detail), ...cycling(activityFacts, mobility));
  output.push(...heartVitalsJson(captured, detail));
  if (captured.has('body')) {
    const body = bodyPreview(captured.get('body'), false, detail.detailed('body'));
    if (body.entries.length) output.push(entry('body', body));
  }
  const nutritionFacts = captured.get('nutrition');
  if (nutritionFacts !== undefined) output.push(...nutrition(nutritionFacts, detail.detailed('nutrition')));
  output.push(...mobilityJson(mobility, detail.detailed('mobility')));
  const reproductive = captured.get('reproductiveHealth');
  if (reproductive !== undefined) output.push(...reproductiveJson(reproductive, detail.detailed('reproductive_health')));
  const mindfulness = captured.get('mindfulness');
  if (mindfulness !== undefined) output.push(...mindfulnessJson(mindfulness, detail.detailed('mindfulness')));
  output.push(...plannedMedicalJson(captured, detail.detailed('workouts')));
  output.push(...completedWorkoutsJson(captured.get('workouts'), detail.detailed('workouts'), clock, units));
  if (!output.length) invalid();
  return previewDocument(displayDate, output, maximumBytes, units.preference.toLowerCase());
}
