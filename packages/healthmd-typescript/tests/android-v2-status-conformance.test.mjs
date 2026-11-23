import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';
import {
  PrivateBoundAndroidV2StatusScope,
  readBoundAndroidV2Status,
  readBoundGeneratedAndroidV2Status,
} from '../dist/desktop/android-v2-status-conformance.js';

// Raw status and exact native clock strings from two independently installed Rust stores.
const fixtures = [
  {
    view: {
      "version": 2,
      "jobId": "01234567-89ab-4cde-8012-3456789abcee",
      "productId": "android_provider_native_snapshot_v1",
      "state": "cancellation_pending",
      "createdAt": "2026-11-19T04:24:09Z",
      "updatedAt": "2026-11-19T04:24:10.116068Z",
      "expiresAt": "2026-11-26T04:24:09Z",
      "committedBytes": "621",
      "committedPartitions": "1",
      "destination": null,
      "failure": null
    },
    length: 523,
    sha256: '0e17b42b639960f80a21a5d8c01a566f57fd1c40fc4456672492fe480bc53369',
    stdout: `{
  "application_protocol_version": 2,
  "committed_bytes": 621,
  "committed_partitions": 1,
  "created_at": "2026-11-19T04:24:09Z",
  "destination_path": null,
  "expires_at": "2026-11-26T04:24:09Z",
  "failure": null,
  "job_id": "01234567-89ab-4cde-8012-3456789abcee",
  "message": "Direct export cancellation is pending acknowledgement.",
  "platform": "android",
  "product_id": "android_provider_native_snapshot_v1",
  "resumable": false,
  "status": "cancellation_pending",
  "updated_at": "2026-11-19T04:24:10Z"
}
`,
  },
  {
    view: {
      "version": 2,
      "jobId": "01234567-89ab-4cde-8012-3456789abcee",
      "productId": "android_provider_native_snapshot_v1",
      "state": "cancelled",
      "createdAt": "2026-11-19T04:24:09Z",
      "updatedAt": "2026-11-19T04:24:10.190002Z",
      "expiresAt": "2026-11-26T04:24:09Z",
      "committedBytes": "621",
      "committedPartitions": "1",
      "destination": null,
      "failure": null
    },
    length: 486,
    sha256: '90b1899c19d6017e04e81f4a508cafbdd7006b00fc90a5bd49cc1ed63abcf8e3',
    stdout: `{
  "application_protocol_version": 2,
  "committed_bytes": 621,
  "committed_partitions": 1,
  "created_at": "2026-11-19T04:24:09Z",
  "destination_path": null,
  "expires_at": "2026-11-26T04:24:09Z",
  "failure": null,
  "job_id": "01234567-89ab-4cde-8012-3456789abcee",
  "message": "Direct export was cancelled.",
  "platform": "android",
  "product_id": "android_provider_native_snapshot_v1",
  "resumable": false,
  "status": "cancelled",
  "updated_at": "2026-11-19T04:24:10Z"
}
`,
  },
  {
    view: {
      "version": 2,
      "jobId": "01234567-89ab-4cde-8012-3456789abcee",
      "productId": "android_provider_native_snapshot_v1",
      "state": "cancellation_pending",
      "createdAt": "2026-11-19T04:25:06Z",
      "updatedAt": "2026-11-19T04:25:06.975116Z",
      "expiresAt": "2026-11-26T04:25:06Z",
      "committedBytes": "621",
      "committedPartitions": "1",
      "destination": null,
      "failure": null
    },
    length: 523,
    sha256: '707d89090c75a662113dd8e6fcf54d8fd1e08c8b6b1fd3e8e12efa9ef85a03a2',
    stdout: `{
  "application_protocol_version": 2,
  "committed_bytes": 621,
  "committed_partitions": 1,
  "created_at": "2026-11-19T04:25:06Z",
  "destination_path": null,
  "expires_at": "2026-11-26T04:25:06Z",
  "failure": null,
  "job_id": "01234567-89ab-4cde-8012-3456789abcee",
  "message": "Direct export cancellation is pending acknowledgement.",
  "platform": "android",
  "product_id": "android_provider_native_snapshot_v1",
  "resumable": false,
  "status": "cancellation_pending",
  "updated_at": "2026-11-19T04:25:06Z"
}
`,
  },
  {
    view: {
      "version": 2,
      "jobId": "01234567-89ab-4cde-8012-3456789abcee",
      "productId": "android_provider_native_snapshot_v1",
      "state": "cancelled",
      "createdAt": "2026-11-19T04:25:06Z",
      "updatedAt": "2026-11-19T04:25:07.061415Z",
      "expiresAt": "2026-11-26T04:25:06Z",
      "committedBytes": "621",
      "committedPartitions": "1",
      "destination": null,
      "failure": null
    },
    length: 486,
    sha256: 'bc50ddcfc405fcddb68691c50ec36788b80db4f2af2034890d73aed818f5376b',
    stdout: `{
  "application_protocol_version": 2,
  "committed_bytes": 621,
  "committed_partitions": 1,
  "created_at": "2026-11-19T04:25:06Z",
  "destination_path": null,
  "expires_at": "2026-11-26T04:25:06Z",
  "failure": null,
  "job_id": "01234567-89ab-4cde-8012-3456789abcee",
  "message": "Direct export was cancelled.",
  "platform": "android",
  "product_id": "android_provider_native_snapshot_v1",
  "resumable": false,
  "status": "cancelled",
  "updated_at": "2026-11-19T04:25:07Z"
}
`,
  },
];

