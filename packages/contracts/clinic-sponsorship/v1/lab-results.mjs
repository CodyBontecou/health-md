// Reference for lab results sent to a clinic (daily-connection.md, "Lab results").
//   node lab-results.mjs           writes lab-results-fixtures.json (fictional values only)
//   node lab-results.mjs --check   fails when the file is out of date
// The iPhone and Android apps implement `normalize` natively and must match the fixtures exactly.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MESSAGE_TYPE = 'clinic-lab-results.v1', WINDOW_DAYS = 90, MAX_RESULTS = 2000;
const SENT = new Set(['final', 'amended', 'corrected', 'preliminary']);
const FLAGS = new Set(['H', 'L', 'HH', 'LL', 'HU', 'LU', 'N', 'A', 'AA', 'POS', 'NEG', 'IND', 'DET', 'ND', 'R', 'NR', 'WR']);
// Free text can name people, so only a number or one of these words is ever sent from it.
const WORDS = new Set(['negative', 'positive', 'detected', 'not detected', 'reactive', 'non-reactive', 'nonreactive', 'non reactive',
  'normal', 'abnormal', 'trace', 'none', 'none seen', 'absent', 'present', 'indeterminate', 'equivocal', 'small', 'moderate', 'large']);
const NUMBER = /^(<=|>=|<|>)?\s*(-?\d{1,12}(?:\.\d{1,8})?)$/;
const DATE = /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d))?$/;
const list = value => Array.isArray(value) ? value : [];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const label = (value, max) => { const text = typeof value === 'string' ? value.trim() : ''; return text && text.length <= max && !/[\u0000-\u001f\u007f]/.test(text) ? text : null; };
const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const comparator = value => ['<', '<=', '>=', '>'].includes(value) ? value : null;

function test(code) {
  if (!isObject(code)) return null;
  const codings = list(code.coding).filter(isObject);
  const loinc = codings.find(x => x.system === 'http://loinc.org' && /^\d{1,7}-\d$/.test(x.code ?? ''));
  const name = label(loinc?.display, 200) ?? codings.map(x => label(x.display, 200)).find(Boolean) ?? label(code.text, 200);
  return name ? { name, ...(loinc && { loinc: loinc.code }) } : null;
}

function words(value) {
  const text = typeof value === 'string' ? value.trim() : '', match = NUMBER.exec(text);
  if (match) return { value: Number(match[2]), ...(match[1] && { comparator: match[1] }) };
  return WORDS.has(text.toLowerCase()) ? { text: text.toLowerCase() } : null;
}

/** The value fields, or `{ value_omitted: true }` when there is something the phone will not send. */
function value(item) {
  const quantity = item.valueQuantity;
  if (isObject(quantity) && number(quantity.value) !== null) {
    const unit = label(quantity.unit, 40) ?? label(quantity.code, 40), sign = comparator(quantity.comparator);
    return { value: quantity.value, ...(sign && { comparator: sign }), ...(unit && { unit }) };
  }
  if (isObject(item.valueCodeableConcept)) {
    const coded = list(item.valueCodeableConcept.coding).filter(x => isObject(x) && label(x.system, 500) && label(x.code, 100)).map(x => label(x.display, 100)).find(Boolean);
    return (coded ? { text: coded } : words(item.valueCodeableConcept.text)) ?? { value_omitted: true };
  }
  if (typeof item.valueString === 'string') return words(item.valueString) ?? { value_omitted: true };
  if (number(item.valueInteger) !== null) return { value: item.valueInteger };
  return Object.keys(item).some(key => /^value[A-Z]/.test(key)) ? { value_omitted: true } : null;
}

function range(item) {
  const first = list(item.referenceRange).find(isObject);
  const low = number(first?.low?.value), high = number(first?.high?.value);
  return low === null && high === null ? {} : { reference_range: { ...(low !== null && { low }), ...(high !== null && { high }) } };
}

/** R4 sends a list of concepts, DSTU2 a single one. */
function flag(item) {
  const concepts = Array.isArray(item.interpretation) ? item.interpretation : [item.interpretation];
  const code = concepts.filter(isObject).flatMap(x => list(x.coding)).filter(isObject).map(x => x.code).find(x => FLAGS.has(x));
  return code ? { flag: code } : {};
}

