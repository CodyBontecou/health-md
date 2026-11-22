import { encodeUtf8 } from '../../encoding/utf8.js';
import { maximumFolderCaptureBytes } from './android-v7-folder-limits.js';
import type { JsonValue } from '../../encoding/types.js';
import {
  date, double, fields, integer, invalid, localDateTime, parse, pretty, sample, savedSettings, text,
} from './android-v7-body-json-preview.js';
import type { Fields } from './android-v7-body-json-preview.js';
import { readV7MarkdownTemplate } from './android-v7-markdown-template.js';
import { readV7Frontmatter } from './android-v7-frontmatter.js';
import { v7Units } from './android-v7-units.js';
import type { V7Units } from './android-v7-units.js';
import type { V7Clock } from './android-v7-preview-presentation.js';
import { defaultV7Clock, fixed, items, nativeDouble, timestamp } from './android-v7-preview-presentation.js';
import { appendMobilityCsv, appendSleepCsv, cyclingMetrics, mobilityFacts } from './android-v7-sleep-mobility-preview.js';
import { appendMindfulnessCsv, appendReproductiveCsv } from './android-v7-reproductive-mindfulness-preview.js';
import { appendPlannedMedicalCsv } from './android-v7-planned-medical-preview.js';
import { appendProvenanceCsv } from './android-v7-provenance-preview.js';
import { appendCompletedWorkoutsCsv } from './android-v7-completed-workouts-preview.js';
import { selectedV7FolderFormats } from './android-v7-folder-format-selection.js';
import { readV7Detail } from './android-v7-detail-selection.js';
import type { V7Detail } from './android-v7-detail-selection.js';
import { appendHeartCsv, appendVitalsCsv } from './android-v7-heart-vitals-preview.js';

const activityRows = [
  ['steps', 'Steps', 'count'],
  ['activeCalories', 'Active Calories', 'kcal'],
  ['totalCalories', 'Total Calories', 'kcal'],
  ['basalEnergyBurned', 'Basal Energy', 'kcal'],
  ['exerciseMinutes', 'Exercise Minutes', 'minutes'],
  ['flightsClimbed', 'Flights Climbed', 'count'],
  ['walkingRunningDistance', 'Walking Running Distance', 'meters'],
  ['cyclingDistance', 'Cycling Distance', 'meters'],
  ['elevationGained', 'Elevation Gained', 'meters'],
  ['wheelchairPushes', 'Wheelchair Pushes', 'count'],
  ['swimmingDistance', 'Swimming Distance', 'meters'],
  ['swimmingStrokes', 'Swimming Strokes', 'count'],
  ['wheelchairDistance', 'Wheelchair Distance', 'meters'],
  ['downhillSnowSportsDistance', 'Downhill Snow Sports Distance', 'meters'],
  ['activityIntensityMinutes', 'Activity Intensity Minutes', 'minutes'],
  ['moderateActivityMinutes', 'Moderate Activity', 'minutes'],
  ['vigorousActivityMinutes', 'Vigorous Activity', 'minutes'],
] as const;

