import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';
import {
  cancelBoundV1Job,
  PrivateBoundV1JobCancelScope,
} from '../dist/desktop/legacy-v1-cancel-conformance.js';

// Raw bytes captured independently by both installed native Rust oracles.
const pendingStdout = Buffer.from(`{
  "command": "healthmd cancel",
  "error": "direct_cancellation_pending",
  "help_command": "healthmd cancel --help",
  "message": "Cancellation is pending delivery to the authenticated mobile source.",
  "next_actions": [
    {
      "command_template": "healthmd status --job <JOB_UUID>",
      "description": "Keep the source app foreground and inspect acknowledgement state."
    }
  ],
  "schema": "healthmd.cli_error",
  "schema_version": 1,
  "status": "failure"
}
`, 'utf8');
const cancelledStdout = Buffer.from(`{
  "job_id": "01234567-89ab-4cde-8012-3456789ac002",
  "status": "cancelled"
}
`, 'utf8');
const jobId = '01234567-89ab-4cde-8012-3456789ac002';
const dto = outcome => Object.freeze({ version: 1, jobId, outcome });
function closed(error) {
  assert.ok(error instanceof PrivateBoundV1JobCancelScope);
  assert.equal(error.message, 'Private legacy job cancellation unavailable.');
  assert.equal(Object.hasOwn(error, 'cause'), false);
  return true;
}
const hash = value => createHash('sha256').update(value).digest('hex');
assert.equal(pendingStdout.length, 474);
assert.equal(hash(pendingStdout), '9caba72238279fc4fcc22e1be4814449a40271146599a245cdaeab4ccdc1fffe');
assert.equal(cancelledStdout.length, 80);
assert.equal(hash(cancelledStdout), '19d301f848ee3f246d3b4d007abf6b96b6efa0cee12d7ab6695a78b310c0b524');

function compare(result, stdout, exitCode) {
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(Reflect.ownKeys(result), ['stdout', 'stderr', 'exitCode']);
  assert.deepEqual(Buffer.from(result.stdout, 'utf8'), stdout);
  assert.deepEqual(Buffer.from(result.stderr, 'utf8'), Buffer.alloc(0));
  assert.equal(result.exitCode, exitCode);
}

test('projects genuine pending, acknowledged and terminal replay transcripts', async () => {
  const replies = ['cancellation_pending', 'cancelled', 'cancelled'];
  let calls = 0;
  const port = Object.freeze(Object.assign(Object.create(null), {
    async cancelBoundV1Job(...args) {
      assert.equal(this, port);
      assert.deepEqual(args, []);
      return dto(replies[calls++]);
    },
  }));
  compare(await cancelBoundV1Job(port), pendingStdout, 1);
  compare(await cancelBoundV1Job(port), cancelledStdout, 0);
  compare(await cancelBoundV1Job(port), cancelledStdout, 0);
  assert.equal(calls, 3);
});

test('refuses a wrong or wider port before invoking any callback', async () => {
  let calls = 0;
  let getters = 0;
  const exact = { async cancelBoundV1Job() { calls++; return dto('cancelled'); } };
  const ports = [
    null,
    [],
    {},
    Object.create(exact),
    Object.assign(Object.create({ state: 'cancelled' }), exact),
    { ...exact, readStatus: exact.cancelBoundV1Job },
    { ...exact, [Symbol('other')]: true },
    Object.defineProperty({ ...exact }, 'hidden', { value: true }),
    { cancelBoundV1Job: 'cancelled' },
    { get cancelBoundV1Job() { getters++; return exact.cancelBoundV1Job; } },
  ];
  for (const port of ports) await assert.rejects(cancelBoundV1Job(port), closed);
  assert.equal(calls, 0);
  assert.equal(getters, 0);
});

test('refuses wrong native identity, shape, version or outcome without reading accessors', async () => {
  let calls = 0;
  let getters = 0;
  const valid = dto('cancelled');
  const views = [
    undefined,
    [],
    { version: 1, outcome: 'cancelled' },
    { ...valid, version: '1' },
    { ...valid, version: 2 },
    { ...valid, jobId: '01234567-89ab-4cde-8012-3456789ac003' },
    { ...valid, outcome: 'pending' },
    { ...valid, path: 'synthetic private value' },
    { ...valid, stdout: 'synthetic native stdout' },
    { ...valid, [Symbol('extra')]: true },
    Object.defineProperty({ ...valid }, 'hidden', { value: true }),
    Object.create(valid),
    Object.assign(Object.create({ higher: true }), valid),
    { ...valid, get outcome() { getters++; return 'cancelled'; } },
  ];
  for (const view of views) {
    await assert.rejects(cancelBoundV1Job({
      async cancelBoundV1Job() { calls++; return view; },
    }), closed);
  }
  assert.equal(calls, views.length);
  assert.equal(getters, 0);
});

test('does not assimilate malformed callback values or forward native errors', async () => {
  let thenReads = 0;
  let calls = 0;
  const thenable = { get then() { thenReads++; throw Error('private detail'); } };
  const spoofed = Object.create(Promise.prototype);
  const changedPromise = Object.defineProperty(Promise.resolve(dto('cancelled')), 'then', {
    get() { thenReads++; throw Error('private detail'); },
  });
  const callbacks = [
    () => dto('cancelled'),
    () => thenable,
    () => spoofed,
    () => changedPromise,
    () => { throw Error('private native failure'); },
    async () => { throw Error('private native rejection'); },
  ];
  for (const callback of callbacks) {
    await assert.rejects(cancelBoundV1Job({
      cancelBoundV1Job() { calls++; return callback(); },
    }), closed);
  }
  assert.equal(calls, callbacks.length);
  assert.equal(thenReads, 0);
});

