import { markdownLines, renderV7CustomMarkdown } from './android-v7-markdown-template.js';
import type { V7MarkdownTemplate, V7Section } from './android-v7-markdown-template.js';
import type { V7Frontmatter } from './android-v7-frontmatter.js';
import type { V7Units } from './android-v7-units.js';
import type { V7Clock } from './android-v7-preview-presentation.js';
import type { JsonValue } from '../../encoding/types.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import { double, fields, integer, invalid, localDateTime, parse, sample } from './android-v7-body-json-preview.js';
import type { Fields } from './android-v7-body-json-preview.js';
import { fixed, readFourFormatPreview, renderAndroidV7ExpansionCsvDocument } from './android-v7-expansion-csv-preview.js';
import { renderAndroidV7ExpansionJsonDocument } from './android-v7-expansion-json-preview.js';
import { compactFolderLimits } from './android-v7-folder-limits.js';
import { cyclingMetrics, mobilityFacts, mobilityText, sleepText } from './android-v7-sleep-mobility-preview.js';
import { mindfulnessText, reproductiveText } from './android-v7-reproductive-mindfulness-preview.js';
import type { FolderLimits } from './android-v7-folder-limits.js';
import { plannedMedicalText } from './android-v7-planned-medical-preview.js';
import { provenanceText } from './android-v7-provenance-preview.js';
import { completedWorkoutsText } from './android-v7-completed-workouts-preview.js';
import type { AndroidV7FolderFormat } from './android-v7-folder-format-selection.js';
import type { V7Detail } from './android-v7-detail-selection.js';
import { heartText, vitalsText } from './android-v7-heart-vitals-preview.js';

const activityPresentation = [
  ['steps', 'steps', 'integer', 'Steps', 'group', ''],
  ['activeCalories', 'active_calories', 'integer', 'Active Calories', 'group', ' kcal'],
  ['totalCalories', 'total_calories', 'integer', 'Total Calories', 'group', ' kcal'],
  ['basalEnergyBurned', 'basal_calories', 'integer', 'Basal Energy', 'group', ' kcal'],
  ['exerciseMinutes', 'exercise_minutes', 'integer', 'Exercise', 'integer', ' min'],
  ['flightsClimbed', 'flights_climbed', 'integer', 'Floors Climbed', 'integer', ''],
  ['walkingRunningDistance', 'walking_running_km', 'km', 'Walking/Running Distance', 'km', ' km'],
  ['cyclingDistance', 'cycling_km', 'km', 'Cycling Distance', 'km', ' km'],
  ['elevationGained', 'elevation_gained_m', 'fixed1', 'Elevation Gained', 'fixed1', ' m'],
  ['wheelchairPushes', 'wheelchair_pushes', 'integer', 'Wheelchair Pushes', 'integer', ''],
  ['swimmingDistance', 'swimming_m', 'fixed1', 'Swimming Distance', 'km', ' km'],
  ['swimmingStrokes', 'swimming_strokes', 'integer', 'Swimming Strokes', 'integer', ''],
  ['wheelchairDistance', 'wheelchair_km', 'km', 'Wheelchair Distance', 'km', ' km'],
  ['downhillSnowSportsDistance', 'downhill_snow_km', 'km', 'Downhill Snow Sports Distance', 'km', ' km'],
  ['activityIntensityMinutes', 'activity_intensity_minutes', 'integer', 'Activity Intensity', 'integer', ' min'],
  ['moderateActivityMinutes', 'moderate_activity_minutes', 'integer', 'Moderate Activity', 'integer', ' min'],
  ['vigorousActivityMinutes', 'vigorous_activity_minutes', 'integer', 'Vigorous Activity', 'integer', ' min'],
] as const;

const bodyPresentation = [
  ['weight', 'weight_kg', 'fixed1', 'Weight', 'fixed1', ' kg'],
  ['height', 'height_m', 'cm', 'Height', 'cm', ' cm'],
  ['bmi', 'bmi', 'fixed1', 'BMI', 'fixed1', ''],
  ['bodyFatPercentage', 'body_fat_percent', 'percent', 'Body Fat', 'percent', '%'],
  ['leanBodyMass', 'lean_body_mass_kg', 'fixed1', 'Lean Body Mass', 'fixed1', ' kg'],
  ['bodyWaterMass', 'body_water_mass_kg', 'fixed1', 'Body Water Mass', 'fixed1', ' kg'],
  ['boneMass', 'bone_mass_kg', 'fixed1', 'Bone Mass', 'fixed1', ' kg'],
] as const;

