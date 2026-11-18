import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_FAILED_RESUME_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const module = await import(pathToFileURL(resolve(dist, 'desktop/legacy-failed-job-resume.js')));
const fixture = await readFile(new URL('./fixtures/legacy-v1-failed-resume-rust-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'), '9a23818c4aabf40d8bc73464b980ec33a13e20d29807b0743c1eb5e34562a723');
const expected = JSON.parse(fixture).case;
const native = () => Object.freeze({version:1,outcome:'job_not_resumable',
  jobId:'22222222-2222-4222-8222-222222222222',state:'failed'});
const scope = error => error instanceof module.PrivateFailedV1JobResumeScope && error.message === 'Private failed job resume unavailable.';
test('one native actual-outcome port produces exact originally captured CLI refusal', async () => {
  let calls=0;const value=native();
  const result=await module.refuseFailedV1JobResume({async refuseFailedV1JobResume(){calls++;return value;}});
  assert.equal(calls,1);assert.equal(result.stdout,expected.stdout_utf8);
  assert.equal(result.stderr,expected.stderr_utf8);assert.equal(result.exitCode,expected.exit);
  assert.equal(result.exitCode,1);assert.equal(value.state,'failed');
});
test('only source failed-refusal outcome is admitted, never raw message/record or other job states', async () => {
  const variants=[{...native(),outcome:'success'},{...native(),state:'paused'},{...native(),state:'cancelled'},
    {...native(),version:2},{...native(),jobId:'00000000-0000-0000-0000-000000000000'},
    {...native(),message:'private state'},{...native(),request:{}},{...native(),state:undefined}];
  for(const value of variants){let calls=0;
    await assert.rejects(module.refuseFailedV1JobResume({async refuseFailedV1JobResume(){calls++;return value;}}),scope);
    assert.equal(calls,1);
  }
});
test('accessors and native exceptions fail closed without private diagnostic text', async () => {
  let getters=0;const value={...native()};Object.defineProperty(value,'jobId',{get(){getters++;throw Error('private');}});
  await assert.rejects(module.refuseFailedV1JobResume({async refuseFailedV1JobResume(){return value;}}),scope);
  assert.equal(getters,0);
  await assert.rejects(module.refuseFailedV1JobResume({async refuseFailedV1JobResume(){throw Error('private path');}}),scope);
  const port={};Object.defineProperty(port,'refuseFailedV1JobResume',{get(){getters++;throw Error('private');}});
  await assert.rejects(module.refuseFailedV1JobResume(port),scope);assert.equal(getters,0);
});
