import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForActiveDirectSource } from '../dist/operations/direct-wake-window.js';

function host({ platform = 'ios', attempts = [], wake = 'skipped', wakeMillis = 0,
  waitCancelled = false, startCancelled = false } = {}) {
  let clock = 40_000;
  const trace = [];
  const ports = {
    async open() {
      trace.push(['bind']);
      return {
        platform,
        async readiness(budget, deadline) {
          trace.push(['status', clock, budget, deadline]);
          const [kind, elapsed = 0, failure] = attempts.shift() ?? ['attempt_timed_out', budget];
          clock += elapsed;
          return kind === 'failed' ? { kind, failure } : { kind };
        },
        async requestEnrolledWake(deadline) {
          trace.push(['wake', clock, deadline]);
          clock += wakeMillis;
          return wake;
        },
        close() { trace.push(['close']); },
      };
    },
    cancelled: () => startCancelled,
    monotonicMillis: () => clock,
    async waitUntil(deadline) {
      trace.push(['delay', deadline]);
      clock = deadline;
      return waitCancelled ? 'cancelled' : 'elapsed';
    },
    progress(event) { trace.push(['progress', event.elapsedSeconds, event.timeoutSeconds, event.message]); },
  };
  return { trace, ports };
}

test('disabled wait performs no preflight and out-of-scope durations fail before opening', async () => {
  const { ports, trace } = host();
  assert.deepEqual(await waitForActiveDirectSource(0, true, ports), { kind: 'ready' });
  for (const value of [-1, 3_601, 0.5, NaN]) {
    await assert.rejects(waitForActiveDirectSource(value, true, ports), RangeError);
  }
  assert.deepEqual(trace, []);
});

test('retries the same authenticated listener, requests one wake, and counts time already spent', async () => {
  const { ports, trace } = host({
    attempts: [['inactive', 40], ['unreachable', 200], ['ready', 1]],
    wake: 'attempted', wakeMillis: 60,
  });
  assert.deepEqual(await waitForActiveDirectSource(5, true, ports), { kind: 'ready' });
  assert.deepEqual(trace, [
    ['bind'],
    ['status', 40_000, 250, 45_000],
    ['wake', 40_040, 45_000],
    ['progress', 0, 5, 'Waiting for iPhone; open Health.md or tap its wake notification if it arrives.'],
    ['delay', 40_250],
    ['status', 40_250, 500, 45_000],
    ['delay', 40_750],
    ['status', 40_750, 1_000, 45_000],
    ['close'],
  ]);
});

test('Android and an opted-out iPhone use wait-only guidance', async () => {
  for (const [platform, requestWake, device] of [['android', true, 'Android'], ['ios', false, 'iPhone']]) {
    const { ports, trace } = host({ platform, attempts: [['inactive'], ['ready']] });
    assert.deepEqual(await waitForActiveDirectSource(2, requestWake, ports), { kind: 'ready' });
    assert.ok(!trace.some(([type]) => type === 'wake'));
    assert.deepEqual(trace.find(([type]) => type === 'progress'),
      ['progress', 0, 2, `Waiting for ${device}; open Health.md.`]);
  }
});

test('wake without native enrollment stays wait-only', async () => {
  const { ports, trace } = host({ attempts: [['inactive'], ['ready']] });
  assert.deepEqual(await waitForActiveDirectSource(3, true, ports), { kind: 'ready' });
  assert.equal(trace.filter(([type]) => type === 'wake').length, 1);
  assert.deepEqual(trace.find(([type]) => type === 'progress'),
    ['progress', 0, 3, 'Waiting for iPhone; open Health.md.']);
});

test('an already active source skips wake, and a slow native wake consumes the wait budget', async () => {
  const active = host({ attempts: [['ready']] });
  assert.deepEqual(await waitForActiveDirectSource(3, true, active.ports), { kind: 'ready' });
  assert.deepEqual(active.trace.map(([type]) => type), ['bind', 'status', 'close']);

  const slow = host({ attempts: [['inactive', 100], ['ready']], wake: 'attempted', wakeMillis: 1_200 });
  assert.deepEqual(await waitForActiveDirectSource(3, true, slow.ports), { kind: 'ready' });
  assert.deepEqual(slow.trace.filter(([type]) => type === 'status').map((row) => row.slice(1, 3)),
    [[40_000, 250], [41_300, 500]]);
  assert.ok(!slow.trace.some(([type]) => type === 'delay'));
});

test('caps retry budgets by the backoff ceiling and the actual remaining window', async () => {
  const { ports, trace } = host();
  assert.deepEqual(await waitForActiveDirectSource(12, false, ports), { kind: 'timed_out' });
  assert.deepEqual(trace.filter(([type]) => type === 'status').map((row) => row[2]),
    [250, 500, 1_000, 2_000, 2_000, 2_000, 2_000, 2_000, 250]);
  assert.deepEqual(trace.filter(([type]) => type === 'progress').map((row) => row[1]), [0, 11]);
  assert.ok(!trace.some(([type]) => type === 'delay'));
  assert.deepEqual(trace.at(-1), ['close']);
});

test('propagates native terminal errors and closes on cancellation at each wait port', async () => {
  const cases = [
    [{ attempts: [['failed', 0, 'authentication']] }, { kind: 'failed', failure: 'authentication' }, ['bind', 'status', 'close']],
    [{ startCancelled: true }, { kind: 'cancelled' }, ['bind', 'close']],
    [{ attempts: [['cancelled']] }, { kind: 'cancelled' }, ['bind', 'status', 'close']],
    [{ attempts: [['timed_out']] }, { kind: 'timed_out' }, ['bind', 'status', 'close']],
    [{ attempts: [['inactive']], wake: { kind: 'cancelled' } }, { kind: 'cancelled' }, ['bind', 'status', 'wake', 'close']],
    [{ attempts: [['inactive']], waitCancelled: true }, { kind: 'cancelled' }, ['bind', 'status', 'wake', 'progress', 'delay', 'close']],
  ];
  for (const [configuration, result, sequence] of cases) {
    const { ports, trace } = host(configuration);
    assert.deepEqual(await waitForActiveDirectSource(2, true, ports), result);
    assert.deepEqual(trace.map(([type]) => type), sequence);
  }
});
