// Registry ownership stays in Rust during coexistence. Never regenerate oracle expectations.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadDataCatalogInput } from './data-catalog-input.mjs';
import { loadUnicodeRenderPolicy } from './unicode-render-input.mjs';
const root = new URL('../../../', import.meta.url);
const inventories = [
  ['metric-registry-pre-v8-c77024b.json', 'b988fa9a0fea4cf3a0768ee6ad89251a15386c87eb929ce1e46b136fd33b1f4b'],
  ['metric-registry-v1.json', '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99'],
  ['metric-registry-v2.json', '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78'],
  ['metric-registry-v3.json', '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337'],
];
function emit(path, content) {
  const dest = new URL('../src/generated/' + path, import.meta.url);
  if (process.argv.includes('--check')) {
    if (readFileSync(dest, 'utf8') !== content) throw Error('generated asset drift: ' + path);
  } else { mkdirSync(new URL('.', dest), { recursive: true }); writeFileSync(dest, content); }
}
const documents = inventories.map(([name, sha256]) => {
  const bytes = readFileSync(new URL('packages/healthmd-core-rust/crates/healthmd-core/registry/' + name, root));
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw Error('registry authority drift');
  return { sha256, document: JSON.parse(bytes) };
});
emit('registry.ts', '// Generated from retained immutable Rust inventories; scripts/generate.mjs.\nexport const inventories = ' + JSON.stringify(documents) + ';\n');
const catalog = readFileSync(new URL('apps/cli/crates/healthmd-mcp/assets/mcp-tools-v1.json', root));
if (createHash('sha256').update(catalog).digest('hex') !== '31377cf8ac0494d8410a2bd9cf69be0c65d1f0394517730e960f0f9a9016f52d') throw Error('catalog authority drift');
emit('direct-catalog.ts', '// Generated from the incumbent packaged MCP catalog.\nexport const directCatalog = ' + JSON.stringify(JSON.parse(catalog)) + ';\n');

const localDirectAppAssets = [
  ['query-visualization', 'localDirectQueryVisualizationHtml', 'query visualization', 'ef9549f9df2dd39b138b36e7f950bb6802c1c256e52747f0e8963a345ed512cd'],
  ['pairing-qr', 'localDirectPairingQrHtml', 'pairing QR', 'be88ccb345466968749d461530b8d854f33dd05fe634fc6192f7ab090cf8daaa'],
];
for (const [name, exportName, description, sha256] of localDirectAppAssets) {
  const bytes = readFileSync(new URL(`apps/cli/crates/healthmd-mcp/assets/${name}-v1.html`, root));
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw Error(`${description} asset drift`);
  const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  emit(`localdirect-${name}.ts`, `// Generated from the incumbent packaged LocalDirect ${description}.\n` +
    `export const ${exportName}: string = ${JSON.stringify(html)};\n`);
}

// Separate reviewed build input; immutable subprocess transcripts are tests only.
const { input: dataInput } = loadDataCatalogInput(root);
emit('data-catalog.ts', '// Generated from the separately reviewed incumbent Agent Data catalog input.\nexport const dataCatalog = ' + JSON.stringify(dataInput.tools) + ';\n');

const unicodeRenderPolicy = loadUnicodeRenderPolicy(root);
emit('unicode-render-policy.ts', '// Generated from locked incumbent Unicode and domain policy APIs; never use ambient ICU.\nimport type { UnicodeRenderPolicy } from \"../render/unicode.types.js\";\nexport const unicodeRenderPolicy: UnicodeRenderPolicy = ' + JSON.stringify(unicodeRenderPolicy) + ';\n');

const shadowDomainPolicy = { semantic_result_core_api_version: unicodeRenderPolicy.semantic_result_core_api_version, accepted_time_zone_labels: unicodeRenderPolicy.accepted_time_zone_labels, limits: Object.fromEntries(Object.entries(unicodeRenderPolicy.limits).filter(([key]) => key.startsWith('semantic_'))) };
emit('shadow-domain-policy.ts', '// Generated from the incumbent domain policy APIs.\nimport type { ShadowDomainPolicy } from \"../domain/android-frozen-sdk.types.js\";\nexport const shadowDomainPolicy: ShadowDomainPolicy = ' + JSON.stringify(shadowDomainPolicy) + ';\n');

// Select the flat, qualified summary categories from the pinned Apple v11 registry. Unit and
// number representation follow HealthMdSemanticInputAdapter.wakeDateValue.
const v11 = documents.find(({ document }) => document.registry_version === 3).document;
const appleV11 = v11.profiles.find(profile => profile.id === 'apple_health_data_v11');
const presentations = new Map(JSON.parse(readFileSync(new URL(
  'apps/apple/docs/reference/generated/core/data-dictionary.json', root))).map(entry => [entry.key, entry]));
