import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  automationDayPeriod,
  projectAutomationSentence,
} from '../dist/operations/internal/automation-sentence.js';
import { projectAutomationOutputChoices } from '../dist/operations/internal/automation-output-choices.js';
import { projectAutomationRange } from '../dist/operations/internal/automation-range-presentation.js';

const fixture = readFileSync(new URL('./fixtures/automation-sentence-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'),
  'd6c42ecf8068a0eff01388e6cbf0ab92470331900b0fba9b8d01c65ab142af0c');
const { cases, periods } = JSON.parse(fixture);

function normalized(rows) {
  const segments = [];
  for (const [kind, value, text] of rows) {
    const last = segments.at(-1);
    if (kind === 'choice') segments.push({ kind, token: value, text });
    else if (last?.kind === 'text') last.text += value;
    else segments.push({ kind, text: value });
  }
  return segments;
}

for (const { name, template, values, emphasis, apple, android } of cases) {
  test(`automation sentence: ${name}`, () => {
    const appleSegments = normalized(apple);
    const androidSegments = normalized(android);
    const projected = projectAutomationSentence(template, Object.freeze(values), Object.freeze(emphasis));
    if (name.endsWith('-disagrees')) {
      assert.notDeepEqual(appleSegments, androidSegments);
      assert.equal(projected, undefined);
    } else {
      assert.deepEqual(projected, appleSegments);
      assert.deepEqual(projected, androidSegments);
    }
  });
}

test('rejects ambiguous delimiter grammar without producing a partial sentence', () => {
  for (const template of ['{when', '[[{when}]]', '[{when}] ]', '{[text]}', '[{when}', '[{when] x}', '{{when}}']) {
    assert.equal(projectAutomationSentence(template, { when: 'Morning' }), undefined, template);
  }
  assert.deepEqual(projectAutomationSentence('', {}), []);
});

test('automation day periods match both native owners at every hour', () => {
  for (const [hour, period] of periods) assert.equal(automationDayPeriod(hour), period, `hour ${hour}`);
  for (const hour of [4.5, Infinity, NaN]) assert.equal(automationDayPeriod(hour), undefined);
});