function closed(error) {
  assert.ok(error instanceof PrivateBoundAndroidV2StatusScope);
  assert.equal(error.message, 'Private Android job status unavailable.');
  assert.equal(Object.hasOwn(error, 'cause'), false);
  return true;
}
const portFor = reply => ({ async readBoundAndroidV2Status() { return reply; } });

test('projects both real native status captures in each of two independent stores', async () => {
  for (const { view, stdout, length, sha256 } of fixtures) {
    let calls = 0;
    const port = Object.freeze({
      async readBoundAndroidV2Status(...args) {
        calls++;
        assert.deepEqual(args, []);
        assert.equal(this, port);
        return Object.freeze(view);
      },
    });
    const result = await readBoundAndroidV2Status(port);
    assert.deepEqual(result, { stdout, stderr: '', exitCode: 0 });
    assert.ok(Object.isFrozen(result));
    assert.equal(Buffer.byteLength(result.stdout), length);
    assert.equal(createHash('sha256').update(result.stdout).digest('hex'), sha256);
    assert.equal(calls, 1);
  }
});

test('closes on wrong product, state, identity or persisted data before releasing output', async () => {
  const { view } = fixtures[0];
  let gets = 0;
  const rejected = [
    { ...view, version: 1 },
    { ...view, jobId: '01234567-89ab-4cde-8012-3456789ac002' },
    { ...view, productId: 'generated_files_v1' },
    { ...view, state: 'paused' },
    { ...view, destination: 'private synthetic destination' },
    { ...view, failure: { message: 'private native detail' } },
    { ...view, committedBytes: '68719476737' },
    { ...view, committedBytes: '0621' },
    { ...view, committedPartitions: '16385' },
    { ...view, updatedAt: '2020-01-01T00:00:00Z' },
    { ...view, createdAt: view.createdAt.replace(/Z$/u, '+00:00') },
    { ...view, expiresAt: view.createdAt },
    { ...view, get updatedAt() { gets++; return view.updatedAt; } },
    { ...view, [Symbol('extra')]: 'hidden' },
    Object.create(view),
  ];
  for (const reply of rejected) await assert.rejects(readBoundAndroidV2Status(portFor(reply)), closed);
  assert.equal(gets, 0);
});