const nutritionPresentation = [
  ['dietaryEnergy', 'dietary_calories', 'integer', 'Calories', 'group', ' kcal'],
  ['protein', 'protein_g', 'fixed1', 'Protein', 'fixed1', ' g'],
  ['carbohydrates', 'carbohydrates_g', 'fixed1', 'Carbohydrates', 'fixed1', ' g'],
  ['fat', 'fat_g', 'fixed1', 'Fat', 'fixed1', ' g'],
  ['saturatedFat', 'saturated_fat_g', 'fixed1', 'Saturated Fat', 'fixed1', ' g'],
  ['monounsaturatedFat', 'monounsaturated_fat_g', 'fixed1', 'Monounsaturated Fat', 'fixed1', ' g'],
  ['polyunsaturatedFat', 'polyunsaturated_fat_g', 'fixed1', 'Polyunsaturated Fat', 'fixed1', ' g'],
  ['unsaturatedFat', 'unsaturated_fat_g', 'fixed1', 'Unsaturated Fat', 'fixed1', ' g'],
  ['transFat', 'trans_fat_g', 'fixed1', 'Trans Fat', 'fixed1', ' g'],
  ['fiber', 'fiber_g', 'fixed1', 'Fiber', 'fixed1', ' g'],
  ['sugar', 'sugar_g', 'fixed1', 'Sugar', 'fixed1', ' g'],
  ['sodium', 'sodium_mg', 'integer', 'Sodium', 'group', ' mg'],
  ['potassium', 'potassium_mg', 'integer', 'Potassium', 'group', ' mg'],
  ['calcium', 'calcium_mg', 'integer', 'Calcium', 'group', ' mg'],
  ['iron', 'iron_mg', 'fixed1', 'Iron', 'fixed1', ' mg'],
  ['magnesium', 'magnesium_mg', 'integer', 'Magnesium', 'group', ' mg'],
  ['zinc', 'zinc_mg', 'fixed1', 'Zinc', 'fixed1', ' mg'],
  ['phosphorus', 'phosphorus_mg', 'fixed1', 'Phosphorus', 'group', ' mg'],
  ['iodine', 'iodine_ug', 'fixed1', 'Iodine', 'fixed1', ' mcg'],
  ['selenium', 'selenium_ug', 'fixed1', 'Selenium', 'fixed1', ' mcg'],
  ['copper', 'copper_mg', 'fixed3', 'Copper', 'fixed1', ' mg'],
  ['manganese', 'manganese_mg', 'fixed2', 'Manganese', 'fixed1', ' mg'],
  ['chromium', 'chromium_ug', 'fixed1', 'Chromium', 'fixed1', ' mcg'],
  ['molybdenum', 'molybdenum_ug', 'fixed1', 'Molybdenum', 'fixed1', ' mcg'],
  ['chloride', 'chloride_mg', 'fixed1', 'Chloride', 'group', ' mg'],
  ['vitaminA', 'vitamin_a_ug', 'fixed1', 'Vitamin A', 'fixed1', ' mcg'],
  ['vitaminB6', 'vitamin_b6_mg', 'fixed2', 'Vitamin B6', 'fixed1', ' mg'],
  ['vitaminB12', 'vitamin_b12_ug', 'fixed2', 'Vitamin B12', 'fixed1', ' mcg'],
  ['vitaminC', 'vitamin_c_mg', 'fixed1', 'Vitamin C', 'fixed1', ' mg'],
  ['vitaminD', 'vitamin_d_ug', 'fixed1', 'Vitamin D', 'fixed1', ' mcg'],
  ['vitaminE', 'vitamin_e_mg', 'fixed2', 'Vitamin E', 'fixed1', ' mg'],
  ['vitaminK', 'vitamin_k_ug', 'fixed1', 'Vitamin K', 'fixed1', ' mcg'],
  ['thiamin', 'thiamin_mg', 'fixed2', 'Thiamin', 'fixed1', ' mg'],
  ['riboflavin', 'riboflavin_mg', 'fixed2', 'Riboflavin', 'fixed1', ' mg'],
  ['niacin', 'niacin_mg', 'fixed1', 'Niacin', 'fixed1', ' mg'],
  ['folate', 'folate_ug', 'fixed1', 'Folate', 'fixed1', ' mcg'],
  ['folicAcid', 'folic_acid_mcg', 'fixed1', 'Folic Acid', 'fixed1', ' mcg'],
  ['pantothenicAcid', 'pantothenic_acid_mg', 'fixed2', 'Pantothenic Acid', 'fixed1', ' mg'],
  ['biotin', 'biotin_ug', 'fixed1', 'Biotin', 'fixed1', ' mcg'],
  ['cholesterol', 'cholesterol_mg', 'fixed1', 'Cholesterol', 'fixed1', ' mg'],
  ['water', 'water_l', 'fixed2', 'Water', 'fixed2', ' L'],
  ['caffeine', 'caffeine_mg', 'fixed1', 'Caffeine', 'fixed1', ' mg'],
  ['energyFromFat', 'energy_from_fat_kcal', 'integer', 'Energy From Fat', 'integer', ' kcal'],
] as const;

