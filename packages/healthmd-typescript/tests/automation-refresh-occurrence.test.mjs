import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluateAutomationRefresh } from '../dist/operations/internal/automation-refresh-occurrence.js';

const fixture = readFileSync(new URL('./fixtures/automation-refresh-occurrence-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'),
  'f137be6e65deefaed66a9adb29579af356e4ec38ef71b188084f88d5bb5822cf');
const { cases } = JSON.parse(fixture);
assert.equal(cases.filter(([platform]) => platform === 'apple').length, 47);
assert.equal(cases.filter(([platform]) => platform === 'android').length, 43);

for (const [platform, name, zone, input, [nextMillis, dueMillis], tomorrow, today] of cases) {
  test(`Today Refresh matches ${platform} ${name} in ${zone}`, () => {
    const [now, preferredMinuteOfDay, intervalMinutes, enabled, refreshEnabled, enabledAtMillis, lastSuccessMillis] = input;
    const schedule = { preferredMinuteOfDay, intervalMinutes, enabled, refreshEnabled, enabledAtMillis, lastSuccessMillis };
    let resolvedToday = 0;
    let resolvedTomorrow = 0;
    const calendar = {
      resolve(day, minute) {
        if (day === 'tomorrow') {
          resolvedTomorrow++;
          assert.equal(minute, preferredMinuteOfDay);
          return tomorrow;
        }
        assert.equal(day, 'today');
        assert.equal(minute, preferredMinuteOfDay + resolvedToday * intervalMinutes);
        assert.ok(resolvedToday < today.length);
        return today[resolvedToday++];
      },
    };
    assert.deepEqual(evaluateAutomationRefresh(schedule, now, calendar), { nextMillis, dueMillis });
    assert.equal(resolvedToday, enabled && refreshEnabled ? today.length : 0);
    const needsTomorrow = enabled && refreshEnabled && !today.some(slot => slot !== null && slot > now);
    assert.equal(resolvedTomorrow, Number(needsTomorrow));
  });
}

const schedule = {
  enabled: true, refreshEnabled: true, preferredMinuteOfDay: 1_400, intervalMinutes: 30,
  enabledAtMillis: null, lastSuccessMillis: null,
};

test('Today Refresh refuses invalid schedule input before consulting the calendar', () => {
  const calendar = { resolve() { assert.fail('invalid input reached the native calendar'); } };
  for (const fields of [{ intervalMinutes: 0 }, { intervalMinutes: 31 }, { preferredMinuteOfDay: -1 },
    { preferredMinuteOfDay: 1440 }, { preferredMinuteOfDay: 0.5 }, { enabledAtMillis: NaN }, { lastSuccessMillis: Infinity }]) {
    assert.equal(evaluateAutomationRefresh({ ...schedule, ...fields }, 0, calendar), undefined);
  }
  assert.equal(evaluateAutomationRefresh(schedule, Infinity, calendar), undefined);
});

test('Today Refresh refuses a broken instant but allows an unresolved calendar slot', () => {
  assert.equal(evaluateAutomationRefresh(schedule, 10, { resolve: () => NaN }), undefined);
  assert.equal(evaluateAutomationRefresh(schedule, 10, {
    resolve: day => day === 'tomorrow' ? 10 : null,
  }), undefined);
  assert.deepEqual(evaluateAutomationRefresh(schedule, 10, { resolve: () => null }),
    { nextMillis: null, dueMillis: null });
});