test('refuses an unexpected capability, altered promise, thenable or native error', async () => {
  let calls = 0;
  let gets = 0;
  const native = async () => { calls++; return fixtures[0].view; };
  await assert.rejects(readBoundAndroidV2Status({ readBoundAndroidV2Status: native, readFile: native }), closed);
  await assert.rejects(readBoundAndroidV2Status({ get readBoundAndroidV2Status() { gets++; return native; } }), closed);
  await assert.rejects(readBoundAndroidV2Status({
    readBoundAndroidV2Status() { return { get then() { gets++; throw Error('private'); } }; },
  }), closed);
  await assert.rejects(readBoundAndroidV2Status({
    readBoundAndroidV2Status() { return Object.create(Promise.prototype); },
  }), closed);
  await assert.rejects(readBoundAndroidV2Status({
    async readBoundAndroidV2Status() { throw Error('private native detail'); },
  }), closed);
  assert.equal(calls, 0);
  assert.equal(gets, 0);
});

const generatedView = Object.freeze({
  version: 2,
  jobId: '01234567-89ab-4cde-8012-3456789acf01',
  productId: 'generated_files_v1',
  state: 'completed',
  createdAt: '2026-11-19T05:53:40Z',
  updatedAt: '2026-11-19T05:53:40.098765432Z',
  expiresAt: '2026-11-26T05:53:40Z',
  committedBytes: '5',
  committedPartitions: '1',
  destination: '/private/synthetic-e\u0301-📁/destination',
  failure: null,
});
const generatedPort = reply => ({ async readBoundGeneratedAndroidV2Status() { return reply; } });

test('projects completed generated status, preserving the destination spelling and transfer counts', async () => {
  const result = await readBoundGeneratedAndroidV2Status(generatedPort(generatedView));
  const stdout = `{
  "application_protocol_version": 2,
  "committed_bytes": 5,
  "committed_partitions": 1,
  "created_at": "2026-11-19T05:53:40Z",
  "destination_path": "/private/synthetic-e\u0301-📁/destination",
  "expires_at": "2026-11-26T05:53:40Z",
  "failure": null,
  "job_id": "01234567-89ab-4cde-8012-3456789acf01",
  "message": "Direct export completed.",
  "platform": "android",
  "product_id": "generated_files_v1",
  "resumable": false,
  "status": "completed",
  "updated_at": "2026-11-19T05:53:40Z"
}
`;
  assert.deepEqual(result, { stdout, stderr: '', exitCode: 0 });
});

test('keeps the generated status authority closed to its own completed job and destination text', async () => {
  const rejected = [
    fixtures[0].view,
    { ...generatedView, jobId: fixtures[0].view.jobId },
    { ...generatedView, state: 'awaiting_peer_acknowledgement' },
    { ...generatedView, destination: null },
    { ...generatedView, destination: 'synthetic-relative' },
    { ...generatedView, destination: '/private/synthetic\npath' },
    { ...generatedView, destination: '/private/synthetic\ud800path' },
    { ...generatedView, destination: '/' + 'x'.repeat(512) },
    { ...generatedView, receipt: 'private receipt body' },
  ];
  for (const reply of rejected) {
    await assert.rejects(readBoundGeneratedAndroidV2Status(generatedPort(reply)), closed);
  }
  await assert.rejects(readBoundAndroidV2Status(portFor(generatedView)), closed);
  await assert.rejects(readBoundGeneratedAndroidV2Status(portFor(generatedView)), closed);
});

const generatedArgv = ['--json', 'status', '--job', generatedView.jobId];
const generatedRefusal = 'healthmd: private generated job status unavailable\n';
const offlineUsage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';

function hostedGenerated(read, jobId = generatedView.jobId) {
  return Object.freeze({
    role: 'private_completed_generated_v2_job_status', jobId, readBoundGeneratedAndroidV2Status: read,
  });
}

