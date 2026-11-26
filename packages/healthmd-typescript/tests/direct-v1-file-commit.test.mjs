import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planDirectV1FileCommit } from '../dist/protocol/direct-v1-file-commit.js';
import { replayDirectV1FileCommit } from '../dist/desktop/internal/direct-v1-file-receipt-replay.mjs';
import { planAndroidGeneratedFileCommit } from '../dist/operations/android-generated-file-commit.js';

const digest = 'a'.repeat(64);
const base = {
  disposition: 'retained', beforeSha256: null, afterSha256: digest, currentSha256: null,
  committed: false, stage: { status: 'verified', byteCount: '0', sha256: digest },
};

test('keeps missing prior-file replay equivalent to the shared Android digest decision', () => {
  assert.equal(planDirectV1FileCommit(base), 'install_stage');
  assert.equal(planAndroidGeneratedFileCommit({
    beforeSha256: null, afterSha256: digest, currentSha256: null,
  }), 'install_stage');
  assert.equal(planDirectV1FileCommit({
    ...base, currentSha256: digest, beforeSha256: digest,
  }), 'record_installed');
});

test('rejects unbound frame fields and retains native stage-failure precedence', () => {
  const role = 'direct_v1_file_commit_compare';
  assert.throws(() => replayDirectV1FileCommit({
    version: 1, role, input: { disposition: 'frozen_skip', sourcePath: '/synthetic/poison' },
  }));
  assert.throws(() => replayDirectV1FileCommit({
    version: 1, role, input: { ...base, stage: { status: 'storage_error', sha256: digest } },
  }));
  assert.deepEqual(replayDirectV1FileCommit({
    version: 1, role, input: { ...base, currentSha256: digest, stage: { status: 'storage_error' } },
  }), { action: 'storage_error' });
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_FILE_COMMIT_ORACLE;
if (oracle) {
  for (const row of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 retained file commit / ${row.name}`, () => {
      assert.equal(planDirectV1FileCommit(row.input), row.expected.action);
      assert.deepEqual(replayDirectV1FileCommit({
        version: 1, role: 'direct_v1_file_commit_compare', input: row.input,
      }), row.expected);
    });
  }
}
