// Builds data-types.json, the vocabulary of clinic data requests, from the shared metric registry.
//   node generate-data-types.mjs           writes the file
//   node generate-data-types.mjs --check   fails when the file is out of date
// Ids are the registry's semantic ids. A type is listed when at least one platform can export it.
import { readFileSync, writeFileSync } from 'node:fs';

const REGISTRY = new URL('../../../healthmd-core-rust/crates/healthmd-core/registry/metric-registry-v3.json', import.meta.url);
// The second copy ships in the licensing image: the clinic pages' picker and the service's own check.
const OUT = ['./data-types.json', '../../../../apps/licensing/clinic-web/data-types.json'].map(x => new URL(x, import.meta.url));
// Raw hospital records name the patient and their clinicians, so no clinic can ask for them.
const EXCLUDED = new Set(['Clinical Records', 'Clinical Documents']), EXCLUDED_IDS = new Set(['android.medical_resources']);
// Lab results are the exception: sent as their own message without identity (lab-results.mjs), never as raw records.
// The platform ids name where the phone reads them; on Android only the laboratory category is read.
const LABS = { id: 'clinical_lab_result_records', name: 'Lab results', group: 'labs', ios: 'clinical_lab_result_records', android: 'medical_resources' };
// One plain-language group list for both platforms. `private` groups are shown apart and never preselected.
const GROUPS = [
  ['sleep', 'Sleep', ['Sleep']], ['activity', 'Activity', ['Activity']], ['heart', 'Heart', ['Heart']],
  ['workouts', 'Workouts', ['Workouts']], ['vitals', 'Vitals', ['Vitals']], ['respiratory', 'Respiratory', ['Respiratory']],
  ['body', 'Body measurements', ['Body Measurements', 'Body']], ['mobility', 'Mobility', ['Mobility']],
  ['cycling', 'Cycling', ['Cycling']], ['nutrition', 'Nutrition', ['Nutrition']], ['vitamins', 'Vitamins', ['Vitamins']],
  ['minerals', 'Minerals', ['Minerals']], ['hearing', 'Hearing', ['Hearing']], ['vision', 'Vision', ['Vision']],
  ['mindfulness', 'Mindfulness and mood', ['Mindfulness'], true],
  ['reproductive', 'Reproductive health', ['Reproductive Health', 'Reproductive'], true], ['symptoms', 'Symptoms', ['Symptoms'], true],
  ['labs', 'Lab results', [], true], ['medications', 'Medications', ['Medications'], true], ['other', 'Other, like alcohol and insulin', ['Other'], true],
];
const groupOf = new Map(GROUPS.flatMap(([id, , categories]) => categories.map(c => [c, id])));
const registry = JSON.parse(readFileSync(REGISTRY, 'utf8'));
const usable = p => p && p.selection_id && p.status === 'backed' && p.picker_visibility !== 'hidden';
const types = [], unknown = new Set();
for (const m of registry.metrics) {
  const ios = usable(m.apple) ? m.apple : null, android = usable(m.android) ? m.android : null;
  if (!ios && !android) continue;
  const category = (ios ?? android).category_id;
  if (EXCLUDED.has(category) || EXCLUDED_IDS.has(m.semantic_id)) continue;
  const group = groupOf.get(category);
  if (!group) { unknown.add(category); continue; }
  types.push({ id: m.semantic_id, name: m.reference_name, group, ios: ios?.selection_id ?? null, android: android?.selection_id ?? null });
}
types.push(LABS);
if (unknown.size) throw new Error(`Metric categories without a group: ${[...unknown].join(', ')}`);
for (const t of types) if (!/^[a-z0-9_.]{1,64}$/.test(t.id)) throw new Error(`Bad id ${t.id}`);
if (new Set(types.map(t => t.id)).size !== types.length) throw new Error('Duplicate ids');
const order = new Map(GROUPS.map(([id], i) => [id, i]));
types.sort((a, b) => order.get(a.group) - order.get(b.group));   // stable: keeps registry order inside a group
const json = JSON.stringify({ schema: 'healthmd.clinic_data_types', version: 1, registry_version: registry.registry_version,
  groups: GROUPS.map(([id, name, , isPrivate]) => ({ id, name, private: !!isPrivate })), types }, null, 1) + '\n';
if (process.argv.includes('--check')) {
  if (OUT.some(f => readFileSync(f, 'utf8') !== json)) { console.error('data-types.json is out of date: run generate-data-types.mjs'); process.exit(1); }
} else for (const f of OUT) writeFileSync(f, json);