const rawId = fixtures[0].view.jobId;
const rawArgv = ['--json', 'status', '--job', rawId];
const rawRefusal = 'healthmd: private raw job status unavailable\n';

function hostedRaw(read, jobId = rawId) {
  return Object.freeze({
    role: 'private_raw_v2_job_status', jobId, readBoundAndroidV2Status: read,
  });
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  async function execute(argv, capabilities, terminal = false) {
    const stdout = [], stderr = [];
    const exit = await run(argv, {
      stdout: { isTTY: terminal, write(text) { stdout.push(text); } },
      stderr: { write(text) { stderr.push(text); } },
    }, capabilities);
    return { exit, stdout, stderr };
  }

  test(`${run.name} sends both retained raw cancellation states through one bound callback`, async () => {
    for (const { view, stdout } of fixtures) {
      let calls = 0;
      const binding = hostedRaw(async function (...args) {
        assert.deepEqual(args, []);
        assert.equal(this, binding);
        calls++;
        return view;
      });
      const caps = new Proxy({ rawV2JobStatus: binding }, {
        getOwnPropertyDescriptor(target, key) {
          assert.equal(key, 'rawV2JobStatus');
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      });
      assert.deepEqual(await execute(rawArgv, caps), { exit: 0, stdout: [stdout], stderr: [] });
      assert.equal(calls, 1);
    }
  });

  test(`${run.name} refuses crossed, missing and malformed raw authority before reading`, async () => {
    let calls = 0, getters = 0;
    const read = async () => { calls++; return fixtures[0].view; };
    const binding = hostedRaw(read);
    const caps = { rawV2JobStatus: binding };
    for (const [argv, authority, tty] of [
      [rawArgv, {}], [rawArgv, Object.create(caps)], [rawArgv, caps, true],
      [generatedArgv, caps], [['status', '--job', rawId], caps], [['--json', 'status'], caps],
      [['--json', 'cancel', rawId], caps],
    ]) assert.deepEqual(await execute(argv, authority, tty), { exit: 2, stdout: [], stderr: [offlineUsage] });
    for (const authority of [
      { get rawV2JobStatus() { getters++; return binding; } },
      { rawV2JobStatus: hostedRaw(read, generatedView.jobId) },
      { rawV2JobStatus: { ...binding, role: 'private_completed_generated_v2_job_status' } },
      { rawV2JobStatus: { ...binding, [Symbol('extra')]: 1 } },
      { rawV2JobStatus: { ...binding, get readBoundAndroidV2Status() { getters++; return read; } } },
    ]) assert.deepEqual(await execute(rawArgv, authority), { exit: 1, stdout: [], stderr: [rawRefusal] });
    assert.equal(calls, 0);
    assert.equal(getters, 0);
  });

  test(`${run.name} retains v1 fallback after an absent v2 binding`, async () => {
    for (const [argv, key] of [[rawArgv, 'rawV2JobStatus'], [generatedArgv, 'generatedV2JobStatus']]) {
      const lookedUp = [];
      const caps = new Proxy({ [key]: undefined }, {
        getOwnPropertyDescriptor(target, field) {
          lookedUp.push(field);
          return Reflect.getOwnPropertyDescriptor(target, field);
        },
      });
      assert.deepEqual(await execute(argv, caps), { exit: 2, stdout: [], stderr: [offlineUsage] });
      assert.deepEqual(lookedUp, [key, 'failedV1JobStatus', 'directV1JobStatus', 'directV2JobStatus']);
    }
  });

  test(`${run.name} releases no raw status on native rejection or changed product and state`, async () => {
    const rejected = [generatedView, { ...fixtures[0].view, state: 'completed' }];
    for (const value of rejected) {
      assert.deepEqual(await execute(rawArgv, { rawV2JobStatus: hostedRaw(async () => value) }),
        { exit: 1, stdout: [], stderr: [rawRefusal] });
    }
    const nativeError = hostedRaw(async () => { throw Error('native private detail'); });
    assert.deepEqual(await execute(rawArgv, { rawV2JobStatus: nativeError }),
      { exit: 1, stdout: [], stderr: [rawRefusal] });
  });

  test(`${run.name} sends the scoped generated status through one native callback`, async () => {
    let calls = 0;
    const binding = hostedGenerated(async function (...args) {
      assert.deepEqual(args, []);
      assert.equal(this, binding);
      calls++;
      return generatedView;
    });
    const caps = new Proxy({ generatedV2JobStatus: binding }, {
      getOwnPropertyDescriptor(target, key) {
        assert.equal(key, 'generatedV2JobStatus');
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    const expected = await readBoundGeneratedAndroidV2Status(generatedPort(generatedView));
    assert.deepEqual(await execute(generatedArgv, caps), { exit: 0, stdout: [expected.stdout], stderr: [] });
    assert.equal(calls, 1);
  });

  test(`${run.name} keeps absent, crossed and unsupported generated status invocations closed`, async () => {
    let calls = 0;
    const binding = hostedGenerated(async () => { calls++; return generatedView; });
    const caps = { generatedV2JobStatus: binding };
    const refused = { exit: 2, stdout: [], stderr: [offlineUsage] };
    for (const [argv, authority, tty] of [
      [generatedArgv, {}], [generatedArgv, Object.create(caps)], [generatedArgv, caps, true],
      [['status', '--job', generatedView.jobId], caps], [['--json', 'status'], caps],
      [[...generatedArgv.slice(0, 3), fixtures[0].view.jobId], caps],
    ]) assert.deepEqual(await execute(argv, authority, tty), refused);
    assert.equal(calls, 0);
  });

  test(`${run.name} refuses unsupported status flags before any capability lookup`, async () => {
    const caps = new Proxy({}, {
      getOwnPropertyDescriptor() { assert.fail('job preflight looked up native authority'); },
    });
    for (const argv of [rawArgv, generatedArgv]) {
      const result = await execute([...argv, '--no-wake'], caps);
      assert.equal(result.exit, 2);
      assert.deepEqual(result.stderr, []);
      const failure = JSON.parse(result.stdout.join(''));
      assert.equal(failure.command, 'healthmd status');
      assert.equal(failure.error, 'invalid_request');
      assert.equal(failure.error_kind, 'unknown_argument');
      assert.equal(failure.request_sent, false);
    }
  });

  test(`${run.name} refuses malformed generated capability markers before any read`, async () => {
    let reads = 0, getters = 0;
    const read = async () => { reads++; return generatedView; };
    const binding = hostedGenerated(read);
    for (const authority of [
      { get generatedV2JobStatus() { getters++; return binding; } },
      { generatedV2JobStatus: { ...binding, role: 'private_failed_v1_job_status' } },
      { generatedV2JobStatus: hostedGenerated(read, fixtures[0].view.jobId) },
      { generatedV2JobStatus: { ...binding, [Symbol('extra')]: 1 } },
      { generatedV2JobStatus: { ...binding, get readBoundGeneratedAndroidV2Status() { getters++; return read; } } },
    ]) assert.deepEqual(await execute(generatedArgv, authority), { exit: 1, stdout: [], stderr: [generatedRefusal] });
    assert.equal(reads, 0);
    assert.equal(getters, 0);
  });

  test(`${run.name} releases no generated bytes on native errors or mismatched replies`, async () => {
    let calls = 0;
    const read = async () => { calls++; throw Error('private native failure'); };
    const crossed = async () => { calls++; return fixtures[0].view; };
    for (const callback of [read, crossed]) {
      assert.deepEqual(await execute(generatedArgv, { generatedV2JobStatus: hostedGenerated(callback) }),
        { exit: 1, stdout: [], stderr: [generatedRefusal] });
    }
    assert.equal(calls, 2);
  });
}