const activityDetails = [
  ['stepSamples', 'Steps', 1, true],
  ['activeCaloriesSamples', 'Active Calories (kcal)', 1],
  ['totalCaloriesSamples', 'Total Calories (kcal)', 1],
  ['distanceSamples', 'Distance (m)', 1],
  ['floorsSamples', 'Flights Climbed', 1],
  ['elevationSamples', 'Elevation Gained (m)', 1],
] as const;
const bodyDetails = [
  ['weightSamples', 'Weight (kg)', 1],
  ['heightSamples', 'Height (m)', 1],
  ['bodyFatSamples', 'Body Fat (%)', 100],
  ['leanBodyMassSamples', 'Lean Body Mass (kg)', 1],
  ['boneMassSamples', 'Bone Mass (kg)', 1],
  ['bodyWaterMassSamples', 'Body Water Mass (kg)', 1],
] as const;
const nutritionDetails = [['hydrationSamples', 'Water (L)', 1]] as const;
const integralActivity = new Set(['steps', 'flightsClimbed', 'wheelchairPushes', 'swimmingStrokes', 'activityIntensityMinutes']);

type Format = 'integer' | 'group' | 'fixed1' | 'fixed2' | 'fixed3' | 'cm' | 'km' | 'percent';
type Metric = readonly [key: string, yamlKey: string, yamlFormat: Format, label: string, markdownFormat: Format, unit: string];
type Detail = readonly [key: string, header: string, scale: number, whole?: boolean];

function display(value: number, format: Format): string {
  switch (format) {
    case 'integer': return String(Math.trunc(value));
    case 'group': return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
    case 'fixed1': return fixed(value, 1);
    case 'fixed2': return fixed(value, 2);
    case 'fixed3': return fixed(value, 3);
    case 'cm': return fixed(value * 100, 1);
    case 'km': return fixed(value / 1000, 2);
    case 'percent': return fixed(value * 100, 1);
  }
}

function metricLines(data: Fields, rules: readonly Metric[], cycling: readonly string[], units: V7Units) {
  const markdown: string[] = [];
  const yaml: string[] = [];
  for (const [key, yamlKey, yamlFormat, label, markdownFormat, unit] of rules) {
    const fact = data.get(key);
    if (fact === undefined) {
      if (key === 'cyclingDistance') yaml.push(...cycling);
      continue;
    }
    const value = integralActivity.has(key)
      ? integer(fact, -2147483648, 2147483647)
      : Number(double(fact).lexeme);
    const weight = unit === ' kg';
    const height = key === 'height';
    const water = key === 'water';
    const presentation = markdownFormat === 'km' ? units.distanceText(value) :
      weight ? units.weightText(value) : height ? units.heightText(value) :
      water ? units.volumeText(value) : display(value, markdownFormat) + unit;
    const yamlValue = weight ? fixed(units.weight(value), 1) : height ? fixed(units.height(value), 1) :
      water ? fixed(units.volume(value), 2) : display(value, yamlFormat);
    markdown.push(`- **${label}:** ${presentation}`);
    yaml.push(`${yamlKey}: ${yamlValue}`);
    if (key === 'cyclingDistance') yaml.push(...cycling);
  }
  return { markdown, yaml };
}

