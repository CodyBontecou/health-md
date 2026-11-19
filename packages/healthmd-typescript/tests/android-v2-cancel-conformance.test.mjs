import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  cancelBoundAndroidV2Job,
  PrivateBoundAndroidV2JobCancelScope,
} from '../dist/desktop/android-v2-cancel-conformance.js';

// Native CLI bytes from two independent installed runs over the fixed synthetic job.
const fixtures = [
  { outcome: "cancellation_pending", exitCode: 1, byteCount: 474,
    sha256: '9caba72238279fc4fcc22e1be4814449a40271146599a245cdaeab4ccdc1fffe', stdout: `{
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
` },
  { outcome: "acknowledged", exitCode: 0, byteCount: 112,
    sha256: 'e6c1a1dd73fe0a2860fed28b519589b3633164d1f5dfc4a829993b59d040a5ff', stdout: `{
  "cancellation_applied": true,
  "job_id": "01234567-89ab-4cde-8012-3456789abcee",
  "status": "cancelled"
}
` },
  { outcome: "terminal_replay", exitCode: 0, byteCount: 113,
    sha256: 'e4237156930e9932aeb4a49918b63f7c493b1fa13804e4c06c77848c78a7c18f', stdout: `{
  "cancellation_applied": false,
  "job_id": "01234567-89ab-4cde-8012-3456789abcee",
  "status": "cancelled"
}
` },
];

const jobId = '01234567-89ab-4cde-8012-3456789abcee';
const dto = outcome => ({ version: 2, jobId, outcome });
const portFor = view => ({ async cancelBoundAndroidV2Job() { return view; } });

function closed(error) {
  assert.ok(error instanceof PrivateBoundAndroidV2JobCancelScope);
  assert.equal(error.message, 'Private Android job cancellation unavailable.');
  assert.equal(Object.hasOwn(error, 'cause'), false);
  return true;
}

test('matches pending, acknowledged and terminal replay Rust CLI bytes', async () => {
  let calls = 0;
  const port = Object.freeze(Object.assign(Object.create(null), {
    async cancelBoundAndroidV2Job(...args) {
      assert.equal(this, port);
      assert.deepEqual(args, []);
      return dto(fixtures[calls++].outcome);
    },
  }));
  for (const { stdout, exitCode, byteCount, sha256 } of fixtures) {
    const result = await cancelBoundAndroidV2Job(port);
    const expected = Buffer.from(stdout, 'utf8');
    assert.equal(expected.length, byteCount);
    assert.equal(createHash('sha256').update(expected).digest('hex'), sha256);
    assert.ok(Object.isFrozen(result));
    assert.deepEqual(Reflect.ownKeys(result), ['stdout', 'stderr', 'exitCode']);
    assert.deepEqual(Buffer.from(result.stdout, 'utf8'), expected);
    assert.equal(result.stderr, '');
    assert.equal(result.exitCode, exitCode);
  }
  assert.equal(calls, fixtures.length);
});

test('refuses widened, incompatible or accessor ports before calling native code', async () => {
  let calls = 0;
  let getters = 0;
  const exact = { async cancelBoundAndroidV2Job() { calls++; return dto('acknowledged'); } };
  const ports = [
    null,
    [],
    Object.create(exact),
    { cancelBoundV1Job: exact.cancelBoundAndroidV2Job },
    { ...exact, state: 'cancelled' },
    { ...exact, [Symbol('extra')]: true },
    Object.defineProperty({ ...exact }, 'hidden', { value: true }),
    { get cancelBoundAndroidV2Job() { getters++; return exact.cancelBoundAndroidV2Job; } },
    new Proxy(exact, { ownKeys() { throw Error('private host detail'); } }),
  ];
  for (const port of ports) await assert.rejects(cancelBoundAndroidV2Job(port), closed);
  assert.equal(calls, 0);
  assert.equal(getters, 0);
});

test('rejects malformed views without consulting accessors or exposing contents', async () => {
  let reads = 0;
  const valid = dto('acknowledged');
  const replies = [
    null,
    [],
    { ...valid, version: 1 },
    { ...valid, version: '2' },
    { ...valid, jobId: '01234567-89ab-4cde-8012-3456789ac002' },
    { ...valid, outcome: 'cancelled' },
    { ...valid, outcome: 'fault' },
    { ...valid, cancellation_applied: false },
    { ...valid, stdout: 'private host output' },
    { ...valid, [Symbol('extra')]: true },
    Object.create(valid),
    { ...valid, get outcome() { reads++; return 'acknowledged'; } },
  ];
  for (const reply of replies) await assert.rejects(cancelBoundAndroidV2Job(portFor(reply)), closed);
  assert.equal(reads, 0);
});

test('refuses thenables and isolates native exceptions', async () => {
  let reads = 0;
  const altered = Object.defineProperty(Promise.resolve(dto('acknowledged')), 'then',
    { get() { reads++; throw Error('private host detail'); } });
  for (const cancelBoundAndroidV2JobCallback of [
    () => dto('acknowledged'),
    () => ({ get then() { reads++; throw Error('private host detail'); } }),
    () => Object.create(Promise.prototype),
    () => altered,
    () => { throw Error('private host detail'); },
    async () => { throw Error('private host detail'); },
  ]) {
    await assert.rejects(cancelBoundAndroidV2Job({ cancelBoundAndroidV2Job: cancelBoundAndroidV2JobCallback }), closed);
  }
  assert.equal(reads, 0);
});
