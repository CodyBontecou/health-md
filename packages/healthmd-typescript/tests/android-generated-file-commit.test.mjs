import assert from 'node:assert/strict';
import test from 'node:test';
import { compareAndroidGeneratedFileCommit, matchesAndroidGeneratedFileCommits, planAndroidGeneratedFileCommit as plan } from '../dist/operations/android-generated-file-commit.js';

const before = '1'.repeat(64);
const after = '2'.repeat(64);
const other = '3'.repeat(64);

test('compares each admitted artifact before native publication', () => {
  const artifact = '00000000-0000-0000-0000-000000000001';
  const facts = { artifact, beforeSha256: before, afterSha256: after, currentSha256: before, action: 'install_stage' };
  const admitted = new Set([artifact]);
  const compared = new Set();
  for (const change of [{ artifact: 'other' }, { action: 'already_installed' }, { relativePath: '/synthetic' }]) {
    assert.throws(() => compareAndroidGeneratedFileCommit({ ...facts, ...change }, admitted, compared));
    assert.equal(compared.size, 0);
  }
  assert.deepEqual(compareAndroidGeneratedFileCommit(facts, admitted, compared), { artifact, action: 'install_stage' });
  assert.throws(() => compareAndroidGeneratedFileCommit(facts, admitted, compared));
});

test('replays an admitted commit without writing an already installed stage', () => {
  for (const [beforeSha256, currentSha256, action] of [
    [null, null, 'install_stage'],
    [before, before, 'install_stage'],
    [before, after, 'already_installed'],
    [after, after, 'already_installed'],
    [null, after, 'already_installed'],
    [before, null, 'destination_changed'],
    [before, other, 'destination_changed'],
    [null, other, 'destination_changed'],
  ]) {
    assert.equal(plan({ beforeSha256, afterSha256: after, currentSha256 }), action);
  }
});

test('rejects non-native digest observations and unknown inputs', () => {
  const input = { beforeSha256: before, afterSha256: after, currentSha256: null };
  for (const patch of [{ beforeSha256: undefined }, { afterSha256: null }, { currentSha256: 1 },
    { afterSha256: 'A'.repeat(64) }, { afterSha256: after + '\n' }, { committed: true }]) {
    assert.throws(() => plan({ ...input, ...patch }), /invalid_generated_file_commit/);
  }
});

test('matches the complete native set of live commit decisions and skipped notes', () => {
  const installed = { artifact: '00000000-0000-0000-0000-000000000001', beforeSha256: before,
    afterSha256: after, currentSha256: before, action: 'install_stage' };
  const replayed = { ...installed, artifact: '00000000-0000-0000-0000-000000000002',
    currentSha256: after, action: 'already_installed' };
  const skipped = '00000000-0000-0000-0000-000000000003';
  const foreign = '00000000-0000-0000-0000-000000000004';
  const admitted = new Set([installed.artifact, replayed.artifact, skipped]);
  const facts = { manifestCount: 3, skippedCount: 1, rows: [installed, replayed] };
  assert.equal(matchesAndroidGeneratedFileCommits(facts, true, admitted, [skipped]), true);
  assert.equal(matchesAndroidGeneratedFileCommits(facts, true, admitted), true);
  assert.equal(matchesAndroidGeneratedFileCommits(
    { manifestCount: 1, skippedCount: 1, rows: [] }, true, new Set([skipped]), [skipped],
  ), true);
  assert.equal(matchesAndroidGeneratedFileCommits(facts, false, admitted, [skipped]), false);
  for (const skipList of [[foreign], [replayed.artifact], [], [skipped, skipped], 'unexpected']) {
    assert.equal(matchesAndroidGeneratedFileCommits(facts, true, admitted, skipList), false);
  }
  for (const crossed of [
    { rows: [installed] }, { rows: [installed, installed] }, { manifestCount: 4097 },
    { rows: [installed, { ...replayed, artifact: foreign }] },
    { rows: [{ ...installed, action: 'already_installed' }, replayed] },
    { rows: [{ ...installed, currentSha256: other }, replayed] },
    { rows: [{ ...installed, relativePath: 'synthetic.md' }, replayed] },
  ]) assert.equal(matchesAndroidGeneratedFileCommits({ ...facts, ...crossed }, true, admitted, [skipped]), false);
});