const rangeFixture = readFileSync(new URL('./fixtures/automation-range-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rangeFixture).digest('hex'),
  'eb594ecdcf8d69a5ae4aaa29dcba77ace562cc778335e42556e7f7ddfb95ce02');

test('automation range labels and template choice match each frozen native schedule', () => {
  const { cases } = JSON.parse(rangeFixture);
  assert.equal(cases.length, 114);
  for (const [style, lookbackDays, todayRefreshEnabled, isEnabled, includeToday, apple, android] of cases) {
    const owners = [
      ['apple', { platform: 'apple', lookbackDays, todayRefreshEnabled, includeToday }, apple],
      ['android', { platform: 'android', lookbackDays, todayRefreshEnabled, isEnabled }, android],
    ];
    for (const [owner, input, native] of owners) {
      const range = projectAutomationRange(style, lookbackDays === null ? null : Object.freeze(input));
      const detail = JSON.stringify([owner, style, lookbackDays, todayRefreshEnabled, isEnabled, includeToday]);
      assert.ok(range, detail);
      const count = owner === 'apple' ? range.dayCount.toLocaleString('en-US') : String(range.dayCount);
      const visibleLabel = range.kind === 'rolling' ? `the last ${count} days` : range.kind;
      assert.equal(visibleLabel, native[0], detail);
      assert.equal(range.kind === 'rolling' ? 'multi' : 'single', native.at(-1), detail);
      if (owner === 'apple') {
        const listLabel = visibleLabel[0].toUpperCase() + visibleLabel.slice(1);
        assert.equal(listLabel, native[1], detail);
      }
    }
  }
});

test('automation range refuses unsupported values and an unrepresentable inclusive count', () => {
  const schedule = { platform: 'apple', lookbackDays: Number.MAX_SAFE_INTEGER, includeToday: true,
    todayRefreshEnabled: false };
  assert.equal(projectAutomationRange('composer', schedule), undefined);
  for (const invalid of [{ lookbackDays: Infinity }, { lookbackDays: 2.5 }, { includeToday: 'yes' },
    { todayRefreshEnabled: 1 }, { platform: 'unknown' }]) {
    assert.equal(projectAutomationRange('summary', { ...schedule, ...invalid }), undefined);
  }
  assert.equal(projectAutomationRange('unknown', null), undefined);
});

const outputFixture = readFileSync(new URL('./fixtures/automation-output-choices-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(outputFixture).digest('hex'),
  'a6e56898f91d4684f58a8ee57fdde8988c30b4a5f05b1a9ed9f17457262057fc');
const outputCases = JSON.parse(outputFixture);
const formatIDs = ['markdown', 'obsidian_bases', 'json', 'csv'];
const outputKeys = ['metrics', 'formats', 'note'];

function outputInput(style, mask, selectedMetrics, dailyNoteEnabled, owner = 'apple') {
  return {
    mode: 'formatted', style, selectedMetrics, availableMetrics: outputCases.available_metrics, dailyNoteEnabled,
    formats: Object.freeze(formatIDs.filter((_, index) => mask & (1 << index)).reverse()),
    labels: Object.freeze({ metrics: `${selectedMetrics} metrics`,
      formats: Object.freeze({ markdown: 'Markdown', obsidian_bases: style === 'composer' && owner === 'android' ?
        'Obsidian Bases' : 'Bases', json: 'JSON', csv: 'CSV' }),
      noteUpdate: 'update my daily note', noteLeave: 'leave daily notes alone' }),
  };
}

test('output choices match the frozen Apple and Android format selections and note rules', () => {
  for (const [style, mask, count, dailyNote, apple, android] of outputCases.cases) {
    for (const [owner, expected] of [['apple', apple], ['android', android]]) {
      const input = Object.freeze(outputInput(style, mask, count, dailyNote, owner));
      const actual = projectAutomationOutputChoices(input);
      if (style === 'composer' && mask === 0) {
        assert.notDeepEqual(apple, android);
        assert.equal(actual, undefined);
      } else {
        const originalChoices = Object.fromEntries(outputKeys.flatMap((key, index) =>
          expected[index] === null ? [] : [[key, expected[index]]]));
        assert.deepEqual(actual, originalChoices, JSON.stringify([owner, style, mask, count, dailyNote]));
        const sentence = projectAutomationSentence('{where}[ · {metrics}][ as {formats}][ and {note}]',
          { where: 'Synthetic folder', ...actual });
        assert.deepEqual(sentence.filter(segment => segment.kind === 'choice').slice(1).map(({ token, text }) =>
          [token, text]), Object.entries(originalChoices));
      }
    }
  }
});

test('output choices decline raw snapshots and unsupported presentation inputs', () => {
  assert.deepEqual(outputCases.android_raw, [
    [null, 'Raw Snapshot (JSON)', null], [null, 'Raw Snapshot (JSON)', null],
  ]);
  for (const style of ['summary', 'composer']) {
    const input = outputInput(style, 15, 3, true);
    for (const unsupported of [{ mode: 'raw' }, { selectedMetrics: -1 }, { availableMetrics: NaN },
      { formats: ['markdown', 'unknown'] }, { labels: { ...input.labels, formats: {} } }]) {
      assert.equal(projectAutomationOutputChoices({ ...input, ...unsupported }), undefined);
    }
  }
});

test('fixture-only native callables expose the same bounded projection and recover after refusal', async () => {
  const url = path => new URL(path, import.meta.url);
  const bundle = readFileSync(url('../build/automation-sentence-host-conformance/automation-sentence-host.js'), 'utf8');
  const applePackage = readFileSync(url(
    '../../../apps/apple/TypeScriptRegistryHost/HostConformance/Fixtures/healthmd-automation-sentence.ios.js',
  ), 'utf8');
  const androidSources = [
    '../../../apps/android/typescript-host/src/androidTest/js/automation-sentence-entry.js',
    '../../../apps/android/typescript-host/src/main/js/daily-shadow-native-glue.js',
  ].map(path => readFileSync(url(path), 'utf8'));

  let appleCallable;
  const replies = [];
  runInNewContext(applePackage, {
    RN$registerCallableModule(name, create) {
      assert.equal(name, 'AutomationSentenceCallable');
      appleCallable = create();
    },
    __healthmdAutomationSentenceComplete(token, result) { replies.push([token, result]); },
  });
  let androidCallable;
  let completeAndroid;
  runInNewContext([bundle, ...androidSources].join('\n'), {
    RN$registerCallableModule(name, create) {
      assert.equal(name, 'DailyShadowCallable');
      androidCallable = create();
    },
    nativeModuleProxy: { HealthMdDailyShadow: {
      complete(token, result) { completeAndroid([token, JSON.parse(result)]); },
    } },
  });
  async function compare(input, expected) {
    appleCallable.execute('apple-token', input);
    assert.deepEqual(replies.shift(), ['apple-token', expected === undefined ? null : JSON.stringify(expected)]);
    const result = await new Promise(resolve => {
      completeAndroid = resolve;
      androidCallable.execute('android-token', input, '');
    });
    assert.deepEqual(result, ['android-token', expected === undefined ? {
      ok: false, error: { stage: 'host', code: 'automation_sentence_request_rejected',
        message: 'automation_sentence_request_rejected' },
    } : { ok: true, result: expected }]);
    assert.equal(replies.length, 0);
  }
  for (const input of ['["sentence",15]', '["sentence",-1]', '["period",26]', '{"case":1}', '["sentence",{}]',
    '["sentence",1,0]', '["sentence","literal input"]', '["period",1.5]', ' '.repeat(65)]) {
    await compare(input, undefined);
  }
  for (const [index, item] of cases.entries()) {
    const segments = normalized(item.apple).map(({kind, token, text}) =>
      kind === 'text' ? [kind, text] : [kind, token, text]);
    await compare(JSON.stringify(['sentence', index]), item.name.endsWith('-disagrees') ? null : segments);
  }
  for (const [index, [, period]] of periods.entries()) await compare(JSON.stringify(['period', index]), period);
  await compare('["output",192]', undefined);
  await compare('["output-raw",2]', undefined);
  for (const [index, [style, mask, , , apple, android]] of outputCases.cases.entries()) {
    await compare(JSON.stringify(['output', index]), style === 'composer' && mask === 0 ? [null, null] : [apple, android]);
  }
  for (const index of outputCases.android_raw.keys()) await compare(JSON.stringify(['output-raw', index]), null);
  await compare('["range",114]', undefined);
  for (const [index, [, , , , , apple, android]] of JSON.parse(rangeFixture).cases.entries()) {
    const expected = [apple, android].map(native => native.at(-1) === 'multi'
      ? ['rolling', Number(native[0].split(' ')[2].replaceAll(',', ''))] : [native[0], 1]);
    await compare(JSON.stringify(['range', index]), expected);
  }
});