const nutritionRows = [
  ['dietaryEnergy', 'Dietary Energy', 'kcal'],
  ['energyFromFat', 'Energy From Fat', 'kcal'],
  ['protein', 'Protein', 'g'],
  ['carbohydrates', 'Carbohydrates', 'g'],
  ['fat', 'Fat', 'g'],
  ['saturatedFat', 'Saturated Fat', 'g'],
  ['monounsaturatedFat', 'Monounsaturated Fat', 'g'],
  ['polyunsaturatedFat', 'Polyunsaturated Fat', 'g'],
  ['unsaturatedFat', 'Unsaturated Fat', 'g'],
  ['transFat', 'Trans Fat', 'g'],
  ['fiber', 'Fiber', 'g'],
  ['sugar', 'Sugar', 'g'],
  ['sodium', 'Sodium', 'mg'],
  ['potassium', 'Potassium', 'mg'],
  ['calcium', 'Calcium', 'mg'],
  ['iron', 'Iron', 'mg'],
  ['magnesium', 'Magnesium', 'mg'],
  ['zinc', 'Zinc', 'mg'],
  ['phosphorus', 'Phosphorus', 'mg'],
  ['iodine', 'Iodine', 'mcg'],
  ['selenium', 'Selenium', 'mcg'],
  ['copper', 'Copper', 'mg'],
  ['manganese', 'Manganese', 'mg'],
  ['chromium', 'Chromium', 'mcg'],
  ['molybdenum', 'Molybdenum', 'mcg'],
  ['chloride', 'Chloride', 'mg'],
  ['vitaminA', 'Vitamin A', 'mcg'],
  ['vitaminB6', 'Vitamin B6', 'mg'],
  ['vitaminB12', 'Vitamin B12', 'mcg'],
  ['vitaminC', 'Vitamin C', 'mg'],
  ['vitaminD', 'Vitamin D', 'mcg'],
  ['vitaminE', 'Vitamin E', 'mg'],
  ['vitaminK', 'Vitamin K', 'mcg'],
  ['thiamin', 'Thiamin', 'mg'],
  ['riboflavin', 'Riboflavin', 'mg'],
  ['niacin', 'Niacin', 'mg'],
  ['folate', 'Folate', 'mcg'],
  ['folicAcid', 'Folic Acid', 'mcg'],
  ['pantothenicAcid', 'Pantothenic Acid', 'mg'],
  ['biotin', 'Biotin', 'mcg'],
  ['cholesterol', 'Cholesterol', 'mg'],
  ['water', 'Water', 'L'],
  ['caffeine', 'Caffeine', 'mg'],
] as const;

const vitaminsRows = [
  ['vitaminA', 'Vitamin A', 'µg', 1],
  ['vitaminB6', 'Vitamin B6', 'mg', 2],
  ['vitaminB12', 'Vitamin B12', 'µg', 2],
  ['vitaminC', 'Vitamin C', 'mg', 1],
  ['vitaminD', 'Vitamin D', 'µg', 1],
  ['vitaminE', 'Vitamin E', 'mg', 2],
  ['vitaminK', 'Vitamin K', 'µg', 1],
  ['thiamin', 'Thiamin', 'mg', 2],
  ['riboflavin', 'Riboflavin', 'mg', 2],
  ['niacin', 'Niacin', 'mg', 1],
  ['folate', 'Folate', 'µg', 1],
  ['biotin', 'Biotin', 'µg', 1],
  ['pantothenicAcid', 'Pantothenic Acid', 'mg', 2],
] as const;

