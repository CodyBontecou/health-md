import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFile(path.join(ROOT, p), 'utf8');
const SLUG = 'export-apple-health-blood-glucose';
const idFor = (title) => `section-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`;

test('glucose guide CSV and JSON examples match the generated producer sample', async () => {
  const { content } = matter(await read(`content/blog/${SLUG}.md`));
  const csv = await read('../apple/docs/reference/generated/core/summary-day.csv');
  const json = JSON.parse(await read('../apple/docs/reference/generated/core/summary-day.json'));
  const rows = [...content.matchAll(/^\d{4}-\d\d-\d\d,Vitals,Blood Glucose .+$/gm)].map((m) => m[0]);
  assert.equal(rows.length, 4);
  for (const row of rows) assert.ok(csv.includes(row), `not in summary-day.csv: ${row}`);
  const sample = json.vitals.bloodGlucoseSamples[0];
  assert.equal(sample.metadata.meal, 'breakfast');
  assert.match(content, new RegExp(`"timestamp": "${sample.timestamp}"`));
  assert.match(content, new RegExp(`"value": ${sample.value}\\b`));
  assert.equal(json.vitals.bloodGlucose, json.vitals.bloodGlucoseAvg);
  assert.equal(json.units.blood_glucose_avg, 'mg/dL');
});

test('glucose guide answers early, avoids device sync claims and is linked inbound', async () => {
  const { data, content } = matter(await read(`content/blog/${SLUG}.md`));
  const first = content.trim().split('\n\n')[0];
  assert.match(first, /no button that exports blood glucose alone/);
  assert.match(first, /export\.zip/);
  assert.equal(data.platform, 'apple');
  assert.ok(data.related.length <= 3);
  assert.doesNotMatch(content, /libre/i);
  for (const p of ['export-dexcom-data', 'export-apple-health-blood-pressure', 'export-apple-health-data-pdf']) {
    assert.match(await read(`content/blog/${p}.md`), new RegExp(`/blog/${SLUG}/`), p);
  }
  const dexcom = (await read('content/blog/export-dexcom-data.md'));
  const ids = new Set([...matter(dexcom).content.matchAll(/^## (.+)$/gm)].map((m) => idFor(m[1])));
  for (const [, a] of content.matchAll(/\/blog\/export-dexcom-data\/#([\w-]+)/g)) assert.ok(ids.has(a), a);
});
