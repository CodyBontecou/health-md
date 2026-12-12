import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const post = await readFile(new URL('../content/blog/export-apple-health-data-to-json.md', import.meta.url), 'utf8');
const fences = [...post.matchAll(/```python\n([\s\S]*?)\n```/g)];
assert.equal(fences.length, 1, 'execute the exact published sketch');

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout)*)>
<!ATTLIST HealthData locale CDATA #REQUIRED>
]>
<HealthData locale="en_US">
 <ExportDate value="2026-03-16 08:00:00 -0700"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Fictional Phone" unit="count" startDate="2026-03-15 08:00:00 -0700" endDate="2026-03-15 08:30:00 -0700" value="1200">
  <MetadataEntry key="HKMetadataKeySyncVersion" value="1"/>
 </Record>
 <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Fictional Watch" startDate="2026-03-14 23:00:00 -0700" endDate="2026-03-15 06:30:00 -0700" value="HKCategoryValueSleepAnalysisAsleepCore"/>
 <Workout workoutActivityType="HKWorkoutActivityTypeWalking" duration="30" startDate="2026-03-15 08:00:00 -0700" endDate="2026-03-15 08:30:00 -0700"/>
</HealthData>
`;

test('published export.xml sketch writes one JSON line per Record', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'healthmd-xml-json-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'xml_to_ndjson.py');
  const xml = path.join(dir, 'export.xml');
  await writeFile(script, fences[0][1]);
  await writeFile(xml, XML);
  const r = spawnSync('python3', ['-I', script, xml], { encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 0, r.stderr);
  const rows = r.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].value, '1200');
  assert.deepEqual(rows[0].metadata, { HKMetadataKeySyncVersion: '1' });
  assert.equal(rows[1].type, 'HKCategoryTypeIdentifierSleepAnalysis');
});
