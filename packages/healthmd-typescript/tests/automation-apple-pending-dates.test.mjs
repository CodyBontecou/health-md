import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function text(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

const fixture = text('./fixtures/automation-apple-pending-dates-native-v1.json');
assert.equal(createHash('sha256').update(fixture).digest('hex'), 'd134f3a01b8e4dd79ca208e60deaa883beb74761e9455c0e6f80f6e1e7287386');
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 70);
let callable;
let completed;
runInNewContext(text('../../../apps/apple/TypeScriptRegistryHost/HostConformance/Fixtures/healthmd-automation-composer-draft.ios.js'), {
  RN$registerCallableModule(name, create) {
    assert.equal(name, 'ComposerDraftCallable');
    callable = create();
  },
  __healthmdComposerDraftComplete(token, result) {
    assert.equal(token, 'synthetic');
    completed = result;
  },
});

function compare(request) {
  completed = undefined;
  callable.execute('synthetic', JSON.stringify(request));
  assert.notEqual(completed, undefined);
  return completed === null ? null : JSON.parse(completed);
}

test('the packaged callable matches native pending dates and settlement decisions', () => {
  for (const [name, zone, request, expected] of cases) {
    assert.deepEqual(compare(request), expected, `${name} in ${zone}`);
  }
});

test('pending dates preserve the original sequence on retry and refuse unrelated frame shapes', () => {
  const tag = 'apple-pending-dates';
  const requested = [[130, 100], [230, 200], [130, 100]];
  const original = [123, 80, 80];
  const request = [tag, 'settle', requested, original, [100], false, false, 1, 2];
  assert.deepEqual(compare([tag, 'normalize', [200, 50, 200], [900, 40, 40]]), [[50, 200], [40, 900]]);
  assert.deepEqual(compare(request), ['retain', [200], original]);
  assert.deepEqual(compare([tag, 'settle', requested, original, null, false, false, -1, 2]),
    ['retain', [130, 230, 130], original]);
  assert.deepEqual(compare([tag, 'settle', requested, original, [100, 200], true, false, 2, 2]),
    ['retain', [130, 230, 130], original]);
  assert.deepEqual(compare([tag, 'settle', requested, original, [100, 200], false, true, 2, 2]),
    ['clear', [], original]);

  for (const [index, value] of [
    [2, [[130]]], [2, [[130, '100']]], [2, Array(33).fill([130, 100])],
    [3, [null]], [4, ['100']], [5, 0], [6, 1], [7, 1.1], [8, -1], [8, Number.MAX_SAFE_INTEGER + 1],
  ]) {
    const bad = [...request];
    bad[index] = value;
    assert.equal(compare(bad), null);
  }
  assert.equal(compare([...request, null]), null);
  assert.equal(compare([tag, 'normalize', Array(33).fill(100), []]), null);
  assert.deepEqual(compare(request), ['retain', [200], original]);
});

test('retained work compares the native notification and completion decision', () => {
  const tag = ['apple-pending-dates', 'retained-disposition'];
  const cases = [
    [[true, 2, 2, 4], ['preservedDeviceLocked', true]],
    [[true, 0, 0, 0], ['preservedDeviceLocked', true]],
    [[false, 1, 0, 4], ['preservedPartialSuccess', true]],
    [[false, 0, 1, 4], ['preservedPartialSuccess', true]],
    [[false, -1, -1, 4], ['preservedFailure', false]],
    [[false, 0, 0, 0], ['preservedWithoutAttempt', false]],
    [[false, 0, 0, -1], ['preservedWithoutAttempt', false]],
  ];
  for (const [facts, expected] of cases) {
    assert.deepEqual(compare([...tag, ...facts]), expected);
  }
  for (const facts of [
    [1, 0, 0, 1], [false, '0', 0, 1], [false, 0, 1.5, 1],
    [false, 0, 0, Number.MAX_SAFE_INTEGER + 1], [false, 0, 0], [false, 0, 0, 1, true],
  ]) {
    assert.equal(compare([...tag, ...facts]), null);
  }
});

test('scheduled occurrence lookup preserves exact fire times, profile scope and journal order', () => {
  const fire = 800_000_000.125;
  const key = ['apple-pending-dates', 'existing-occurrence', fire, 'completed-day', 4];
  const correct = [true, fire, 'completed-day', true, 4];
  const rows = [
    [false, fire, 'completed-day', true, 4],
    [true, null, 'completed-day', true, 4],
    [true, fire + 0.00000012, 'completed-day', true, 4],
    [true, fire, 'today-refresh', true, 4],
    [true, fire, 'completed-day', false, 4],
    [true, fire, 'completed-day', true, 3],
  ];
  assert.deepEqual(compare([...key, rows]), [null]);
  assert.deepEqual(compare([...key, [...rows, correct, correct]]), [6]);
  assert.deepEqual(compare([...key, [correct, ...rows]]), [0]);
  assert.deepEqual(compare([...key, []]), [null]);
  for (const bad of [
    [true, '800000000.125', 'completed-day', true, 4],
    [true, 1, 'unrecognized', true, 4],
    [true, 1, 'completed-day', 1, 4],
    [true, 1, 'completed-day', true, 4.5],
  ]) {
    assert.equal(compare([...key, [correct, bad]]), null);
  }
  assert.equal(compare([...key, Array(33).fill(correct)]), null);
});

