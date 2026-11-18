import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PrivateAndroidRawResumeScope,
  resumeFixedAndroidRawJob,
  resumeFixedInterruptedAndroidRawJob,
} from '../dist/desktop/android-raw-resume-conformance.js';

const nativeCompletion = Object.freeze({ version: 1, outcome: 'completed' });
const portWithResult = value => Object.freeze({
  resumeFixedAndroidRawJob() { return value; },
});

function unavailable(error) {
  assert.ok(error instanceof PrivateAndroidRawResumeScope);
  assert.equal(error.name, 'PrivateAndroidRawResumeScope');
  assert.equal(error.message, 'Private Android raw resume unavailable.');
  assert.equal(Object.hasOwn(error, 'cause'), false);
  return true;
}

test('calls the fixed own native capability once without arguments and returns only completion', () => {
  let calls = 0;
  const nativeResult = Object.freeze(Object.assign(Object.create(null), nativeCompletion));
  const port = Object.freeze(Object.assign(Object.create(null), {
    resumeFixedAndroidRawJob(...args) {
      calls += 1;
      assert.equal(this, port);
      assert.deepEqual(args, []);
      return nativeResult;
    },
  }));
  const result = resumeFixedAndroidRawJob(port);
  assert.equal(calls, 1);
  assert.deepEqual(result, nativeCompletion);
  assert.notEqual(result, nativeResult);
  assert.deepEqual(Reflect.ownKeys(result), ['version', 'outcome']);
  assert.ok(Object.isFrozen(result));
});

test('rejects any substituted or wider capability before dispatch', () => {
  let calls = 0;
  let getters = 0;
  const dispatch = () => { calls += 1; return nativeCompletion; };
  const port = { resumeFixedAndroidRawJob: dispatch };
  const variants = [
    null,
    [],
    {},
    { resumeFixedAndroidRawJob: 'completed' },
    { ...port, readArtifact: dispatch },
    { ...port, [Symbol('additional capability')]: dispatch },
    Object.defineProperty({ ...port }, 'hidden', { value: dispatch }),
    Object.create(port),
    Object.assign(Object.create({ extra: true }), port),
    { get resumeFixedAndroidRawJob() { getters += 1; return dispatch; } },
  ];
  for (const value of variants) {
    assert.throws(() => resumeFixedAndroidRawJob(value), unavailable);
  }
  assert.equal(calls, 0);
  assert.equal(getters, 0);
});

test('rejects malformed, extra, inherited and getter results without reading their values', () => {
  const fakePrivateValue = 'synthetic owner diagnostic';
  let getters = 0;
  const variants = [
    undefined,
    null,
    [],
    'completed',
    { version: 1 },
    { version: '1', outcome: 'completed' },
    { version: 2, outcome: 'completed' },
    { version: 1, outcome: 'paused' },
    { version: 1, outcome: undefined },
    { ...nativeCompletion, path: fakePrivateValue },
    { ...nativeCompletion, [Symbol('extra')]: fakePrivateValue },
    Object.defineProperty({ ...nativeCompletion }, 'hidden', { value: fakePrivateValue }),
    Object.create(nativeCompletion),
    Object.assign(Object.create({ path: fakePrivateValue }), nativeCompletion),
    { version: 1, get outcome() { getters += 1; return 'completed'; } },
    Object.defineProperty({ ...nativeCompletion }, 'then', {
      get() { getters += 1; throw new Error(fakePrivateValue); },
    }),
    Promise.resolve(nativeCompletion),
  ];
  for (const value of variants) {
    assert.throws(() => resumeFixedAndroidRawJob(portWithResult(value)), unavailable);
  }
  assert.equal(getters, 0);
});

test('reduces native callback failure to a fixed error without retry or native cause', () => {
  let calls = 0;
  const port = {
    resumeFixedAndroidRawJob() {
      calls += 1;
      throw new Error('synthetic owner diagnostic');
    },
  };
  assert.throws(() => resumeFixedAndroidRawJob(port), unavailable);
  assert.equal(calls, 1);
});

