import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PrivateAndroidRawResumeScope,
  resumeFixedAndroidRawJob,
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
