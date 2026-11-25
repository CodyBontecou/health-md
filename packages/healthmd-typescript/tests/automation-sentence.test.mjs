import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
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
