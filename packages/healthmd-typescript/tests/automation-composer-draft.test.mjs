import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { verifyAutomationOutputValues } from '../dist/operations/internal/automation-output-choices.js';
import { automationScheduleChoiceCommand, projectAutomationScheduleControls } from '../dist/operations/internal/automation-schedule-controls.js';
import { matchesAutomationSentenceSchedule } from '../dist/operations/internal/automation-schedule-presentation-frame.js';
import {
  applyAutomationComposerDraft,
  isAutomationComposerDraftEmpty,
  toggleAutomationComposerField,
  toggleAutomationComposerNote,
} from '../dist/operations/internal/automation-composer-draft.js';

const steps = [
  { metric: 'alpha', saved: true, fields: [['alpha', false]] },
  { metric: 'beta', saved: false, fields: [['alpha', false], ['beta', true]] },
  { saved: false, fields: [['alpha', false], ['beta', true]], note: true },
  { saved: false, fields: [['alpha', false], ['beta', true]] },
  { metric: 'alpha', saved: true, fields: [['beta', true]] },
  { metric: 'beta', saved: true, fields: [['beta', false]] },
  { saved: true, fields: [['beta', false]], note: false },
  { metric: 'beta', saved: true, fields: [], note: false },
  { saved: false, fields: [], note: true },
  { saved: false, fields: [] },
];

const bundlePath = new URL(
  '../build/automation-composer-draft-host-conformance/automation-composer-draft-host.js', import.meta.url,
);

function loadComposerHost() {
  const sandbox = {};
  runInNewContext(readFileSync(bundlePath, 'utf8'), sandbox);
  return sandbox.HealthMdAutomationComposerDraftHost;
}

test('composer draft matches Swift and Kotlin when saved choices change during editing', () => {
  const emptyDraft = { fields: new Map() };
  let draft = emptyDraft;
  assert.equal(isAutomationComposerDraftEmpty(draft), true);
  for (const { metric, saved, fields, note } of steps) {
    const prior = draft;
    const priorFields = [...prior.fields];
    const priorNote = prior.note;
    draft = metric === undefined
      ? toggleAutomationComposerNote(prior, saved)
      : toggleAutomationComposerField(prior, metric, saved);
    assert.deepEqual([...draft.fields], fields);
    assert.equal(draft.note, note);
    assert.equal(isAutomationComposerDraftEmpty(draft), fields.length === 0 && note === undefined);
    assert.deepEqual([...prior.fields], priorFields);
    assert.equal(prior.note, priorNote);
  }
  assert.deepEqual(draft, emptyDraft);
});

test('closed composer host uses bounded snapshot keys and accepts the next choice after a refusal', () => {
  const host = loadComposerHost();
  assert.deepEqual(Object.keys(host), ['execute']);
  const keys = new Map([['alpha', 0], ['beta', 1]]);
  let priorFields = [];
  let priorNote = null;
  for (const { metric, saved, fields, note } of steps) {
    const expected = [fields.map(([id, value]) => [keys.get(id), value]), note ?? null,
      fields.length === 0 && note === undefined];
    assert.equal(host.execute(JSON.stringify([priorFields, priorNote, keys.get(metric) ?? null, saved])),
      JSON.stringify(expected));
    [priorFields, priorNote] = expected;
  }

  const fullFields = Array.from({ length: 512 }, (_, index) => [index, true]);
  for (const invalid of [
    null, 'not json', '{}', ' '.repeat(32 * 1024 + 1),
    '[[[0,true],[0,false]],null,1,false]', '[[],null,"synthetic metric",false]',
    '[[],null,-1,false]', '[[],null,9007199254740992,false]', '[[],0,1,false]',
    '[[],null,1,0]', '[[[0,true,0]],null,1,false]',
    JSON.stringify([fullFields, null, 512, false]),
    JSON.stringify([[...fullFields, [512, true]], null, 1, false]),
  ]) {
    assert.throws(() => host.execute(invalid), /automation_composer_draft_request_rejected/);
  }
  assert.equal(host.execute('[[[1,false],[0,true]],null,null,true]'), '[[[0,true],[1,false]],false,false]');
});