function tableRows(value: JsonValue | undefined, header: string, scale: number, allowEnd: boolean, whole: boolean, clock: V7Clock): string[] {
  if (value === undefined) return [];
  if (value.kind !== 'array' || value.items.length > 32) invalid();
  if (!value.items.length) return [];

  return ['', `| Time | ${header} |`, `|------|${'-'.repeat(header.length + 2)}|`, ...value.items.map(raw => {
    sample(raw, allowEnd, whole);
    const record = fields(raw);
    const time = clock(localDateTime(record.get('time')));
    const measured = Number(double(record.get('value')).lexeme) * scale;
    const rounded = whole ? String(Math.trunc(measured)) : fixed(measured, 3);
    const presentation = Number(rounded) === 0 ? '0' : whole ? rounded : rounded.replace(/\.?0+$/u, '');
    return `| ${time} | ${presentation} |`;
  })];
}

function sections(day: string, source: Fields, includeMetadata: boolean, detail: V7Detail, formatDate: (day: string) => string, clock: V7Clock, units: V7Units, frontmatterLines: V7Frontmatter, template: V7MarkdownTemplate, markdownByteLimit: number | undefined) {
  const rawProvenance = source.get('compatibilityProvenance');
  const provenance = rawProvenance === undefined ? undefined : provenanceText(rawProvenance);
  const markdown: string[] = [];
  const summaries = new Map<V7Section, string>();
  const section = (key: V7Section, title: string, body: readonly string[], summary = body) => {
    if (markdownByteLimit === undefined) return;
    markdown.push('', template.heading(key, title), '', ...body.map(template.bullet));
    if (template.style === 'CUSTOM') summaries.set(key, markdownLines(summary.map(template.bullet)));
  };
  const yaml: string[] = [];
  const sleep = source.get('sleep');
  if (sleep !== undefined) {
    const sleepSection = sleepText(sleep, detail.sleep, formatDate, clock);
    if (sleepSection.hasData) section('sleep', 'Sleep', sleepSection.markdown, sleepSection.summary);
    yaml.push(...sleepSection.yaml);
  }
  const mobility = mobilityFacts(source.get('mobility'));
  const cycling = cyclingMetrics.flatMap(([key, label]) => {
    const value = mobility.get(key);
    return value === undefined ? [] : [label + ': ' + fixed(Number(double(value).lexeme), 0)];
  });
  const categories = [
    ['activity', 'Activity', activityPresentation, activityDetails, ['activityIntensityEntries']],
    ['body', 'Body', bodyPresentation, bodyDetails, []],
    ['nutrition', 'Nutrition', nutritionPresentation, nutritionDetails, ['meals']],
  ] as const;
  for (const [key, heading, rules, details, extras] of categories) {
    if (key === 'body') {
      for (const [group, label, project] of [['heart', 'Heart', heartText], ['vitals', 'Vitals', vitalsText]] as const) {
        const raw = source.get(group);
        if (raw === undefined) continue;
        const result = project(raw, detail.detailed(group), clock, units);
        if (result.hasData) section(group, label, result.markdown, result.summary);
        yaml.push(...result.yaml);
      }
    }
    const facts = source.get(key);
    if (facts === undefined) {
      if (key === 'activity') yaml.push(...cycling);
      continue;
    }
    const data = fields(facts, [...rules.map(([key]) => key), ...details.map(([key]) => key), ...extras]);
    const metrics = metricLines(data, rules, key === 'activity' ? cycling : [], units);
    const meals = data.get('meals');
    if (meals?.kind === 'array' && meals.items.length > 0) {
      metrics.markdown.push(`- **Meals:** ${meals.items.length}`);
      metrics.yaml.push(`nutrition_meal_count: ${meals.items.length}`);
    }
    const tables = detail.detailed(key) ? (details as readonly Detail[]).flatMap(([name, header, scale, whole = false]) =>
      tableRows(data.get(name), header, scale, key !== 'body', whole, clock)) : [];
    const intensity = data.get('activityIntensityEntries');
    if (metrics.markdown.length || tables.length || details.some(([name]) => {
      const records = data.get(name);
      return records?.kind === 'array' && records.items.length > 0;
    }) || (intensity?.kind === 'array' && intensity.items.length)) {
      section(key, heading, [...metrics.markdown, ...tables], metrics.markdown);
    }
    yaml.push(...metrics.yaml);
  }
  const mobilitySection = mobilityText(mobility, units);
  if (mobility.size) section('mobility', 'Mobility', mobilitySection.markdown);
  yaml.push(...mobilitySection.yaml);
  for (const [group, label, project] of [
    ['reproductiveHealth', 'Reproductive Health', reproductiveText], ['mindfulness', 'Mindfulness', mindfulnessText],
  ] as const) {
    const raw = source.get(group);
    if (raw === undefined) continue;
    const result = project(raw);
    if (result.hasData) section(group === 'reproductiveHealth' ? 'reproductive_health' : group, label, result.markdown);
    yaml.push(...result.yaml);
  }
  const archive = plannedMedicalText(source, clock);
  if (archive.plansMarkdown.length) section('planned_workouts', 'Planned Workouts', archive.plansMarkdown);
  if (archive.medicalMarkdown.length) section('medical_resources', 'Medical Resources', archive.medicalMarkdown);
  yaml.push(...archive.yaml);
  const workouts = completedWorkoutsText(source.get('workouts'), clock, units);
  if (workouts.markdown.length) section('workouts', 'Workouts', workouts.markdown);
  yaml.push(...workouts.yaml);
  const frontmatter = (version: 5 | 7) => {
    const fields = frontmatterLines(day, yaml, version === 5 ? provenance?.yaml ?? [] : []);
    return ['---', `healthmd_schema_profile: android-analytical-v${version}`, ...fields, '---', ''].join('\n');
  };
  const metrics = markdownLines(markdown);
  const body = template.style === 'CUSTOM' && markdownByteLimit !== undefined
    ? renderV7CustomMarkdown(template.custom, day, summaries, metrics, markdownByteLimit)
    : `# Health Data — ${day}\n` + metrics;
  return {
    markdown: (includeMetadata ? frontmatter(7) + '\n' : '') + markdownLines(provenance?.markdown ?? []) + body,
    bases: frontmatter(5),
  };
}