const mineralsRows = [
  ['calcium', 'Calcium', 'mg', 1],
  ['iron', 'Iron', 'mg', 2],
  ['potassium', 'Potassium', 'mg', 1],
  ['magnesium', 'Magnesium', 'mg', 1],
  ['phosphorus', 'Phosphorus', 'mg', 1],
  ['zinc', 'Zinc', 'mg', 2],
  ['selenium', 'Selenium', 'µg', 1],
  ['copper', 'Copper', 'mg', 3],
  ['manganese', 'Manganese', 'mg', 2],
  ['chromium', 'Chromium', 'µg', 1],
  ['molybdenum', 'Molybdenum', 'µg', 1],
  ['chloride', 'Chloride', 'mg', 1],
  ['iodine', 'Iodine', 'µg', 1],
] as const;
const activityDetails = [
  ['activeCaloriesSamples', 'Active Calories Sample', 'kcal'],
  ['totalCaloriesSamples', 'Total Calories Sample', 'kcal'],
  ['distanceSamples', 'Distance Sample', 'meters'],
  ['floorsSamples', 'Flights Climbed Sample', 'count'],
  ['elevationSamples', 'Elevation Gained Sample', 'meters'],
] as const;
const bodyRows = [
  ['weight', 'Weight', 'kg', 1], ['height', 'Height', 'cm', 100], ['bmi', 'BMI', '', 1],
  ['bodyFatPercentage', 'Body Fat Percentage', 'percent', 100], ['leanBodyMass', 'Lean Body Mass', 'kg', 1],
  ['bodyWaterMass', 'Body Water Mass', 'kg', 1], ['boneMass', 'Bone Mass', 'kg', 1],
] as const;
const bodyDetails = [
  ['weightSamples', 'Weight Sample', 'kg', 1], ['heightSamples', 'Height Sample', 'meters', 1],
  ['bodyFatSamples', 'Body Fat Percentage Sample', 'percent', 100],
  ['leanBodyMassSamples', 'Lean Body Mass Sample', 'kg', 1], ['boneMassSamples', 'Bone Mass Sample', 'kg', 1],
  ['bodyWaterMassSamples', 'Body Water Mass Sample', 'kg', 1],
] as const;
const integerFields = new Set(['steps', 'flightsClimbed', 'wheelchairPushes', 'swimmingStrokes', 'activityIntensityMinutes']);
const pathSettings = ['filenameFormat', 'folderStructure', 'subfolder'] as const;
const settingsForCsv = { ...savedSettings, exportFormats: ['MARKDOWN', 'OBSIDIAN_BASES', 'JSON', 'CSV'] };

type Append = (category: string, metric: string, value: string, unit: string, time?: string) => void;
type Rule = readonly [string, string, string];

function rawNumber(value: JsonValue): string {
  return double(value).lexeme;
}

