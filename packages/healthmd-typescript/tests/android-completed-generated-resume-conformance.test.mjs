import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PrivateCompletedGeneratedResumeScope,
  readFixedCompletedGeneratedJob,
} from '../dist/desktop/android-completed-generated-resume-conformance.js';

const completed = Object.freeze({ version: 1, outcome: 'completed' });
const port = (read) => Object.freeze({ readFixedCompletedGeneratedJob: read });
const rejects = (candidate) => assert.throws(
  () => readFixedCompletedGeneratedJob(candidate),
  { name: PrivateCompletedGeneratedResumeScope.name, message: 'Private Android completed generated resume unavailable.' },
);

test('reads the closed completed marker once with the exact receiver and no arguments', () => {
  let reads = 0;
  const receiver = port(function (...args) {
    assert.equal(this, receiver);
    assert.deepEqual(args, []);
    reads += 1;
    return completed;
  });
  const actual = readFixedCompletedGeneratedJob(receiver);
  assert.deepEqual(actual, completed);
  assert.notEqual(actual, completed);
  assert.ok(Object.isFrozen(actual));
  assert.equal(reads, 1);
});

test('refuses the Awaiting port and nonclosed providers before a callback', () => {
  let reads = 0;
  function unread() { reads += 1; return completed; }
  const getter = Object.freeze({ get readFixedCompletedGeneratedJob() { return unread(); } });
  for (const candidate of [
    Object.freeze({ resumeFixedAwaitingGeneratedJob: unread }),
    Object.freeze({ readFixedAwaitingGeneratedJob: unread, resumeFixedAwaitingGeneratedJob: unread }),
    { readFixedCompletedGeneratedJob: unread },
    Object.freeze({ readFixedCompletedGeneratedJob: unread, [Symbol()]: true }),
    Object.freeze(Object.create({ readFixedCompletedGeneratedJob: unread })),
    getter,
  ]) rejects(candidate);
  assert.equal(reads, 0);
});

test('refuses alternate result domains, exposed fields, accessors, and native errors', () => {
  let accesses = 0;
  const getter = Object.freeze({ version: 1, get outcome() { accesses += 1; return 'completed'; } });
  for (const candidate of [
    { version: 1, outcome: 'completed' },
    Object.freeze({ version: 2, outcome: 'completed' }),
    Object.freeze({ version: 1, outcome: 'awaiting_peer_acknowledgement' }),
    Object.freeze({ version: 1, outcome: 'completed', receipt: Object.freeze({}) }),
    Object.freeze({ version: 1, outcome: 'completed', [Symbol()]: null }),
    Promise.resolve(completed),
    getter,
  ]) rejects(port(() => candidate));
  rejects(port(() => { throw Error('native diagnostic'); }));
  assert.equal(accesses, 0);
});