test('composer applies staged choices over the latest saved profile on each native platform', () => {
  const fixture = readFileSync(new URL('./fixtures/automation-composer-apply-native-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(fixture).digest('hex'), 'f1a402ee0a6f687586b98b436e162604b5e0692ebad8fbbf115b573380ab4c9b');
  const host = loadComposerHost();
  const { cases } = JSON.parse(fixture);
  for (const { name, request, result } of cases) {
    const [, stagedFields, stagedNote, savedFields, [enabled, only]] = request;
    const draft = { fields: new Map(stagedFields), ...(stagedNote === null ? {} : { note: stagedNote }) };
    const fields = new Map(savedFields.map(([key, enabled, canEnable]) => [key, Object.freeze({ enabled, canEnable })]));
    const saved = { fields, note: Object.freeze(only === null ? { enabled } : { enabled, only }) };
    const applied = applyAutomationComposerDraft(draft, saved);
    assert.deepEqual([...applied.fields], result[0], name);
    assert.deepEqual(applied.note, only === null ? { enabled: result[1][0] } :
      { enabled: result[1][0], only: result[1][1] }, name);
    assert.deepEqual([...draft.fields], stagedFields, name);
    assert.deepEqual([...saved.fields].map(([key, value]) => [key, value.enabled, value.canEnable]), savedFields, name);
    assert.equal(host.execute(JSON.stringify(request)), JSON.stringify(result), name);
  }
});

test('closed composer application enforces numeric scope and preserves omitted platform choices', () => {
  const host = loadComposerHost();
  const full = Array.from({ length: 512 }, (_, key) => [key, false, true]);
  for (const request of [
    ['apply', [], null, [], [false]],
    ['apply', [[1, true], [1, false]], null, [], [false, null]],
    ['apply', [], null, [[0, true, true], [0, false, false]], [true, false]],
    ['apply', [], null, [[0, true, true, false]], [true, false]],
    ['apply', [], null, [[0, true, null]], [true, false]],
    ['apply', [], null, [], [true, 'false']],
    ['apply', [], null, [[-1, true, true]], [false, false]],
    ['apply', [], null, [...full, [512, true, true]], [true, null]],
  ]) {
    assert.throws(() => host.execute(JSON.stringify(request)), /automation_composer_draft_request_rejected/);
  }
  const response = host.execute(JSON.stringify(['apply', [[511, true]], null, full.toReversed(), [true, null]]));
  const fields = full.map(([key]) => [key, key === 511]);
  assert.equal(response, JSON.stringify([fields, [true, null]]));
});

test('closed composer output compares the selected formats and caller-localized labels', () => {
  const host = loadComposerHost();
  const formatted = ['output', 2, 100, [['csv', 'CSV'], ['obsidian_bases', 'Bases / Obsidian'], ['markdown', 'Markdown']],
    true, '٢ مقاييس', 'ノートを更新', 'ノートを変更しない'];
  assert.deepEqual(JSON.parse(host.execute(JSON.stringify(formatted))),
    ['٢ مقاييس', 'Markdown + Bases / Obsidian + CSV', 'ノートを更新']);
  for (const [index, invalid] of [[1, -1], [2, 'all'], [3, []], [3, [['raw', 'Raw snapshot']]],
    [3, [['csv', 'CSV'], ['csv', 'CSV']]], [3, [['csv', 3]]], [4, 'true'], [5, null]]) {
    const request = [...formatted];
    request[index] = invalid;
    assert.throws(() => host.execute(JSON.stringify(request)), /automation_composer_draft_request_rejected/);
  }
  formatted[4] = false;
  assert.deepEqual(JSON.parse(host.execute(JSON.stringify(formatted))),
    ['٢ مقاييس', 'Markdown + Bases / Obsidian + CSV', 'ノートを変更しない']);
});

test('closed detail summary output preserves native omissions and localized labels', () => {
  const host = loadComposerHost();
  const markdownBases = [['markdown', 'Markdown'], ['obsidian_bases', 'Bases']];
  const allFormats = [['csv', 'CSV'], ['json', 'JSON'], ...markdownBases];
  const metrics = '٢ مقاييس';
  const noteUpdate = 'ノートを更新';
  const noteLeave = 'ノートを変更しない';
  for (const [selected, available, formats, note, expected] of [
    [100, 100, markdownBases, false, [null, null, null]],
    [2, 100, markdownBases, true, [metrics, null, noteUpdate]],
    [100, 100, [['csv', 'CSV']], false, [null, 'CSV', null]],
    [2, 100, allFormats, true, [metrics, 'Markdown + Bases + JSON + CSV', noteUpdate]],
    [0, 100, [], false, [metrics, null, null]],
  ]) {
    const request = ['summary-output', selected, available, formats, note, metrics, noteUpdate, noteLeave];
    assert.equal(host.execute(JSON.stringify(request)), JSON.stringify(expected));
  }
  for (const formats of [[['raw', 'Raw snapshot']], [['csv', 'CSV'], ['csv', 'CSV']], [['csv', 3]]]) {
    assert.throws(() => host.execute(JSON.stringify(
      ['summary-output', 2, 100, formats, false, metrics, noteUpdate, noteLeave],
    )), /automation_composer_draft_request_rejected/);
  }
});

test('mounted detail summary adopts only a projection that agrees with all three native output tokens', () => {
  const frame = ['summary-output', 2, 100, [['csv', 'CSV']], true, '2 metrics', 'Update note', 'Leave note'];
  const native = { when: 'Every day', where: 'Synthetic folder', metrics: '2 metrics', formats: 'CSV', note: 'Update note' };
  assert.deepEqual(verifyAutomationOutputValues(frame, native, 'summary'), native);
  assert.equal(verifyAutomationOutputValues(frame, { ...native, formats: 'JSON' }, 'summary'), undefined);
  assert.equal(verifyAutomationOutputValues(frame, { ...native, note: undefined }, 'summary'), undefined);
  assert.equal(verifyAutomationOutputValues(['output', ...frame.slice(1)], native, 'summary'), undefined);

  const notes = ['summary-output', 100, 100, [['markdown', 'Markdown'], ['obsidian_bases', 'Bases']],
    false, 'All metrics', 'Update note', 'Leave note'];
  const nativeNotes = { when: native.when, where: native.where };
  assert.deepEqual(verifyAutomationOutputValues(notes, nativeNotes, 'summary'), nativeNotes);
  assert.equal(verifyAutomationOutputValues(notes, { ...nativeNotes, formats: 'Markdown' }, 'summary'), undefined);
});

test('closed composer range uses the native schedule without choosing summary-only today', () => {
  const host = loadComposerHost();
  for (const [input, expected] of [
    [['apple', null, false, false], ['yesterday', 1]],
    [['apple', 1, true, true], ['rolling', 2]],
    [['android', 7, true, false], ['rolling', 7]],
    [['android', 1, true, true], ['yesterday', 1]],
  ]) assert.deepEqual(JSON.parse(host.execute(JSON.stringify(['range', ...input]))), expected);
  for (const input of [
    ['other', 1, false, false], ['apple', 1.5, false, false], ['apple', '7', false, false],
    ['apple', null, true, false], ['android', null, false, true], ['apple', 1, false, null],
    ['apple', Number.MAX_SAFE_INTEGER, false, true], ['android', 1, false, true, 'extra'],
  ]) assert.throws(() => host.execute(JSON.stringify(['range', ...input])), /automation_composer_draft_request_rejected/);
});

test('closed summary range matches the frozen platform-specific refresh rules', () => {
  const host = loadComposerHost();
  const frozen = readFileSync(new URL('./fixtures/automation-range-native-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(frozen).digest('hex'),
    'eb594ecdcf8d69a5ae4aaa29dcba77ace562cc778335e42556e7f7ddfb95ce02');
  const summary = JSON.parse(frozen).cases.filter(row => row[0] === 'summary');
  assert.equal(summary.length, 57);
  for (const [, days, refresh, enabled, includeToday, apple, android] of summary) {
    for (const [platform, option, native] of [['apple', includeToday, apple], ['android', enabled, android]]) {
      const expected = native.at(-1) === 'multi'
        ? ['rolling', Number(native[0].split(' ')[2].replaceAll(',', ''))] : [native[0], 1];
      const request = ['summary-range', platform, days, refresh, option];
      assert.deepEqual(JSON.parse(host.execute(JSON.stringify(request))), expected, JSON.stringify(request));
    }
  }
  assert.throws(() => host.execute('["summary-range","android",null,true,false]'),
    /automation_composer_draft_request_rejected/);
  assert.equal(host.execute('["summary-range","android",7,true,false]'), '["rolling",7]');
});

test('closed timing comparison matches the frozen native cadence, pause and emphasis decisions', () => {
  const host = loadComposerHost();
  const frozen = readFileSync(new URL('./fixtures/automation-timing-native-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(frozen).digest('hex'),
    '08b0bcda9344945076834e88e54340a91b437f4f5ab0717d689f9b5462d1f863');
  const { cases } = JSON.parse(frozen);
  assert.equal(cases.filter(row => row[1] === 'apple').length, 90);
  assert.equal(cases.filter(row => row[1] === 'android').length, 82);
  for (const [style, platform, frame, expected] of cases) {
    const request = JSON.stringify(['timing', style, platform, frame]);
    assert.deepEqual(JSON.parse(host.execute(request)), expected, request);
  }
  for (const input of [
    ['bad', 'apple', null], ['summary', 'unknown', null], ['summary', 'apple', null, false],
    ['summary', 'apple', [24, 1, true, null, 'daily', null, null]],
    ['summary', 'apple', [12, 0, true, null, 'weekly', null, null]],
    ['summary', 'apple', [12, 1, true, 90, 'daily', null, null]],
    ['summary', 'apple', [12, 1, true, null, 'daily', 'day', 1]],
    ['summary', 'apple', [12, 1, true, null, 'custom', 'month', 366]],
    ['summary', 'android', [12, 1, true, null, 'weekly', 'week', 1]],
    ['summary', 'android', [12, 1, 'yes', null, null, 'week', 1]],
    ['summary', 'android', [12, 1, true, null, null, 'year', 1]],
    ['summary', 'android', [12, 1, true, null, null, 'month', 2.5]],
  ]) assert.throws(() => host.execute(JSON.stringify(['timing', ...input])), /automation_composer_draft_request_rejected/);
  assert.equal(host.execute('["timing","summary","android",null]'), '["manual",false,"none",null,null]');
});

test('read-only automation summary verifies the range and timing together', () => {
  const range = ['summary-range', 'apple', 7, true, false];
  const nativeRange = ['today', 1];
  const timing = ['timing', 'summary', 'apple', [19, 1, false, 360, 'daily', null, null]];
  const nativeTiming = ['refresh', true, 'paused', 'hour', 6];
  assert.equal(matchesAutomationSentenceSchedule([range, nativeRange, timing, nativeTiming], 'summary'), true);
  for (const frame of [
    [range, ['rolling', 7], timing, nativeTiming],
    [range, nativeRange, timing, ['refresh', false, 'refresh-interval', 'hour', 6]],
    [range, nativeRange, timing, ['refresh', true, 'paused', 'hour', '6']],
    [range, nativeRange, timing],
    [['range', ...range.slice(1)], nativeRange, timing, nativeTiming],
    [range, nativeRange, ['timing', 'composer', ...timing.slice(2)], nativeTiming],
  ]) assert.equal(matchesAutomationSentenceSchedule(frame, 'summary'), false);
});

test('mounted composer keeps editable defaults and verifies the same platform and style', () => {
  const output = ['output', 100, 100, [['markdown', 'Markdown']], false, 'All metrics', 'Update note', 'Leave note'];
  const values = { metrics: 'All metrics', formats: 'Markdown', note: 'Leave note', where: 'Synthetic folder' };
  assert.deepEqual(verifyAutomationOutputValues(output, values, 'composer'), values);
  assert.equal(verifyAutomationOutputValues(output, { ...values, note: undefined }, 'composer'), undefined);
  assert.equal(verifyAutomationOutputValues(output, values, 'summary'), undefined);

  const range = ['range', 'android', 7, true, true];
  const timing = ['timing', 'composer', 'android', [7, 1, true, 60, null, 'day', 1]];
  const nativeRange = ['rolling', 7];
  const nativeTiming = ['daily', false, 'clock', 'morning', null];
  assert.equal(matchesAutomationSentenceSchedule([range, nativeRange, timing, nativeTiming], 'composer'), true);
  const appleTiming = ['timing', 'composer', 'apple', [7, 1, true, 60, 'daily', null, null]];
  assert.equal(matchesAutomationSentenceSchedule([range, nativeRange, appleTiming, nativeTiming], 'composer'), false);
  assert.equal(matchesAutomationSentenceSchedule([range, ['today', 1], timing, nativeTiming], 'composer'), false);
});

test('Today policy preserves a disabled interval, validates visible choices and keeps Apple inclusion independent', () => {
  const host = loadComposerHost();
  for (const [state, action, expected] of [
    [[false, 180, null], ['refresh-enabled', true], [true, 180, null]],
    [[true, 180, null], ['refresh-interval', 30], [true, 30, null]],
    [[true, 30, null], ['refresh-enabled', false], [false, 30, null]],
    [[false, 30, null], ['refresh-enabled', true], [true, 30, null]],
    [[false, 60, false], ['include-today', true], [false, 60, true]],
    [[true, 60, true], ['refresh-interval', 720], [true, 720, true]],
    [[true, 720, true], ['include-today', false], [true, 720, false]],
  ]) {
    assert.equal(host.execute(JSON.stringify(['schedule-today-edit', state, action])), JSON.stringify(expected));
  }
  for (const [state, action] of [
    [[false, 180, null], ['refresh-interval', 30]],
    [[true, 180, null], ['include-today', true]],
    [[true, 180, false], ['refresh-interval', 240]],
    [[true, 180, false], ['refresh-enabled', 0]],
    [[true, 180, false], ['include-today', 'false']],
    [[true, '180', false], ['refresh-enabled', false]],
    [[true, 180, false, 0], ['refresh-enabled', false]],
  ]) {
    assert.throws(() => host.execute(JSON.stringify(['schedule-today-edit', state, action])),
      /automation_composer_draft_request_rejected/);
  }
});

test('closed schedule clock matches exact wall-clock pairs and rejects incomplete edits', () => {
  const host = loadComposerHost();
  const clock = 'schedule-clock-edit';
  for (let hour = 0; hour < 24; hour++) {
    for (let minute = 0; minute < 60; minute++) {
      const next = [hour, minute];
      const previous = [(hour + 23) % 24, (minute + 59) % 60];
      assert.equal(host.execute(JSON.stringify([clock, previous, next])), JSON.stringify(next));
    }
  }
  assert.equal(host.execute('["schedule-clock-edit",[17,15],[17,15]]'), '[17,15]');
  const previous = [17, 15];
  const next = [18, 15];
  for (const invalid of [[24, 15], [18, 60], [-1, 15], [18, -1], [18, 1.5], ['18', 15], [], [18], [18, 15, 0], null]) {
    for (const request of [[clock, invalid, next], [clock, previous, invalid]]) {
      assert.throws(() => host.execute(JSON.stringify(request)), /automation_composer_draft_request_rejected/);
    }
  }
  for (const request of [[clock, previous], [clock, previous, next, false]]) {
    assert.throws(() => host.execute(JSON.stringify(request)), /automation_composer_draft_request_rejected/);
  }
});

test('closed schedule weekday matches all ISO choices and rejects nonweekly or invalid edits', () => {
  const host = loadComposerHost();
  const operation = 'schedule-weekday-edit';
  for (let before = 1; before <= 7; before++) {
    for (let selection = 1; selection <= 7; selection++) {
      assert.equal(host.execute(JSON.stringify([operation, ['weekly', before], selection])),
        JSON.stringify(['weekly', selection]));
    }
  }
  for (const invalid of [0, 8, -1, 1.5, '3', null, true]) {
    for (const request of [[operation, ['weekly', invalid], 3], [operation, ['weekly', 3], invalid]]) {
      assert.throws(() => host.execute(JSON.stringify(request)), /automation_composer_draft_request_rejected/);
    }
  }
  for (const request of [[operation, ['daily', 1], 3], [operation, ['custom', 1], 3],
    [operation, ['weekly'], 3], [operation, ['weekly', 1, 2], 3], [operation, ['weekly', 1]],
    [operation, ['weekly', 1], 3, false]]) {
    assert.throws(() => host.execute(JSON.stringify(request)), /automation_composer_draft_request_rejected/);
  }
});

test('closed schedule editor preserves the native repeat, anchor and stepper decisions', () => {
  const host = loadComposerHost();
  const frozen = readFileSync(new URL('./fixtures/automation-schedule-editing-native-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(frozen).digest('hex'),
    'fc2df10f96ccd6d9fd7b5c5c60a1786c432c9b216ef19254ca4f4aa59911e495');
  const { cases } = JSON.parse(frozen);
  assert.equal(cases.filter(([request]) => request[1] === 'apple').length, 86);
  assert.equal(cases.filter(([request]) => request[1] === 'android').length, 75);
  for (const [request, expected] of cases) {
    assert.equal(host.execute(JSON.stringify(request)), JSON.stringify(expected), JSON.stringify(request));
  }

  const daily = [null, 1, 'day', 20512, 1];
  for (const [platform, frame, edit] of [
    ['unexpected', daily, ['lookback', 1]],
    ['apple', daily, ['lookback', 1]],
    ['apple', ['custom', 366.5, 'day', 20512, 1], ['interval', -1]],
    ['android', ['custom', 2, 'day', 20512, 1], ['interval', -1]],
    ['android', [null, 2147483648, 'week', 20512, 1], ['interval', -1]],
    ['android', [null, 2, 'day', 365241780472, 1], ['interval', -1]],
    ['android', [null, 2, 'day', 20512, 0], ['lookback', 1]],
    ['android', daily, ['interval', 1]],
    ['android', daily, ['unit', 'month']],
    ['android', daily, ['start', 20513]],
    ['android', daily, ['repeat', 'custom', 1.5]],
    ['android', daily, ['repeat', 'custom']],
    ['android', daily, ['lookback', 2]],
    ['android', daily, ['lookback', 1, 20512]],
    ['android', daily, ['save', true]],
  ]) {
    assert.throws(() => host.execute(JSON.stringify(['schedule-edit', platform, frame, edit])),
      /automation_composer_draft_request_rejected/);
  }
  assert.equal(host.execute(JSON.stringify(['schedule-edit', 'android', daily, ['repeat', 'custom', 20513]])),
    '["custom",2,"day",20513,1]');
});

test('live schedule frames distinguish Android selection from storage and Apple accessible clamping', () => {
  const host = loadComposerHost();
  const android = [null, 1, 'day', 20512, 7, 'custom'];
  for (const [platform, frame, edit, expected] of [
    ['android', android, ['interval', 1], ['custom', 2, 'day', 20512, 7, 'custom']],
    ['android', android, ['unit', 'week'], ['weekly', 1, 'week', 20512, 7, 'custom']],
    ['android', android, ['start', -1], ['daily', 1, 'day', -1, 7, 'custom']],
    ['android', android, ['repeat', 'custom', 20513], ['custom', 2, 'day', 20513, 7, 'custom']],
    ['android', android, ['repeat', 'daily', 20513], ['daily', 1, 'day', 20512, 7, 'daily']],
    ['apple', ['custom', 367, 'day', 20512, 7], ['interval', -1], ['custom', 365, 'day', 20512, 7]],
    ['apple', ['daily', 1, 'day', 20512, 32], ['lookback', -1], ['daily', 1, 'day', 20512, 30]],
  ]) {
    assert.equal(host.execute(JSON.stringify(['schedule-edit', platform, frame, edit])), JSON.stringify(expected));
  }
  for (const frame of [[null, 2, 'day', 20512, 7, 'daily'], [null, 1, 'day', 20512, 7, null]]) {
    assert.throws(() => host.execute(JSON.stringify(['schedule-edit', 'android', frame, ['interval', 1]])),
      /automation_composer_draft_request_rejected/);
  }
});

test('schedule controls preserve localized labels, visible selection and native button bounds', () => {
  const interval = ['كل', 'يوم واحد', 'تقليل التكرار', 'زيادة التكرار'];
  const lookback = ['الفترة السابقة', '٣٠ يومًا', 'تقليل الفترة', 'زيادة الفترة'];
  const cadence = ['android', 'custom', 1, 'day', 3, 30];
  const repeat = ['schedule', 'rtl', cadence, 'تكرار', ['يوميًا', 'أسبوعيًا', 'مخصص']];
  const palette = ['#fafafaff', '#bbbbbbff', '#333333ff', '#ffffffff'];
  const time = ['الوقت', '٥:١٥ م', 17, 15];
  const days = ['١', '٢', '٣', '٤', '٥', '٦', '٧'].map((label, index) => [`day${index + 1}`, label]);
  const units = [['u-day', 'يوم'], ['u-week', 'أسبوع'], ['u-month', 'شهر']];
  const start = ['البداية', '٢٥ نوفمبر', 20782];
  const detail = [['اليوم', days], ['الوحدة', units], start, time];
  const intervalLabels = [['r30', '30 min'], ['r60', '1 hour'], ['r180', '3 hours'], ['r360', '6 hours'], ['r720', '12 hours']];
  const applePolicy = ['When', 'Today', ['Run', 'Runs when closed', false], ['Refresh', 'Keep today fresh'],
    ['Include today', 'End on today'], ['Every', intervalLabels], [false, 30, true]];
  const policy = applePolicy.with(4, null).with(6, [false, 30, null]);
  const frame = [...repeat, interval, lookback, 'تحديث البيانات المتأخرة', palette, detail, policy];
  const controls = projectAutomationScheduleControls(frame);
  assert.equal(controls.direction, 'rtl');
  assert.equal(controls.selection, 'custom');
  assert.equal(automationScheduleChoiceCommand(controls, 'custom'), 'qcdt');
  assert.equal(automationScheduleChoiceCommand(controls, 'daily'), 'qcdd');
  assert.equal(automationScheduleChoiceCommand(controls, 'weekly'), 'qcdw');
  const storedCustom = projectAutomationScheduleControls(frame.with(2, cadence.with(2, 2)));
  assert.equal(automationScheduleChoiceCommand(storedCustom, 'custom'), 'qccc');
  const appleFrame = frame.with(2, cadence.with(0, 'apple')).with(10, applePolicy);
  const appleCustom = projectAutomationScheduleControls(appleFrame);
  assert.equal(automationScheduleChoiceCommand(appleCustom, 'custom'), 'qccc');
  assert.equal(controls.palette.selection, '#333333ff');
  assert.deepEqual(controls.options.at(-1), { id: 'custom', label: 'مخصص' });
  assert.deepEqual(controls.interval, {
    title: 'كل', value: 'يوم واحد',
    decrease: { label: 'تقليل التكرار', target: undefined }, increase: { label: 'زيادة التكرار', target: 2 },
  });
  assert.equal(controls.unit.selected, 'u-day');
  assert.ok(controls.unit.options.every(option => Buffer.byteLength(option.id) <= 8));
  assert.deepEqual(controls.unit.options.at(-1), { id: 'u-month', label: 'شهر' });
  assert.deepEqual(controls.start, { title: 'البداية', value: '٢٥ نوفمبر', anchorDay: 20782 });
  assert.deepEqual(controls.time, { title: 'الوقت', value: '٥:١٥ م', hour: 17, minute: 15 });
  assert.equal(controls.weekday, undefined);
  assert.equal(automationScheduleChoiceCommand(controls, 'day3'), undefined);
  assert.equal(automationScheduleChoiceCommand(controls, 'u-month'), 'u-dm');
  const monthControls = projectAutomationScheduleControls(frame.with(2, cadence.with(3, 'month')));
  assert.equal(automationScheduleChoiceCommand(monthControls, 'u-week'), 'u-mw');
  assert.equal(automationScheduleChoiceCommand(appleCustom, 'u-week'), 'u-dw');
  assert.equal(automationScheduleChoiceCommand(controls, 'start'), 'a20782');
  for (const anchorDay of [-365243219162, -1, 0, 1, 365241780471]) {
    const updated = projectAutomationScheduleControls(appleFrame.with(9, detail.with(2, start.with(2, anchorDay))));
    assert.equal(automationScheduleChoiceCommand(updated, 'start'), `a${anchorDay}`);
  }
  for (const invalid of [start.slice(0, 2), start.with(2, '20782'), start.with(2, 1.5),
    start.with(2, -365243219163), start.with(2, 365241780472)]) {
    assert.equal(projectAutomationScheduleControls(frame.with(9, detail.with(2, invalid))), undefined);
  }
  assert.equal(automationScheduleChoiceCommand(controls, 'time'), 'p1715');
  for (const [hour, minute, command] of [[0, 0, 'p0000'], [5, 9, 'p0509'], [23, 59, 'p2359']]) {
    const updated = projectAutomationScheduleControls(appleFrame.with(9, detail.with(3, [time[0], time[1], hour, minute])));
    assert.equal(automationScheduleChoiceCommand(updated, 'time'), command);
  }
  for (const invalidTime of [time.slice(0, 2), time.with(2, 24), time.with(3, 60), time.with(2, '17'), time.with(3, -1)]) {
    assert.equal(projectAutomationScheduleControls(frame.with(9, detail.with(3, invalidTime))), undefined);
  }
  assert.equal(automationScheduleChoiceCommand(controls, 'int-'), undefined);
  assert.equal(automationScheduleChoiceCommand(controls, 'int+'), 'i+2');
  assert.equal(automationScheduleChoiceCommand(controls, 'back+'), undefined);
  assert.equal(automationScheduleChoiceCommand(controls, 'back-'), 'b-29');
  assert.equal(controls.enabled.checked, false);
  assert.equal(automationScheduleChoiceCommand(controls, 'on'), 's01');
  assert.equal(automationScheduleChoiceCommand(projectAutomationScheduleControls(
    frame.with(10, policy.with(2, policy[2].with(2, true)))), 'off'), 's10');
  assert.equal(controls.refresh.checked, false);
  assert.equal(controls.refreshInterval, undefined);
  assert.equal(controls.includeToday, undefined);
  assert.equal(appleCustom.includeToday.checked, true);
  assert.equal(automationScheduleChoiceCommand(controls, 'r60'), undefined);
  assert.equal(automationScheduleChoiceCommand(controls, 'ref-on'), 'f01');
  assert.equal(automationScheduleChoiceCommand(appleCustom, 'inc-off'), 't10');
  assert.equal(automationScheduleChoiceCommand(projectAutomationScheduleControls(
    appleFrame.with(10, applePolicy.with(6, [false, 30, false]))), 'inc-on'), 't01');
  const refreshing = policy.with(6, [true, 30, null]);
  const active = projectAutomationScheduleControls(frame.with(10, refreshing));
  assert.equal(active.refresh.checked, true);
  assert.equal(active.refreshInterval.selected, 'r30');
  assert.equal(active.includeToday, undefined);
  assert.equal(automationScheduleChoiceCommand(active, 'ref-off'), 'f10');
  assert.equal(automationScheduleChoiceCommand(active, 'r720'), 'r030720');
  assert.equal(automationScheduleChoiceCommand(active, 'r240'), undefined);
  assert.equal(automationScheduleChoiceCommand(active, 'inc-on'), undefined);
  assert.deepEqual(active.refreshInterval.options.map(({ id }) => id),
    ['r30', 'r60', 'r180', 'r360', 'r720']);
  const reenabled = projectAutomationScheduleControls(appleFrame.with(10, applePolicy.with(6, [true, 30, true])));
  assert.equal(reenabled.refreshInterval.selected, 'r30');
  assert.equal(reenabled.includeToday.checked, true);
  assert.equal(projectAutomationScheduleControls(frame.with(10, applePolicy)), undefined);
  assert.equal(projectAutomationScheduleControls(appleFrame.with(10, policy)), undefined);
  for (const [base, include] of [[frame, null], [appleFrame, true]]) {
    for (const [before] of intervalLabels) {
      const current = Number(before.slice(1));
      const projected = projectAutomationScheduleControls(base.with(10, base[10].with(6, [true, current, include])));
      for (const [after] of intervalLabels) {
        const expected = `r${before.slice(1).padStart(3, '0')}${after.slice(1).padStart(3, '0')}`;
        const command = automationScheduleChoiceCommand(projected, after);
        assert.equal(command, expected);
        assert.equal(Buffer.byteLength(command), 7);
      }
    }
  }
  for (const invalid of [
    refreshing.with(5, null), refreshing.with(5, ['Every', intervalLabels.toReversed()]),
    policy.with(6, [false, 240, null]), applePolicy.with(6, [false, 30, null]),
    refreshing.with(6, [true, 30, false]), policy.with(2, ['Run', 'Runs when closed', 1]),
    policy.with(3, ['Refresh', 'Keep today fresh', false]), policy.with(4, {}),
  ]) {
    assert.equal(projectAutomationScheduleControls(frame.with(10, invalid)), undefined);
  }
  assert.equal(controls.lookback.increase.target, undefined);
  assert.equal(controls.lookback.decrease.target, 29);
  for (const [count, canDecrease] of [[365, true], [366, true], [367, false], [2147483647, false]]) {
    const projected = projectAutomationScheduleControls(frame.with(2, cadence.with(2, count)));
    assert.equal(projected.interval.decrease.target, canDecrease ? count - 1 : undefined);
    assert.equal(projected.interval.increase.target, undefined);
  }
  const daily = frame.with(2, cadence.with(1, 'daily')).with(9, detail.with(2, null));
  const dailyControls = projectAutomationScheduleControls(daily);
  assert.equal(dailyControls.interval, undefined);
  assert.equal(automationScheduleChoiceCommand(dailyControls, 'start'), undefined);
  assert.equal(automationScheduleChoiceCommand(dailyControls, 'int+'), undefined);
  const appleDaily = projectAutomationScheduleControls(daily.with(2, daily[2].with(0, 'apple')).with(10, applePolicy));
  assert.equal(automationScheduleChoiceCommand(appleDaily, 'custom'), 'qddt');
  const weekly = daily.with(2, ['android', 'weekly', 1, 'week', 3, 30]);
  const weeklyControls = projectAutomationScheduleControls(weekly);
  assert.equal(weeklyControls.weekday.selected, 'day3');
  assert.equal(automationScheduleChoiceCommand(weeklyControls, 'daily'), 'qwwd');
  assert.equal(weeklyControls.weekday.value, '٣');
  assert.equal(automationScheduleChoiceCommand(weeklyControls, 'day7'), 'w37');
  const appleWeekly = projectAutomationScheduleControls(weekly.with(2, weekly[2].with(0, 'apple').with(4, 6)).with(10, applePolicy));
  assert.equal(automationScheduleChoiceCommand(appleWeekly, 'day1'), 'w61');
  assert.equal(automationScheduleChoiceCommand(appleWeekly, 'custom'), 'qwwt');
  assert.equal(automationScheduleChoiceCommand(weeklyControls, 'u-day'), undefined);
  assert.equal(projectAutomationScheduleControls(weekly.with(2, weekly[2].with(4, 8))), undefined);
  assert.equal(projectAutomationScheduleControls(weekly.with(9, weekly[9].with(0, ['اليوم', days.toReversed()]))), undefined);
  for (const invalid of [frame.with(5, null), frame.with(2, 'daily'), frame.with(6, ['', '', '', '']),
    frame.with(2, cadence.with(3, 'year'), frame.with(2, cadence.with(0, 'other'))), frame.with(1, 'vertical'), frame.with(4, ['a', 'b', ' ']),
    frame.with(7, 'a'.repeat(513)), frame.with(8, ['#000000']), frame.with(9, [null, null, null, time]), daily.with(9, detail), [...frame, {}]]) {
    assert.equal(projectAutomationScheduleControls(invalid), undefined);
  }
});