const pausedFrontier = Object.freeze({
  version: 1,
  stage: 'paused',
  committedPartitions: 1,
  committedBytes: '621',
  jobRecordVersion: 2,
  productId: 'android_provider_native_snapshot_v1',
  format: 'json',
  artifactSchema: 'healthmd.raw-snapshot',
  artifactSchemaMajor: 1,
});

test('admits the frozen native pause and calls the fixed recovery exactly once', () => {
  const phases = [];
  const port = Object.freeze({
    readFixedInterruptedAndroidRawJob(...args) {
      assert.equal(this, port);
      assert.deepEqual(args, []);
      phases.push('read');
      return pausedFrontier;
    },
    resumeFixedInterruptedAndroidRawJob(...args) {
      assert.equal(this, port);
      assert.deepEqual(args, []);
      assert.deepEqual(phases, ['read']);
      phases.push('resume');
      return nativeCompletion;
    },
  });
  const result = resumeFixedInterruptedAndroidRawJob(port);
  assert.deepEqual(phases, ['read', 'resume']);
  assert.deepEqual(result, nativeCompletion);
  assert.notEqual(result, nativeCompletion);
  assert.deepEqual(Reflect.ownKeys(result), ['version', 'outcome']);
  assert.ok(Object.isFrozen(result));
});

test('refuses a different paused frontier, raw format or provenance before recovery', () => {
  const alternatives = [
    { version: 2 },
    { stage: 'awaiting_peer_acknowledgement' },
    { stage: 'completed' },
    { committedPartitions: 0 },
    { committedPartitions: 2 },
    { committedPartitions: '1' },
    { committedBytes: 621 },
    { committedBytes: 621n },
    { committedBytes: '0621' },
    { committedBytes: '+621' },
    { committedBytes: '621 ' },
    { committedBytes: '9007199254740993' },
    { committedBytes: '622' },
    { jobRecordVersion: 1 },
    { productId: 'generated_files_v1' },
    { format: 'ndjson' },
    { artifactSchema: 'healthmd.android_provider_native_snapshot' },
    { artifactSchemaMajor: 2 },
    { enginePin: 'incumbent' },
    { jobPath: 'synthetic private value' },
  ];
  for (const fields of alternatives) {
    let reads = 0;
    let resumes = 0;
    const value = Object.freeze({ ...pausedFrontier, ...fields });
    assert.throws(() => resumeFixedInterruptedAndroidRawJob({
      readFixedInterruptedAndroidRawJob() { reads += 1; return value; },
      resumeFixedInterruptedAndroidRawJob() { resumes += 1; return nativeCompletion; },
    }), unavailable);
    assert.equal(reads, 1);
    assert.equal(resumes, 0);
  }
});

test('refuses mutable, inherited, accessor, extra or async pause DTOs', () => {
  let getters = 0;
  let resumes = 0;
  const values = [
    null,
    [],
    { ...pausedFrontier },
    Object.freeze({ version: 1, stage: 'paused' }),
    Object.freeze(Object.create(pausedFrontier)),
    Object.freeze(Object.assign(Object.create({ hidden: true }), pausedFrontier)),
    Object.freeze({ ...pausedFrontier, [Symbol('extra')]: true }),
    Object.freeze(Object.defineProperty({ ...pausedFrontier }, 'hidden', { value: true })),
    Object.freeze(Object.defineProperty({ ...pausedFrontier }, 'committedBytes', {
      get() { getters += 1; return '621'; },
    })),
    Object.freeze(Object.defineProperty({ ...pausedFrontier }, 'then', {
      get() { getters += 1; throw new Error('synthetic owner diagnostic'); },
    })),
    Promise.resolve(pausedFrontier),
  ];
  for (const value of values) {
    assert.throws(() => resumeFixedInterruptedAndroidRawJob({
      readFixedInterruptedAndroidRawJob() { return value; },
      resumeFixedInterruptedAndroidRawJob() { resumes += 1; return nativeCompletion; },
    }), unavailable);
  }
  assert.equal(getters, 0);
  assert.equal(resumes, 0);
});