const day = (text, timeZone) => text.length === 10 ? text : new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(text));
const minusDays = (text, days) => new Date(Date.parse(`${text}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/**
 * `records`: `[{ source, resource }]`, one per lab record the phone read. `source` is the phone's own name for
 * where it came from (iPhone: the FHIR source URL, or ""; Android: the data source ID). It only feeds the hash.
 */
export function normalize(records, { today, timeZone }) {
  const start = minusDays(today, WINDOW_DAYS - 1), results = new Map();
  for (const { source, resource } of records) {
    if (!isObject(resource) || resource.resourceType !== 'Observation' || !label(resource.id, 200)) continue;
    const withdrawn = resource.status === 'entered-in-error';
    if (!withdrawn && !SENT.has(resource.status)) continue;
    const collected = [resource.effectiveDateTime, resource.effectivePeriod?.start, resource.issued].find(x => typeof x === 'string' && DATE.test(x));
    if (!collected || !Number.isFinite(Date.parse(collected))) continue;
    const date = day(collected, timeZone);
    if (date < start || date > today) continue;
    const id = suffix => createHash('sha256').update(`healthmd-lab-result-v1\n${source}\n${resource.id}${suffix}`).digest('base64url').slice(0, 22);
    const add = (item, suffix) => {
      const base = { id: id(suffix), status: resource.status, collected };
      if (withdrawn) return void results.set(base.id, base);
      const named = test(item.code), found = value(item);
      if (named && found) results.set(base.id, { ...base, ...named, ...found, ...range(item), ...flag(item) });
    };
    add(resource, '');
    list(resource.component).forEach((item, index) => { if (isObject(item)) add(item, `#${index}`); });
  }
  const sorted = [...results.values()].sort((a, b) => Date.parse(b.collected) - Date.parse(a.collected) || (a.id < b.id ? -1 : 1));
  return { window: { start, end: today }, results: sorted.slice(0, MAX_RESULTS), truncated: sorted.length > MAX_RESULTS };
}

export const message = (records, { today, timeZone, exportedAt, platform }) => ({
  type: 'healthmd.clinic_lab_results', version: 1, exported_at: exportedAt, source: platform, ...normalize(records, { today, timeZone }) });

