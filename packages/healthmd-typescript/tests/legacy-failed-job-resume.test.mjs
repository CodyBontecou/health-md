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

const routerHosts = await Promise.all([
  import(pathToFileURL(resolve(dist, 'desktop/host.js'))).then(entry => entry.runDesktopCli),
  import(pathToFileURL(resolve(dist, 'desktop/closed-host.js'))).then(entry => entry.runClosedDesktopCli),
]);
const role = 'private_failed_v1_job_resume';
const denied = 'healthmd: private failed job resume unavailable\n';
const jobId = expected.argv[2];

function bound(callback, extra = {}) {
  return Object.freeze({ role, jobId, refuseFailedV1JobResume: callback, ...extra });
}

async function command(run, argv, capabilities, isTTY = false) {
  let stdout = '', stderr = '';
  const exitCode = await run(argv, {
    stdout: { isTTY, write(text) { stdout += text; } },
    stderr: { write(text) { stderr += text; } },
  }, capabilities);
  return { stdout, stderr, exitCode };
}

for (const run of routerHosts) {
  test(`${run.name} routes the exact positional refusal through one bound native result`, async () => {
    let calls = 0;
    const capability = bound(async function (...args) {
      calls++;
      assert.equal(this, capability);
      assert.deepEqual(args, []);
      return native();
    });
    const actual = await command(run, expected.argv, { failedV1JobResume: capability });
    assert.deepEqual(actual, { stdout: expected.stdout_utf8, stderr: expected.stderr_utf8, exitCode: expected.exit });
    assert.equal(Buffer.byteLength(actual.stdout), 567);
    assert.equal(createHash('sha256').update(actual.stdout).digest('hex'), expected.stdout_sha256);
    assert.equal(calls, 1);
  });

  test(`${run.name} leaves wrong argv, TTY and missing authority at the existing preview fallback`, async () => {
    let lookups = 0;
    const capabilities = new Proxy({}, {
      getOwnPropertyDescriptor(target, key) {
        if (key === 'failedV1JobResume') lookups++;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    for (const argv of [
      ['--json', 'resume', '--job', jobId],
      ['--json', 'resume', '33333333-3333-4333-8333-333333333333'],
      ['--json', 'resume', jobId, '--no-wake'],
      ['--human', 'resume', jobId],
    ]) {
      assert.deepEqual(await command(run, argv, capabilities), await command(run, argv, {}));
    }
    assert.deepEqual(await command(run, expected.argv, capabilities, true), await command(run, expected.argv, {}, true));
    assert.equal(lookups, 0);
    const absent = await command(run, expected.argv, {});
    assert.equal(absent.exitCode, 2);
    assert.deepEqual(await command(run, expected.argv, Object.create({ failedV1JobResume: bound(async () => assert.fail()) })), absent);
  });

  test(`${run.name} denies crossed or malformed capability before requesting a native result`, async () => {
    let calls = 0, getters = 0;
    const callback = async () => { calls++; return native(); };
    const accessor = { role, jobId };
    Object.defineProperty(accessor, 'refuseFailedV1JobResume', { get() { getters++; return callback; } });
    const root = {};
    Object.defineProperty(root, 'failedV1JobResume', { get() { getters++; return bound(callback); } });
    for (const capabilities of [
      root, ...[null, { ...bound(callback) }, bound(callback, { role: 'private_failed_v1_job_status' }),
        bound(callback, { jobId: '33333333-3333-4333-8333-333333333333' }),
        bound(callback, { owner: 'private' }), Object.freeze(accessor)].map(failedV1JobResume => ({ failedV1JobResume })),
    ]) {
      assert.deepEqual(await command(run, expected.argv, capabilities), { stdout: '', stderr: denied, exitCode: 1 });
    }
    assert.equal(calls, 0);
    assert.equal(getters, 0);
  });

  test(`${run.name} withholds expired, v2 and crossed native replies without fallback or retry`, async () => {
    let calls = 0;
    const replies = [
      { ...native(), jobId: '33333333-3333-4333-8333-333333333333' },
      { ...native(), outcome: 'job_expired' }, { ...native(), version: 2 }, { ...native(), state: 'awaiting' },
    ];
    for (const reply of replies) {
      const failedV1JobResume = bound(async () => { calls++; return reply; });
      assert.deepEqual(await command(run, expected.argv, { failedV1JobResume }), { stdout: '', stderr: denied, exitCode: 1 });
    }
    const failedV1JobResume = bound(async () => { calls++; throw Error('private native error'); });
    assert.deepEqual(await command(run, expected.argv, { failedV1JobResume }), { stdout: '', stderr: denied, exitCode: 1 });
    assert.equal(calls, replies.length + 1);
  });
}