const hostedArgv = ['--json', 'cancel', jobId, '--wake-timeout', '0'];
const hostedRole = 'private_v1_cancel_terminal_replay';
const hostedUnavailable = 'healthmd: private legacy job cancellation unavailable\n';
const hostedUsage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';
const hostedFallback = { stdout: '', stderr: hostedUsage, exitCode: 2 };

function hostedBinding(callback, fields = {}) {
  return Object.freeze({ role: hostedRole, jobId, replayTerminalV1Cancellation: callback, ...fields });
}

async function hostedRun(run, argv, capabilities, isTTY = false) {
  let stdout = '', stderr = '';
  const exitCode = await run(argv, {
    stdout: { isTTY, write(text) { stdout += text; } },
    stderr: { write(text) { stderr += text; } },
  }, capabilities);
  return { stdout, stderr, exitCode };
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} returns the exact terminal replay after one qualified callback`, async () => {
    let calls = 0;
    const capability = hostedBinding(function (...args) {
      calls++;
      assert.equal(this, capability);
      assert.deepEqual(args, []);
      return Promise.resolve(dto('terminal_replay'));
    });
    const actual = await hostedRun(run, hostedArgv, { terminalV1CancelReplay: capability });
    assert.deepEqual(actual, { stdout: cancelledStdout.toString(), stderr: '', exitCode: 0 });
    assert.equal(Buffer.byteLength(actual.stdout), 80);
    assert.equal(hash(actual.stdout), '19d301f848ee3f246d3b4d007abf6b96b6efa0cee12d7ab6695a78b310c0b524');
    assert.equal(calls, 1);
  });

  test(`${run.name} leaves mismatched argv, TTY and absent ownership outside the private branch`, async () => {
    let descriptorReads = 0, calls = 0;
    const actualBinding = hostedBinding(async () => { calls++; return dto('terminal_replay'); });
    const capabilities = new Proxy({ terminalV1CancelReplay: actualBinding }, {
      getOwnPropertyDescriptor(target, key) {
        if (key === 'terminalV1CancelReplay') descriptorReads++;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    for (const argv of [
      ['--json', 'cancel', '--job', jobId, '--wake-timeout', '0'],
      ['--json', 'cancel', '01234567-89ab-4cde-8012-3456789ac003', '--wake-timeout', '0'],
      hostedArgv.slice(0, -1),
      [...hostedArgv, '--no-wake'],
      [...hostedArgv.slice(0, -1), '1'],
      ['--human', ...hostedArgv.slice(1)],
    ]) {
      assert.deepEqual(await hostedRun(run, argv, capabilities), await hostedRun(run, argv, {}));
    }
    assert.deepEqual(await hostedRun(run, hostedArgv, capabilities, true), await hostedRun(run, hostedArgv, {}, true));
    assert.equal(descriptorReads, 0);
    for (const absent of [{}, { terminalV1CancelReplay: undefined }, Object.create(capabilities)]) {
      assert.deepEqual(await hostedRun(run, hostedArgv, absent), hostedFallback);
    }
    assert.equal(calls, 0);
  });

  test(`${run.name} rejects widened, crossed and accessor markers without native dispatch`, async () => {
    let calls = 0, getterReads = 0;
    const callback = async () => { calls++; return dto('terminal_replay'); };
    const good = hostedBinding(callback);
    const ownAccessor = Object.defineProperty({}, 'terminalV1CancelReplay', {
      get() { getterReads++; return good; },
    });
    const valueAccessor = Object.freeze({
      role: hostedRole,
      jobId,
      get replayTerminalV1Cancellation() { getterReads++; return callback; },
    });
    const invalid = [
      null, { ...good }, hostedBinding(callback, { role: 'private_failed_v1_job_resume' }),
      hostedBinding(callback, { jobId: '01234567-89ab-4cde-8012-3456789ac003' }),
      hostedBinding(callback, { hidden: true }), hostedBinding(callback, { [Symbol('extra')]: true }),
      Object.freeze(Object.assign(Object.create({ owner: 'private' }), good)), valueAccessor,
    ];
    for (const capabilities of [ownAccessor, ...invalid.map(terminalV1CancelReplay => ({ terminalV1CancelReplay }))]) {
      assert.deepEqual(await hostedRun(run, hostedArgv, capabilities),
        { stdout: '', stderr: hostedUnavailable, exitCode: 1 });
    }
    assert.equal(calls, 0);
    assert.equal(getterReads, 0);
  });

  test(`${run.name} withholds unproved, pending and newly acknowledged outcomes without fallback or retry`, async () => {
    let calls = 0, getterReads = 0;
    const exact = dto('terminal_replay');
    const thenable = { get then() { getterReads++; throw Error('private'); } };
    const invalid = [
      () => Promise.resolve(dto('cancellation_pending')),
      () => Promise.resolve(dto('cancelled')),
      () => Promise.resolve(dto('acknowledged')),
      () => Promise.resolve({ ...exact, version: 2 }),
      () => Promise.resolve({ ...exact, jobId: '01234567-89ab-4cde-8012-3456789ac003' }),
      () => Promise.resolve({ ...exact, get outcome() { getterReads++; return exact.outcome; } }),
      () => Promise.resolve({ ...exact, stdout: 'private' }),
      () => thenable,
      () => { throw Error('private native error'); },
      async () => { throw Error('private rejection'); },
    ];
    for (const fn of invalid) {
      const terminalV1CancelReplay = hostedBinding(() => { calls++; return fn(); });
      assert.deepEqual(await hostedRun(run, hostedArgv, { terminalV1CancelReplay }),
        { stdout: '', stderr: hostedUnavailable, exitCode: 1 });
    }
    assert.equal(calls, invalid.length);
    assert.equal(getterReads, 0);
  });
}