const rangeUnits = new Map([
  ['steps', 'count'], ['floors', 'count'], ['strokes', 'count'], ['pushes', 'count'],
  ['km', 'kilometer'], ['mi', 'mile'], ['m', 'meter'], ['kcal', 'kilocalorie'],
  ['min', 'minute'], ['hours', 'hour'], ['seconds', 'second'],
  ['uses', 'count'], ['bpm', 'beat_per_minute'], ['ms', 'millisecond'], ['percent', 'percent_0_100'],
  ['breaths/min', 'breath_per_minute'], ['l', 'liter'], ['l/min', 'liter_per_minute'], ['°c', 'degree_celsius'],
  ['mmhg', 'millimeter_hg'], ['mg/dl', 'milligram_per_deciliter'], ['µs', 'microsiemens'],
  ['ml/kg/min', 'milliliter_per_kilogram_minute'], ['kcal/hr/kg', 'kilocalorie_per_hour_kilogram'],
  ['kg', 'kilogram'], ['kg/m²', 'kilogram_per_square_meter'], ['cm', 'centimeter'],
  ['m/s', 'meter_per_second'], ['w', 'watt'], ['rpm', 'revolution_per_minute'], ['db', 'decibel'],
  ['g', 'gram'], ['mg', 'milligram'], ['µg', 'microgram'],
  ['unitless', 'unitless'], ['falls', 'count'], ['drinks', 'count'], ['events', 'count'],
  ['count', 'count'], ['entries', 'count'], ['sessions', 'count'],
  ['iu', 'international_unit'],
]);
const rangeIntegers = new Set(['steps', 'flights_climbed', 'swimming_strokes', 'wheelchair_pushes',
  'stand_hours', 'toothbrushing', 'handwashing', 'mindful_sessions', 'mood_entries', 'daily_mood_count',
  'momentary_emotion_count', 'daily_mood_percent', 'average_mood_percent', 'sexual_activity', 'intermenstrual_bleeding',
  'medication_count', 'active_medication_count', 'archived_medication_count', 'medication_dose_count',
  'medication_taken_count', 'medication_skipped_count']);
const rangeText = new Set(['vo2_max_source_uuid', 'vo2_max_source_start', 'vo2_max_source_end',
  'menstrual_flow', 'ovulation_test', 'cervical_mucus', 'medication_details', 'medication_dose_events']);
const rangeLists = new Set(['mood_labels', 'mood_associations', 'medications']);
const rangeCategories = new Set(['Activity', 'Heart', 'Respiratory', 'Vitals', 'Body Measurements',
  'Mobility', 'Cycling', 'Nutrition', 'Vitamins', 'Minerals', 'Hearing', 'Symptoms', 'Other',
  'Mindfulness', 'Reproductive Health', 'Medications']);
const rangeOutputs = appleV11.outputs.flatMap(output => {
  const entry = presentations.get(output.key);
  if (!entry || !rangeCategories.has(entry.category)) return [];
  const metric = v11.metrics.find(metric => metric.apple.selection_id === output.selection_id);
  const kind = rangeIntegers.has(output.key) || entry.category === 'Symptoms' ? 'signed_integer' : rangeText.has(output.key) ? 'text'
    : rangeLists.has(output.key) ? 'text_list' : output.key === 'vo2_max_carried_forward' ? 'boolean' : 'binary64';
  const unit = ['text', 'text_list', 'boolean'].includes(kind) ? '' : rangeUnits.get(output.unit.toLowerCase());
  if (output.surface !== 'flat' || !metric || metric.semantic_id !== output.selection_id || unit === undefined ||
      !['sum', 'latest', 'average', 'minimum', 'maximum', 'union', 'histogram'].includes(output.rollup) ||
      output.rollup !== entry.rollup.primary) {
    throw Error('Apple v11 summary range contract drift: ' + output.key);
  }
  return [{
    key: output.key, selection: output.selection_id, rule: output.rollup, kind, unit,
    category: entry.category, label: entry.displayName, publicUnit: entry.unit, notes: entry.rollup.notes, statistics: entry.rollup.statistics,
  }];
});
const rangeSelections = new Set(rangeOutputs.map(output => output.selection));
if (appleV11.outputs.some(output => rangeSelections.has(output.selection_id) &&
      !rangeOutputs.some(({key}) => key === output.key))) throw Error('Incomplete Apple v11 summary selection');

const synopsis = '// Generated from the pinned Apple v11 registry and data dictionary by scripts/generate.mjs.\n';
emit('apple-v11-standard-range.ts', synopsis + 'export const appleV11StandardOutputs = [\n' +
  rangeOutputs.map(output => '  ' + JSON.stringify(output) + ',\n').join('') + '] as const;\n');
const existingRangeKeys = appleV11.outputs.filter(output => output.selection_id === 'workouts'
  || ['sleep_total', 'sleep_bedtime', 'sleep_wake', 'sleep_deep', 'sleep_rem', 'sleep_core', 'sleep_awake', 'sleep_in_bed']
    .includes(output.selection_id));
const rangeKeys = appleV11.outputs.filter(output => existingRangeKeys.includes(output) ||
  rangeSelections.has(output.selection_id)).map(output => output.key);
if (rangeKeys.length !== appleV11.outputs.length) throw Error('Incomplete Apple v11 range output catalog');
emit('apple-v11-range-order.ts', synopsis + 'export const appleV11RangeOrder: readonly string[] = ' +
  JSON.stringify(rangeKeys) + ';\n');
const swiftString = value => JSON.stringify(value);
const swift = synopsis + `#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE || (os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW))
nonisolated enum AppleV11StandardRangePresentation {
    struct Output {
        let selection: String
        let rule: String
        let category: String
        let label: String
        let unit: String
        let notes: String?
        let statistics: [String]
    }

    static let outputs: [String: Output] = [
` + rangeOutputs.map(entry => `        ${swiftString(entry.key)}: .init(selection: ${swiftString(entry.selection)}, rule: ${swiftString(entry.rule)},
            category: ${swiftString(entry.category)}, label: ${swiftString(entry.label)}, unit: ${swiftString(entry.publicUnit)}, notes: ${entry.notes === null ? 'nil' : swiftString(entry.notes)},
            statistics: [${entry.statistics.map(swiftString).join(', ')}]),
`).join('') + '    ]\n}\n#endif\n';
const swiftPath = new URL('apps/apple/HealthMd/Shared/ExportEngine/AppleV11StandardRangePresentation.swift', root);
if (process.argv.includes('--check')) {
  if (readFileSync(swiftPath, 'utf8') !== swift) throw Error('generated Apple v11 summary presentation drift');
} else { writeFileSync(swiftPath, swift); }
