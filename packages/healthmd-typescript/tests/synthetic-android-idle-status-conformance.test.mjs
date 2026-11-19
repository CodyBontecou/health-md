import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import {
  PrivateAndroidIdleStatusScope,
  projectSyntheticAndroidIdleStatus as project,
} from '../dist/desktop/synthetic-android-idle-status-conformance.js';

const status = (protectedDataAvailable, port) => ({
  version: 1, route: 'android_direct_idle_status', protectedDataAvailable, port,
});

test('formats both native idle status dispositions as exact CLI stdout', () => {
  // Independent actual CLI outputs in C1-desktop-android-idle-status-native-8ef5c79.
  for (const [available, port, bytes, digest] of [
    [true, 59855, 816, '60134607e624ac6628b7c39e9e7117b7a13bbc630842837a4dba54475236f7a5'],
    [false, 59857, 817, 'bf4d8f6ba01b762dcc4ffb5f5c3c03e8d3206ed59ba4d2a6af59de7423f28149'],
  ]) {
    const stdout = project(Object.freeze(status(available, port)));
    assert.equal(Buffer.byteLength(stdout), bytes);
    assert.equal(createHash('sha256').update(stdout).digest('hex'), digest);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.source.app_active, true);
    assert.equal(parsed.source.protected_data_available, available);
    assert.equal(parsed.source.active_job_id, null);
    assert.equal(parsed.iphone, null);
    assert.equal(parsed.direct_cli.port, port);
    assert.deepEqual(parsed.wake_window.enrollment, { mode: 'wait_only', state: 'unavailable' });
  }
});

test('formats other valid ports without changing the fixed native context', () => {
  const expected = JSON.parse(project(Object.freeze(status(false, 59857))));
  for (const port of [1, 65535]) {
    const actual = JSON.parse(project(Object.freeze(Object.assign(Object.create(null), status(false, port)))));
    assert.deepEqual(actual, { ...expected, direct_cli: { ...expected.direct_cli, port } });
  }
});

test('refuses extra or malformed scope and never evaluates a data field accessor', () => {
  let invocations = 0;
  const valid = Object.freeze(status(true, 59855));
  const fail = () => { invocations += 1; throw Error('foreign input'); };
  const accessor = Object.freeze({ ...valid, get port() { return fail(); } });
  const forbidden = [
    [], [undefined], [valid, undefined], [null], [status(true, 59855)],
    [Object.freeze({ ...valid, route: 'direct_job_status' })],
    [Object.freeze({ ...valid, version: 2 })],
    [Object.freeze({ ...valid, protectedDataAvailable: 'true' })],
    [Object.freeze({ ...valid, jobId: null })],
    [Object.freeze({ ...valid, ['x']: 1 })],
    [accessor],
    [new Proxy({}, { getPrototypeOf() { throw Error('foreign proxy diagnostic'); } })],
    ...[-1, 0, 1.5, 65536, NaN, Infinity, '59855', { valueOf: fail }]
      .map(port => [Object.freeze({ ...valid, port })]),
  ];
  for (const args of forbidden) {
    assert.throws(() => project(...args), error => {
      assert.ok(error instanceof PrivateAndroidIdleStatusScope);
      assert.equal(error.message, 'Private Android idle status unavailable.');
      assert.equal(Object.hasOwn(error, 'cause'), false);
      return true;
    });
  }
  assert.equal(invocations, 0);
});
