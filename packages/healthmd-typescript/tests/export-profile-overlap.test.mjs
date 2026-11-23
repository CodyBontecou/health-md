import assert from 'node:assert/strict';
import test from 'node:test';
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
