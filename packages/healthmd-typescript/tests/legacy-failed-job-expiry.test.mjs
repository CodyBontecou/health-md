import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_FAILED_RESUME_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const module = await import(pathToFileURL(resolve(dist, 'desktop/legacy-failed-job-resume.js')));
const fixture = await readFile(new URL('./fixtures/legacy-v1-expiry-rust-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'), '3e7a2dc2330aa1848c52284c314d0e973ce6c642cd59ebe3550ac5840a29b018');
const cases = JSON.parse(fixture).cases;
const jobId = '22222222-2222-4222-8222-222222222222';
const closed = error => error instanceof module.PrivateFailedV1JobResumeScope &&
  error.message === 'Private failed job resume unavailable.';

for (const [id, outcome, method, projection] of [
  ['expired-resume', 'job_expired', 'refuseExpiredV1JobResume', module.refuseExpiredV1JobResume],
  ['expired-status', 'job_not_found', 'loadMissingV1JobStatus', module.reportMissingV1JobAfterExpiry],
]) {
  const native = Object.freeze({ version: 1, outcome, jobId });
  test(id + ' renders the captured Rust stdout, stderr, and exit', async () => {
    const expected = cases.find(value => value.case_id === id);
    let calls = 0;
    const result = await projection({ async [method]() { calls++; return native; } });
    assert.equal(calls, 1);
    assert.deepEqual(result, { stdout: expected.stdout_utf8, stderr: expected.stderr_utf8, exitCode: expected.exit });
    assert.equal(Object.isFrozen(result), true);
  });
  test(id + ' rejects wrong authority, extra data, or native errors without exposing them', async () => {
    let reads = 0;
    const accessor = { ...native, get jobId() { reads++; return jobId; } };
    const variants = [
      null, { ...native, version: '1' }, { ...native, jobId: '33333333-3333-4333-8333-333333333333' },
      { ...native, outcome: outcome === 'job_expired' ? 'job_not_found' : 'job_expired' },
      { ...native, state: 'failed' }, { ...native, record: {} }, accessor,
    ];
    for (const view of variants) {
      await assert.rejects(projection({ async [method]() { return view; } }), closed);
    }
    await assert.rejects(projection({ async [method]() { throw Error('private native detail'); } }), closed);
    assert.equal(reads, 0);
  });
}