function bytes(content: string, maximumBytes: number): Uint8Array {
  const raw = encodeUtf8(content);
  if (!raw || raw.length > maximumBytes) invalid();
  return raw;
}

export type AndroidV7FolderFiles = Partial<Record<AndroidV7FolderFormat, Uint8Array>>;

/** Private ordered projection of Kotlin's selected local preview files. */
export async function renderAndroidV7FourFormatPreview(settings: Uint8Array, capture: Uint8Array, limits: FolderLimits = compactFolderLimits) {
  return renderAndroidV7FourFormatFromConfiguration(await parse(settings), capture, limits);
}

export async function renderAndroidV7FourFormatFromConfiguration(configuration: JsonValue, capture: Uint8Array, limits: FolderLimits) {
  const { displayDate, formatDate, clock, units, frontmatter, template, source, includeMetadata, detail, formats } =
    await readFourFormatPreview(configuration, capture);
  const text = formats.includes('markdown') || formats.includes('bases')
    ? sections(displayDate, source, includeMetadata, detail, formatDate, clock, units, frontmatter, template, formats.includes('markdown') ? limits.file : undefined) : undefined;
  const files: AndroidV7FolderFiles = {};
  let total = 0;
  for (const format of formats) {
    const file = format === 'json' ? renderAndroidV7ExpansionJsonDocument(source, limits.file, detail, displayDate, clock, units)
      : format === 'csv' ? renderAndroidV7ExpansionCsvDocument(displayDate, source, detail, limits.file, clock, units)
      : bytes(text![format], limits.file);
    total += file.length;
    if (total > limits.total) invalid();
    files[format] = file;
  }
  return files;
}