test('requires exactly two own methods before reading the native owner', () => {
  let reads = 0;
  let resumes = 0;
  let getters = 0;
  const port = {
    readFixedInterruptedAndroidRawJob() { reads += 1; return pausedFrontier; },
    resumeFixedInterruptedAndroidRawJob() { resumes += 1; return nativeCompletion; },
  };
  const ports = [
    null,
    Object.create(port),
    { readFixedInterruptedAndroidRawJob: port.readFixedInterruptedAndroidRawJob },
    { ...port, outside: true },
    { ...port, [Symbol('extra')]: true },
    { ...port, resumeFixedInterruptedAndroidRawJob: true },
    Object.defineProperty({ ...port }, 'readFixedInterruptedAndroidRawJob', {
      get() { getters += 1; return port.readFixedInterruptedAndroidRawJob; },
    }),
    Object.defineProperty({ ...port }, 'resumeFixedInterruptedAndroidRawJob', {
      get() { getters += 1; return port.resumeFixedInterruptedAndroidRawJob; },
    }),
  ];
  for (const value of ports) {
    assert.throws(() => resumeFixedInterruptedAndroidRawJob(value), unavailable);
  }
  assert.equal(getters, 0);
  assert.equal(reads, 0);
  assert.equal(resumes, 0);
});

test('maps read, mutation or completion failure to the fixed scope error without retry', () => {
  let getters = 0;
  const faults = [
    { read: () => { throw new Error('synthetic owner diagnostic'); }, resumes: 0 },
    { finish: () => { throw new Error('synthetic owner diagnostic'); }, resumes: 1 },
    { finish: () => ({ version: 1, outcome: 'paused' }), resumes: 1 },
    { finish: () => ({ ...nativeCompletion }), resumes: 1 },
    { finish: () => Object.create(nativeCompletion), resumes: 1 },
    { finish: () => ({ ...nativeCompletion, extra: true }), resumes: 1 },
    { finish: () => Promise.resolve(nativeCompletion), resumes: 1 },
    { finish: () => ({ version: 1, get outcome() { getters += 1; return 'completed'; } }), resumes: 1 },
  ];
  for (const fault of faults) {
    let reads = 0;
    let resumes = 0;
    assert.throws(() => resumeFixedInterruptedAndroidRawJob({
      readFixedInterruptedAndroidRawJob() {
        reads += 1;
        return fault.read ? fault.read() : pausedFrontier;
      },
      resumeFixedInterruptedAndroidRawJob() {
        resumes += 1;
        return fault.finish ? fault.finish() : nativeCompletion;
      },
    }), unavailable);
    assert.equal(reads, 1);
    assert.equal(resumes, fault.resumes);
  }
  assert.equal(getters, 0);
});

test('keeps the previous fixed completion port separate from interrupted resume', () => {
  let calls = 0;
  const existingPort = {
    resumeFixedAndroidRawJob() { calls += 1; return nativeCompletion; },
  };
  const interruptedPort = {
    readFixedInterruptedAndroidRawJob() { calls += 1; return pausedFrontier; },
    resumeFixedInterruptedAndroidRawJob() { calls += 1; return nativeCompletion; },
  };
  assert.throws(() => resumeFixedInterruptedAndroidRawJob(existingPort), unavailable);
  assert.throws(() => resumeFixedAndroidRawJob(interruptedPort), unavailable);
  assert.throws(() => resumeFixedAndroidRawJob({ ...existingPort, ...interruptedPort }), unavailable);
  assert.equal(calls, 0);
  assert.deepEqual(resumeFixedAndroidRawJob(existingPort), nativeCompletion);
  assert.equal(calls, 1);
});
