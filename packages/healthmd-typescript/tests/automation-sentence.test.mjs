import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  automationDayPeriod,
  projectAutomationSentence,
} from '../dist/operations/internal/automation-sentence.js';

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
});