const loinc = (code, display) => ({ coding: [{ system: 'http://loinc.org', code, display }] });
const base = { resourceType: 'Observation', status: 'final', effectiveDateTime: '2026-12-20T08:30:00-05:00' };
const from = resource => ({ source: 'https://fhir.example.test/r4', resource });
const CASES = [
  ['quantity with range and flag, no identity', [from({ ...base, id: 'a1', code: loinc('13457-7', 'LDL Cholesterol'),
    subject: { reference: 'Patient/123', display: 'Alex Example' }, performer: [{ display: 'Dr. Sam Sample' }],
    identifier: [{ system: 'urn:mrn', value: 'MRN-0001' }], note: [{ text: 'Discussed with Alex Example' }],
    valueQuantity: { value: 131, unit: 'mg/dL' }, referenceRange: [{ low: { value: 0 }, high: { value: 99 }, text: 'Per Dr. Sample' }],
    interpretation: [{ coding: [{ code: 'H' }], text: 'High, call Alex' }] })]],
  ['DSTU2 single interpretation and comparator', [from({ ...base, id: 'a2', code: loinc('30522-7', 'hs-CRP'),
    valueQuantity: { value: 0.3, comparator: '<', code: 'mg/L' }, interpretation: { coding: [{ code: 'N' }] } })]],
  ['free text is reduced to a number or a known word', [
    from({ ...base, id: 'b1', code: { text: 'Hepatitis C antibody' }, valueString: ' Non-Reactive ' }),
    from({ ...base, id: 'b2', code: { text: 'Ferritin' }, valueString: '>= 12.5' }),
    from({ ...base, id: 'b3', code: { text: 'Culture' }, valueString: 'Reported to Dr. Sample by phone' }),
    from({ ...base, id: 'b4', code: { text: 'Blood type' }, valueCodeableConcept: { coding: [{ system: 'http://snomed.info/sct', code: '278147001', display: 'O positive' }] } }),
    from({ ...base, id: 'b5', code: { text: 'Comment' }, valueCodeableConcept: { coding: [{ display: 'Ask Dr. Sample' }], text: 'Ask Dr. Sample' } })]],
  ['components become their own results', [from({ ...base, id: 'c1', code: { text: 'Panel' }, component: [
    { code: loinc('2951-2', 'Sodium'), valueQuantity: { value: 140, unit: 'mmol/L' } },
    { code: loinc('2823-3', 'Potassium'), valueQuantity: { value: 4.1, unit: 'mmol/L' } }] })]],
  ['withdrawn results carry no values; other statuses are skipped', [
    from({ ...base, id: 'd1', status: 'entered-in-error', code: { text: 'Glucose' }, valueQuantity: { value: 90, unit: 'mg/dL' } }),
    from({ ...base, id: 'd2', status: 'registered', code: { text: 'Glucose' }, valueQuantity: { value: 90, unit: 'mg/dL' } }),
    from({ ...base, id: 'd3', status: 'corrected', code: { text: 'Glucose' }, valueQuantity: { value: 91, unit: 'mg/dL' } })]],
  ['the window uses the patient’s day; date-only and period dates work', [
    from({ ...base, id: 'e1', effectiveDateTime: '2026-10-02', code: { text: 'Oldest day' }, valueInteger: 1 }),
    from({ ...base, id: 'e2', effectiveDateTime: '2026-10-01', code: { text: 'Too old' }, valueInteger: 1 }),
    from({ ...base, id: 'e3', effectiveDateTime: '2026-12-31T03:00:00Z', code: { text: 'Still today' }, valueInteger: 1 }),
    from({ ...base, id: 'e4', effectiveDateTime: '2026-12-31T06:00:00Z', code: { text: 'Tomorrow' }, valueInteger: 1 }),
    from({ ...base, id: 'e5', effectiveDateTime: undefined, effectivePeriod: { start: '2026-12-01T10:00:00Z' }, code: { text: 'Period' }, valueInteger: 1 }),
    from({ ...base, id: 'e6', effectiveDateTime: undefined, code: { text: 'No date' }, valueInteger: 1 })]],
  ['the same record twice is one result; another source is another', [
    from({ ...base, id: 'f1', code: { text: 'TSH' }, valueQuantity: { value: 2, unit: 'mIU/L' } }),
    from({ ...base, id: 'f1', code: { text: 'TSH' }, valueQuantity: { value: 2, unit: 'mIU/L' } }),
    { source: '', resource: { ...base, id: 'f1', code: { text: 'TSH' }, valueQuantity: { value: 2, unit: 'mIU/L' } } }]],
  ['other resources and unusable records are skipped', [
    from({ resourceType: 'DiagnosticReport', id: 'g1', status: 'final', effectiveDateTime: '2026-12-20' }),
    from({ ...base, id: 'g2', valueInteger: 1 }), from({ ...base, id: 'g3', code: { text: 'No value' } }), from(null)]],
];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const context = { today: '2026-12-30', timeZone: 'America/New_York' };
  const file = new URL('./lab-results-fixtures.json', import.meta.url);
  const text = JSON.stringify({ description: 'Lab records a phone reads and what it sends a clinic. Fictional values only. Written by lab-results.mjs.',
    message_type: MESSAGE_TYPE, window_days: WINDOW_DAYS, max_results: MAX_RESULTS, context,
    cases: CASES.map(([name, records]) => { const input = JSON.parse(JSON.stringify(records)); return { name, records: input, expected: normalize(input, context) }; }) }, null, 2) + '\n';
  if (process.argv.includes('--check')) { if (readFileSync(file, 'utf8') !== text) { console.error('lab-results-fixtures.json is out of date: run lab-results.mjs'); process.exit(1); } }
  else writeFileSync(file, text);
}
