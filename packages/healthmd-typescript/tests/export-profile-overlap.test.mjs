import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { overlappingExportProfileRows } from '../dist/operations/internal/export-profile-overlap.js';

const markdown = 1;
const json = 2;
const csv = 3;
const folder = 10;
const otherFolder = 11;
const connectedMac = 12;
const profile = (profileKey, destinationKey, entries) => ({
  profileKey,
  destinationKey,
  formats: entries.map(([formatKey, ...pathKeys]) => ({ formatKey, pathKeys })),
});

test('profile overlap compares sampled file keys for shared formats in the same native destination', () => {
  const snapshot = [
    profile(1, folder, [[markdown, 100, 200], [json, 101, 201]]),
    profile(2, folder, [[markdown, 100, 300]]),
    profile(3, otherFolder, [[markdown, 100, 200]]),
    profile(4, connectedMac, [[markdown, 100, 200]]),
    profile(5, null, [[markdown, 100, 200]]),
    profile(6, folder, [[markdown, 300, 400], [csv, 101, 201]]),
    profile(7, folder, [[json, 300, 201]]),
    profile(8, folder, [[markdown, 201, 400]]),
    profile(1, folder, [[markdown, 100, 200]]),
    profile(9, folder, []),
  ];
  assert.deepEqual(overlappingExportProfileRows(1, snapshot), [1, 6, 7]);
  assert.deepEqual(overlappingExportProfileRows(3, snapshot), []);
  assert.deepEqual(overlappingExportProfileRows(5, snapshot), []);
  assert.deepEqual(overlappingExportProfileRows(9, snapshot), []);
  assert.deepEqual(overlappingExportProfileRows(99, snapshot), []);
});

test('closed profile overlap host accepts only bounded numeric projections', () => {
  const source = readFileSync(new URL('../build/profile-overlap-host-conformance/profile-overlap-host.js', import.meta.url), 'utf8');
  const sandbox = {};
  runInNewContext(source, sandbox);
  const host = sandbox.HealthMdExportProfileOverlapHost;
  assert.deepEqual(Object.keys(host), ['execute']);
  const subject = profile(0, 0, [[markdown, 100, 200]]);
  const unrelated = profile(1, null, []);
  const match = profile(2, 0, [[markdown, 100, 300]]);
  assert.equal(host.execute(JSON.stringify([subject, unrelated, match])), '[2]');
  assert.equal(host.execute('[]'), '[]');

  for (const invalid of [
    null, 'not json', '{}', ' '.repeat(64 * 1024 + 1),
    JSON.stringify([{ ...subject, name: 'synthetic name' }]),
    JSON.stringify([profile(0, 0, [[markdown, 'synthetic path']])]),
    JSON.stringify([profile(0, 0, [[markdown, -1]])]),
    JSON.stringify([profile(0, 0, [[markdown, Number.MAX_SAFE_INTEGER + 1]])]),
    JSON.stringify([profile(0, 'synthetic root', [[markdown, 100]])]),
    JSON.stringify([profile(0, null, [[markdown, 100]])]),
  ]) {
    assert.throws(() => host.execute(invalid), /profile_overlap_request_rejected/);
  }
});