function cell(value: string): string {
  return /[,"\r\n]/u.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
}

function measurement(append: Append, category: string, name: string, unit: string, value: JsonValue, scale: number, digits?: number): void {
  const input = rawNumber(value);
  const number = Number(input) * scale;
  append(category, name, digits === undefined ? (scale === 1 ? input : nativeDouble(number)) : fixed(number, digits), unit);
}

function records(append: Append, category: string, name: string, unit: string, raw: JsonValue | undefined, scale = 1): void {
  for (const value of items(raw)) {
    sample(value, category !== 'Body');
    const fieldsOfSample = fields(value);
    const number = rawNumber(fieldsOfSample.get('value')!);
    const rendered = scale === 1 ? number : nativeDouble(Number(number) * scale);
    append(category, name, rendered, unit, timestamp(fieldsOfSample));
  }
}

function appendActivity(append: Append, raw: JsonValue | undefined, mobility: Fields, detailed: boolean): void {
  const activity = raw === undefined ? new Map() : fields(raw, [...activityRows.map(([key]) => key), ...activityDetails.map(([key]) => key),
    'stepSamples', 'activityIntensityEntries']);
  for (const [key, name, unit] of activityRows) {
    const value = activity.get(key);
    if (value === undefined) continue;
    const rendered = integerFields.has(key) ? String(integer(value, -2147483648, 2147483647)) : rawNumber(value);
    append('Activity', name, rendered, unit);
  }
  const vo2 = mobility.get('vo2Max');
  if (vo2 !== undefined) append('Activity', 'Cardio Fitness (VO2 Max)', fixed(Number(rawNumber(vo2)), 1), 'mL/kg/min');
  if (detailed) {
    for (const value of items(activity.get('stepSamples'))) {
      sample(value, true, true);
      const record = fields(value);
      const stepCount = Math.trunc(Number(rawNumber(record.get('value')!)));
      append('Activity', 'Steps Sample', String(stepCount), 'count', timestamp(record));
    }
    for (const value of items(activity.get('activityIntensityEntries'))) {
      const record = fields(value, ['startTime', 'endTime', 'duration', 'intensity', 'source', 'metadata', 'exactStartTime', 'exactEndTime', 'identity']);
      const label = text(record.get('intensity'));
      if (!/^[a-z]+$/u.test(label)) invalid();
      const minutes = Math.trunc(Number(rawNumber(record.get('duration')!)) / 60);
      append('Activity', label[0]!.toUpperCase() + label.slice(1) + ' Activity', String(minutes), 'minutes',
        timestamp(record, 'startTime', 'exactStartTime'));
    }
    for (const [key, name, unit] of activityDetails) records(append, 'Activity', name, unit, activity.get(key));
  }
  const cycle = activity.get('cyclingDistance');
  if (cycle !== undefined) append('Cycling', 'Cycling Distance', fixed(Number(rawNumber(cycle)) / 1000, 2), 'km');
  for (const [key, , label, unit] of cyclingMetrics) {
    const value = mobility.get(key);
    if (value !== undefined) append('Cycling', label, fixed(Number(rawNumber(value)), 0), unit);
  }
}

function appendBody(append: Append, raw: JsonValue, detailed: boolean, units: V7Units): void {
  const body = fields(raw, [...bodyRows.map(([key]) => key), ...bodyDetails.map(([key]) => key)]);
  for (const [key, name, unit, scale] of bodyRows) {
    const value = body.get(key);
    if (value === undefined) continue;
    if (unit === 'kg' || key === 'height') {
      const number = Number(rawNumber(value));
      const height = key === 'height';
      append('Body', name, fixed(height ? units.height(number) : units.weight(number), 1),
        height ? units.heightUnit : units.weightUnit);
    } else {
      measurement(append, 'Body', name, unit, value, scale);
    }
  }
  if (detailed) for (const [key, name, unit, scale] of bodyDetails) records(append, 'Body', name, unit, body.get(key), scale);
}

function appendNutrition(append: Append, raw: JsonValue, detailed: boolean): void {
  const nutrition = fields(raw, [...nutritionRows.map(([key]) => key), 'meals', 'hydrationSamples']);
  for (const [key, name, unit] of nutritionRows) {
    const value = nutrition.get(key);
    if (value !== undefined) append('Nutrition', name, rawNumber(value), unit);
  }
  for (const value of items(nutrition.get('meals'))) {
    const meal = fields(value, ['startTime', 'endTime', 'name', 'mealType', 'dietaryEnergy', 'energyFromFat', 'protein',
      'carbohydrates', 'fat', 'source', 'metadata', 'exactStartTime', 'exactEndTime', 'identity']);
    const start = detailed ? timestamp(meal, 'startTime', 'exactStartTime') : localDateTime(meal.get('startTime'));
    for (const [key, name, unit] of [
      ['name', 'Meal Name', ''], ['mealType', 'Meal Type', ''], ['energyFromFat', 'Meal Energy From Fat', 'kcal'],
    ] satisfies readonly Rule[]) {
      const field = meal.get(key);
      if (field !== undefined) append('Nutrition', name, unit ? rawNumber(field) : text(field), unit, start);
    }
  }
  if (detailed) records(append, 'Nutrition', 'Water Sample', 'L', nutrition.get('hydrationSamples'));
  for (const [category, rules] of [['Vitamins', vitaminsRows], ['Minerals', mineralsRows]] as const) {
    for (const [key, name, unit, precision] of rules) {
      const value = nutrition.get(key);
      if (value !== undefined) measurement(append, category, name, unit, value, 1, precision);
    }
  }
}

function folderDateFormatter(format: string, localized: JsonValue | undefined): (day: string) => string {
  if (format === 'US_LONG' || format === 'EU_LONG' || format === 'FRIENDLY') {
    // Android supplies the exact locale-sensitive spelling used by the native writer.
    const dates = fields(localized);
    if (!dates.size || dates.size > 65) invalid();
    for (const [day, raw] of dates) {
      date({ kind: 'string', value: day });
      const value = text(raw);
      const bytes = encodeUtf8(value);
      if (!bytes || bytes.length < 1 || bytes.length > 256 ||
          /[\u0000-\u001f\u007f\u0085\u2028\u2029]/u.test(value)) invalid();
    }
    return day => text(dates.get(day));
  }
  if (localized !== undefined) invalid();
  return day => numericFolderDate(day, format);
}

function numericFolderDate(day: string, format: string): string {
  const [year, month, dateOfMonth] = day.split('-');
  switch (format) {
    case 'ISO8601': return day;
    case 'US_SHORT': return `${month}/${dateOfMonth}/${year}`;
    case 'EU_DOT': return `${dateOfMonth}.${month}.${year}`;
    case 'EU_SHORT': return `${dateOfMonth}/${month}/${year}`;
    case 'COMPACT': return `${year}${month}${dateOfMonth}`;
    default: return invalid();
  }
}

function folderClock(format: string, localized: JsonValue | undefined): V7Clock {
  switch (format) {
    case 'HOUR_24':
    case 'HOUR_24_SECONDS':
      if (localized !== undefined) invalid();
      return format === 'HOUR_24' ? defaultV7Clock : local => local.slice(11, 19);
    case 'HOUR_12':
    case 'HOUR_12_SECONDS': {
      const periods = fields(localized, ['am', 'pm']);
      const am = text(periods.get('am'));
      const pm = text(periods.get('pm'));
      for (const period of [am, pm]) {
        const bytes = encodeUtf8(period);
        if (!bytes || bytes.length < 1 || bytes.length > 64 ||
            /[\u0000-\u001f\u007f\u0085\u2028\u2029]/u.test(period)) invalid();
      }
      return local => {
        const hours = Number(local.slice(11, 13));
        const minutesAndSeconds = local.slice(13, format === 'HOUR_12' ? 16 : 19);
        return (hours % 12 || 12) + minutesAndSeconds + ' ' + (hours < 12 ? am : pm);
      };
    }
    default: return invalid();
  }
}

const captureCategories = [
  'sleep', 'activity', 'heart', 'vitals', 'body', 'nutrition', 'mobility', 'reproductiveHealth',
  'mindfulness', 'workouts', 'plannedWorkouts', 'medicalResources',
];

function validateNativeSelection(saved: Fields) {
  // Kotlin has already applied both selections to the capture. These fields are only checked for wire shape.
  if (saved.has('dataTypes')) {
    for (const value of fields(saved.get('dataTypes'), captureCategories).values()) {
      if (value.kind !== 'boolean') invalid();
    }
  }
  if (saved.has('metricSelection')) {
    const metrics = fields(saved.get('metricSelection'), ['enabledMetrics', 'nativeDetailMetricIds']);
    const enabled = metrics.get('enabledMetrics');
    if (enabled !== undefined && (enabled.kind !== 'array' || enabled.items.some(item => item.kind !== 'string'))) invalid();
    const nativeDetail = metrics.get('nativeDetailMetricIds');
    if (nativeDetail !== undefined && (nativeDetail.kind !== 'array' || nativeDetail.items.length !== 0)) invalid();
  }
}

export async function readFourFormatPreview(configuration: JsonValue, capture: Uint8Array) {
  const keys = Object.keys(settingsForCsv);
  const saved = fields(configuration, [...keys, ...pathSettings, 'folderOrganization', 'localizedDisplayDates', 'localizedClockPeriods', 'dataTypes', 'metricSelection']);
  validateNativeSelection(saved);
  // Kotlin owns artifact paths; these settings are carried unchanged alongside the payload.
  for (const key of pathSettings) if (saved.has(key)) text(saved.get(key));
  if (saved.has('folderOrganization') && !['FLAT', 'BY_YEAR', 'BY_MONTH', 'BY_YEAR_MONTH'].includes(text(saved.get('folderOrganization')))) {
    invalid();
  }
  const metadata = saved.get('includeMetadata');
  if (metadata !== undefined && metadata.kind !== 'boolean') invalid();
  const detail = readV7Detail(saved.get('detailOverrides'));
  const defaults = Object.entries(settingsForCsv.formatCustomization);
  const customization = fields(saved.get('formatCustomization'), ['dateFormat', 'timeFormat', 'unitPreference', 'frontmatterConfig', 'markdownTemplate', ...defaults.map(([key]) => key)]);
  for (const [key, expected] of defaults) {
    const value = customization.get(key);
    if (!value || pretty(value) !== JSON.stringify(expected)) invalid();
  }
  const timeFormat = customization.has('timeFormat') ? text(customization.get('timeFormat')) : 'HOUR_24';
  const preference = customization.has('unitPreference') ? text(customization.get('unitPreference')) : 'METRIC';
  if (preference !== 'METRIC' && preference !== 'IMPERIAL') invalid();
  const format = customization.has('dateFormat') ? text(customization.get('dateFormat')) : 'ISO8601';
  for (const key of keys as (keyof typeof settingsForCsv)[]) {
    if (key === 'detailOverrides' || key === 'includeMetadata' || key === 'exportFormat' ||
        key === 'exportFormats' || key === 'formatCustomization') continue;
    const value = saved.get(key);
    if (!value || pretty(value) !== JSON.stringify(settingsForCsv[key], null, 4)) invalid();
  }

  const source = fields(await parse(capture, maximumFolderCaptureBytes), [
    'date', ...captureCategories, 'compatibilityProvenance',
  ]);
  // Kotlin omits settings that match their defaults.
  const day = date(source.get('date'));
  const formatDate = folderDateFormatter(format, saved.get('localizedDisplayDates'));
  return { source, detail, formats: selectedV7FolderFormats(saved),
    displayDate: formatDate(day), formatDate, frontmatter: readV7Frontmatter(customization.get('frontmatterConfig')),
    template: readV7MarkdownTemplate(customization.get('markdownTemplate')), units: v7Units(preference), clock: folderClock(timeFormat, saved.get('localizedClockPeriods')), includeMetadata: metadata?.value ?? true };
}

export function renderAndroidV7ExpansionCsvDocument(day: string, source: Fields, detail: V7Detail, maximumBytes: number, clock: V7Clock, units: V7Units): Uint8Array {
  const rows = ['Date,Category,Metric,Value,Unit,Timestamp'];
  const append: Append = (category, name, value, unit, time = '') => {
    rows.push([day, category, name, value, unit, time].map(cell).join(','));
  };
  append('Metadata', 'Schema Profile', 'android-analytical-v7', '');
  const provenance = source.get('compatibilityProvenance');
  if (provenance !== undefined) appendProvenanceCsv(append, provenance);
  const sleep = source.get('sleep');
  if (sleep !== undefined) appendSleepCsv(append, sleep, detail.sleep === 'detailed', clock);
  const mobility = mobilityFacts(source.get('mobility'));
  appendActivity(append, source.get('activity'), mobility, detail.detailed('activity'));
  for (const [group, renderer] of [['heart', appendHeartCsv], ['vitals', appendVitalsCsv],
    ['body', appendBody], ['nutrition', appendNutrition]] as const) {
    const value = source.get(group);
    if (value !== undefined) renderer(append, value, detail.detailed(group), units);
  }
  appendMobilityCsv(append, mobility);
  const reproductive = source.get('reproductiveHealth');
  if (reproductive !== undefined) appendReproductiveCsv(append, reproductive);
  const mindfulness = source.get('mindfulness');
  if (mindfulness !== undefined) appendMindfulnessCsv(append, mindfulness, detail.detailed('mindfulness'));
  appendPlannedMedicalCsv(append, source, detail.detailed('workouts'), clock);
  appendCompletedWorkoutsCsv(append, source.get('workouts'), detail.detailed('workouts'), clock, units);
  if (rows.length === 2) invalid();
  const result = encodeUtf8(rows.join('\n') + '\n');
  if (!result || result.length > maximumBytes) invalid();
  return result;
}

export { fixed };
