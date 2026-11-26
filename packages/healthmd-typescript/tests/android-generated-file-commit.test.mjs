import assert from 'node:assert/strict';
import test from 'node:test';
import { planAndroidGeneratedFileCommit as plan } from '../dist/operations/android-generated-file-commit.js';

const before = '1'.repeat(64);
const after = '2'.repeat(64);
const other = '3'.repeat(64);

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