test('pending fallback distinguishes armed and recoverable work at the exact deadline', () => {
  const tag = ['apple-pending-dates', 'fallback-state'];
  const seconds = 800_000_000.1875;
  const delay = 60.125;
  const deadline = seconds + delay;
  assert.deepEqual(compare([...tag, false, false, null]), ['ignored']);
  assert.deepEqual(compare([...tag, false, true, null]), ['ignored']);
  assert.deepEqual(compare([...tag, true, true, null]), ['recovery']);
  assert.deepEqual(compare([...tag, true, false, null]), ['ignored']);
  assert.deepEqual(compare([...tag, true, false, [seconds, delay, deadline - 0.00000012]]), ['armed']);
  assert.deepEqual(compare([...tag, true, false, [seconds, delay, deadline]]), ['recovery']);
  assert.deepEqual(compare([...tag, true, false, [seconds, delay, deadline + 0.00000012]]), ['recovery']);
  for (const facts of [
    [true, 1, null], [false, false, [seconds, delay, deadline]], [true, true, [seconds, delay, deadline]],
    [true, false, [seconds, delay]], [true, false, [seconds, '60', deadline]],
    [true, false, [Number.MAX_VALUE, Number.MAX_VALUE, deadline]],
  ]) {
    assert.equal(compare([...tag, ...facts]), null);
  }
});

test('scheduled retention preserves owner, enable-period and civil-day admission', () => {
  const tag = ['apple-pending-dates', 'retain-scheduled'];
  const enabled = 799_999_999.9375;
  const fire = enabled + 0.00000012;
  const today = 799_977_600;
  for (const [facts, retained] of [
    [['unscheduled', null, null, null], true],
    [['invalidProfile', null, null, null], false],
    [['currentProfile', [enabled, null], null, null], false],
    [['legacy', [fire, enabled], null, null], false],
    [['currentProfile', [enabled, enabled], [enabled, enabled], null], false],
    [['currentProfile', [enabled, enabled], [fire, enabled], null], true],
    [['currentProfile', null, null, null], true],
    [['legacy', null, null, 'unavailable'], false],
    [['legacy', null, null, [today - 82_800, today]], false],
    [['currentProfile', null, [fire, enabled], [today, today]], true],
    [['currentProfile', null, [fire, enabled], [today + 90_000, today]], true],
  ]) {
    assert.deepEqual(compare([...tag, ...facts]), [retained]);
  }
  for (const facts of [
    ['invalidProfile', null, [fire, enabled], null],
    ['unscheduled', null, null, 'unavailable'],
    ['legacy', [fire, enabled], null, 'unavailable'],
    ['legacy', null, [enabled, enabled], [today, today]],
    ['currentProfile', [null, enabled], null, null],
    ['currentProfile', null, [fire], null],
    ['currentProfile', null, null, [today, 'today']],
  ]) {
    assert.equal(compare([...tag, ...facts]), null);
  }
});

test('scheduled progress and start admission bind checks to their native order', () => {
  const tag = ['apple-pending-dates', 'admit-scheduled'];
  const fire = 799_999_999.9375;
  const before = fire - 0.00000012;
  const day = 799_977_600;
  for (const [facts, admitted] of [
    [['record-progress', [false], null], false],
    [['record-progress', [true, false], null], false],
    [['record-progress', [true, true], null], true],
    [['record-progress', [true, true, false], null], false],
    [['record-progress', [true, true, true], [day, day]], true],
    [['record-progress', [true, true, true], [day + 82_800, day]], false],
    [['start-profile', [true, true, false], null], false],
    [['start-profile', [true, true, true], null], true],
    [['start-profile', [true, true, true], [fire, before]], false],
    [['start-profile', [true, true, true], [fire, fire]], true],
    [['authorize-mac', [true, false], null], false],
    [['authorize-mac', [true, true], [fire, before]], false],
    [['authorize-mac', [true, true, false], [fire, fire]], false],
    [['authorize-mac', [true, true, true], [fire, fire]], true],
    [['authorize-mac', [true, true, true], null], true],
  ]) {
    assert.deepEqual(compare([...tag, ...facts]), [admitted]);
  }
  for (const facts of [
    ['record-progress', [false, true], null],
    ['record-progress', [true, true, true], null],
    ['record-progress', [true, true], [day, day]],
    ['start-profile', [true, true], null],
    ['start-profile', [true, false], [fire, fire]],
    ['authorize-mac', [true, true], [fire, fire]],
    ['authorize-mac', [true, true, false], [fire, before]],
    ['authorize-mac', [true, true, 'ok'], null],
  ]) {
    assert.equal(compare([...tag, ...facts]), null);
  }
});
