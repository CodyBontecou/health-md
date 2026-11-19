import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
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
