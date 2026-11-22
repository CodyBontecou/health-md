import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PrivateAndroidGeneratedResumeScope,
  resumeFixedPostInstallGeneratedAppendJob,
  resumeFixedAwaitingGeneratedJob,
} from '../dist/desktop/android-generated-resume-conformance.js';

const frontier = Object.freeze({
  version: 1,
  stage: 'transferring',
  jobRecordVersion: 2,
  jobId: '01234567-89ab-4cde-8012-3456789ac202',
  productId: 'generated_files_v1',
  settingsPolicy: 'saved_device_settings',
  writeMode: 'append',
  committedPartitions: 1,
  committedBytes: '5',
  artifactSchema: 'healthmd.generated-files',
  artifactSchemaMajor: 1,
  receiptPresent: false,
});
const nativeCompletion = Object.freeze({ version: 1, outcome: 'completed' });
const operation = resumeFixedPostInstallGeneratedAppendJob;

function unavailable(error) {
  assert.ok(error instanceof PrivateAndroidGeneratedResumeScope);
  assert.equal(error.message, 'Private Android generated resume unavailable.');
  assert.equal(Object.hasOwn(error, 'cause'), false);
  return true;
}

function makePort(value = frontier, complete = () => nativeCompletion) {
  let calls = 0;
  const port = Object.freeze({
    frontier: value,
    resumeFixedPostInstallGeneratedAppendJob(...arguments_) {
      assert.equal(this, undefined);
      assert.deepEqual(arguments_, []);
      calls += 1;
      return complete();
    },
  });
  return { port, calls: () => calls };
}

test('admits the sealed frontier once and returns only an opaque frozen completion', () => {
  const witness = makePort();
  const result = operation(witness.port);
  assert.deepEqual(result, nativeCompletion);
  assert.notEqual(result, nativeCompletion);
  assert.deepEqual(Reflect.ownKeys(result), ['version', 'outcome']);
  assert.ok(Object.isFrozen(result));
  assert.equal(witness.calls(), 1);
  assert.throws(() => operation(witness.port), unavailable);
  assert.throws(() => operation(Object.freeze({ ...witness.port })), unavailable);
  assert.equal(witness.calls(), 1);
  const independent = makePort();
  assert.equal(operation(independent.port), result);
  assert.equal(independent.calls(), 1);
});

test('admits frozen own-data descriptors from a null-prototype native adapter', () => {
  const adopt = value => Object.freeze(Object.assign(Object.create(null), value));
  const witness = makePort(adopt(frontier), () => adopt(nativeCompletion));
  assert.deepEqual(operation(adopt(witness.port)), nativeCompletion);
  assert.equal(witness.calls(), 1);
});

test('rejects other stages, modes, job, artifact, or frontier precision before owner dispatch', () => {
  for (const change of [
    { version: 2 }, { version: '1' }, { jobRecordVersion: '2' }, { jobRecordVersion: 1 },
    { stage: 'awaiting_peer_acknowledgement' }, { stage: 'completed' }, { stage: 'paused' },
    { jobId: '01234567-89AB-4CDE-8012-3456789AC202' },
    { jobId: '01234567-89ab-4cde-8012-3456789ac203' },
    { productId: 'android_provider_native_snapshot_v1' }, { settingsPolicy: 'profile' },
    { writeMode: 'overwrite' }, { writeMode: 'merge_markdown' },
    { committedPartitions: 0 }, { committedPartitions: 2 }, { committedPartitions: '1' },
    { committedBytes: 5 }, { committedBytes: 5n }, { committedBytes: '05' }, { committedBytes: '5\n' },
    { artifactSchema: 'healthmd.raw-snapshot' }, { artifactSchemaMajor: 2 },
    { receiptPresent: true }, { receiptPresent: null }, { receiptPresent: 0 }, { receiptPresent: 'false' },
  ]) {
    const witness = makePort(Object.freeze({ ...frontier, ...change }));
    assert.throws(() => operation(witness.port), unavailable);
    assert.equal(witness.calls(), 0);
  }
});

test('requires every frontier field and rejects added native authority fields before dispatch', () => {
  const invalid = [null, [], { ...frontier }, Object.freeze(Object.create(frontier))];
  for (const name of Reflect.ownKeys(frontier)) {
    const changed = { ...frontier };
    delete changed[name];
    invalid.push(Object.freeze(changed));
  }
  for (const name of ['path', 'receipt', 'receiptBytes', 'credential', 'transport', 'lease', 'handle', Symbol('extra')]) {
    invalid.push(Object.freeze({ ...frontier, [name]: true }));
  }
  let getterCalls = 0;
  invalid.push(Object.freeze(Object.defineProperty({ ...frontier }, 'stage', {
    get() { getterCalls += 1; return frontier.stage; },
  })));
  for (const value of invalid) {
    const witness = makePort(value);
    assert.throws(() => operation(witness.port), unavailable);
    assert.equal(witness.calls(), 0);
  }
  assert.equal(getterCalls, 0);
});

test('requires a frozen own-data port with exactly its descriptor and callback', () => {
  const witness = makePort();
  let getterCalls = 0;
  const variants = [
    undefined, null, [], { ...witness.port },
    Object.freeze({ frontier }), Object.freeze({ ...witness.port, path: '/synthetic' }),
    Object.freeze(Object.create(witness.port)),
    Object.freeze({ ...witness.port, resumeFixedPostInstallGeneratedAppendJob: true }),
    Object.freeze(Object.defineProperty({ ...witness.port }, 'frontier', {
      get() { getterCalls += 1; return frontier; },
    })),
    Object.freeze(Object.defineProperty({ ...witness.port }, 'resumeFixedPostInstallGeneratedAppendJob', {
      get() { getterCalls += 1; return witness.port.resumeFixedPostInstallGeneratedAppendJob; },
    })),
  ];
  for (const port of variants) assert.throws(() => operation(port), unavailable);
  assert.equal(getterCalls, 0);
  assert.equal(witness.calls(), 0);
  assert.throws(() => resumeFixedAwaitingGeneratedJob(witness.port), unavailable);
  assert.equal(witness.calls(), 0);
  assert.deepEqual(operation(witness.port), nativeCompletion);
  assert.equal(witness.calls(), 1);
});

test('consumes before native invocation so synchronous reentry cannot dispatch again', () => {
  const witness = makePort(frontier, () => {
    assert.throws(() => operation(witness.port), unavailable);
    return nativeCompletion;
  });
  assert.deepEqual(operation(witness.port), nativeCompletion);
  assert.equal(witness.calls(), 1);
});

test('rejects malformed results and sanitizes native failures without retrying a spent callback', () => {
  let getterCalls = 0;
  const invalid = [
    () => undefined,
    () => ({ ...nativeCompletion }),
    () => Object.freeze({ ...nativeCompletion, receipt: 'private' }),
    () => Object.freeze({ ...nativeCompletion, outcome: 'awaiting_peer_acknowledgement' }),
    () => Object.freeze({ ...nativeCompletion, version: '1' }),
    () => Object.freeze(Object.create(nativeCompletion)),
    () => Object.freeze(Object.defineProperty({ ...nativeCompletion }, 'outcome', {
      get() { getterCalls += 1; return nativeCompletion.outcome; },
    })),
    () => Promise.resolve(nativeCompletion),
    () => { throw new Error('internal native failure'); },
  ];
  for (const complete of invalid) {
    const witness = makePort(frontier, complete);
    assert.throws(() => operation(witness.port), unavailable);
    assert.throws(() => operation(witness.port), unavailable);
    assert.equal(witness.calls(), 1);
  }
  assert.equal(getterCalls, 0);
});
