import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compareAutomationComposerDraft } from '../dist/operations/internal/automation-composer-draft-host.js';

const fixture = readFileSync(new URL('./fixtures/automation-android-scheduled-residual-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'), 'a78b42ad4a8e0f5a083b023d798a0e89092727972431c685b3e997d3a263f359');
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 88);

const groupsFixture = readFileSync(new URL('./fixtures/automation-android-scheduled-residual-groups-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(groupsFixture).digest('hex'), '5a25bc3ae6a062573d2fe55a040ccad9735dabb621ae696fe7614f32ec90ab8a');
const { cases: groupCases } = JSON.parse(groupsFixture);
assert.equal(groupCases.length, 120);

const checkpointFixture = readFileSync(new URL('./fixtures/automation-android-scheduled-retry-checkpoint-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(checkpointFixture).digest('hex'), 'e893a6efe49c4409d0c310b904124dff462702fb7936e6f4150f218c012e8d4e');
const { cases: checkpointCases } = JSON.parse(checkpointFixture);
assert.equal(checkpointCases.length, 90);

const refreshFixture = readFileSync(new URL('./fixtures/automation-android-scheduled-refresh-settlement-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(refreshFixture).digest('hex'), '91728c5c61df1b7e47c06f02d9f001ba7758d40038784fe51c2fae7bf7cd9cad');
const { cases: refreshCases } = JSON.parse(refreshFixture);
assert.equal(refreshCases.length, 160);

const dispositionFixture = readFileSync(new URL('./fixtures/automation-android-scheduled-retry-disposition-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(dispositionFixture).digest('hex'), '284e460cb17e154014df9adeafd48808d52297a36f2a998e1addd6a8935173ba');
const { cases: dispositionCases } = JSON.parse(dispositionFixture);
assert.equal(dispositionCases.length, 256);

const rawRangeFixture = readFileSync(new URL('./fixtures/automation-android-scheduled-raw-ranges-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawRangeFixture).digest('hex'), 'cc4f7a92bc49dbf53bd2b6b5ddbf73fc80f98cfda3122230377f2d3a5677b03a');
const { cases: rawRangeCases } = JSON.parse(rawRangeFixture);
assert.equal(rawRangeCases.length, 80);

const rawAggregateFixture = readFileSync(new URL('./fixtures/automation-android-raw-result-aggregate-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawAggregateFixture).digest('hex'), 'b9bd91dac11ad55d71aa9809b8820f53dd016a4f53b0c91ad2931bad669e1b8f');
const { cases: rawAggregateCases } = JSON.parse(rawAggregateFixture);
assert.equal(rawAggregateCases.length, 70);

const rawProviderFixture = readFileSync(new URL('./fixtures/automation-android-raw-provider-selection-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawProviderFixture).digest('hex'), 'eeacaadc61d3e72ce9f354c4e7220986fd540eecf9f182b54681ebf712e4cc20');
const { cases: rawProviderCases } = JSON.parse(rawProviderFixture);
assert.equal(rawProviderCases.length, 100);

const rawPreviewFixture = readFileSync(new URL('./fixtures/automation-android-raw-preview-summary-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawPreviewFixture).digest('hex'), 'e4c94b58d1377915e3221e21b03b26a483cc313c32c8132a1b573c26ceb35720');
const { cases: rawPreviewCases } = JSON.parse(rawPreviewFixture);
assert.equal(rawPreviewCases.length, 60);

const rawPreviewBytesFixture = readFileSync(new URL('./fixtures/automation-android-raw-preview-bytes-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawPreviewBytesFixture).digest('hex'), 'd981d1555a0e745245bf707b29896f0ce4e08a8201daf9dc87cfba8ff83f76e7');
const { cases: rawPreviewByteCases } = JSON.parse(rawPreviewBytesFixture);
assert.equal(rawPreviewByteCases.length, 144);

const rawManifestFixture = readFileSync(new URL('./fixtures/automation-android-raw-manifest-status-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawManifestFixture).digest('hex'), '7883c03173e2f591b5c8c1b9395a3fa56e6140907fba73d7f2fc7264b40cdd87');
const { cases: rawManifestCases } = JSON.parse(rawManifestFixture);
assert.equal(rawManifestCases.length, 240);

const rawNormalizationFixture = readFileSync(new URL('./fixtures/automation-android-raw-report-normalization-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawNormalizationFixture).digest('hex'), '3214db03ce0c7942fe2edc4e2e78e834099888ecb3a272801a8a6f8b17380bb6');
const { cases: rawNormalizationCases } = JSON.parse(rawNormalizationFixture);
assert.equal(rawNormalizationCases.length, 240);

const rawIssueFixture = readFileSync(new URL('./fixtures/automation-android-raw-report-issues-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawIssueFixture).digest('hex'), '697a5d320e7f1df2b7a3fbf6966f3205f74a8b48c3f7d06b1ba482d6c799fa5a');
const { cases: rawIssueCases } = JSON.parse(rawIssueFixture);
assert.equal(rawIssueCases.length, 120);

const rawTerminationFixture = readFileSync(new URL('./fixtures/automation-android-raw-provider-termination-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawTerminationFixture).digest('hex'), '961219b1a508764a41b7e172de884492733de06930a1f4e04db27b6029372bf0');
const { cases: rawTerminationCases } = JSON.parse(rawTerminationFixture);
assert.equal(rawTerminationCases.length, 150);

const rawAdmissionFixture = readFileSync(new URL('./fixtures/automation-android-raw-range-admission-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawAdmissionFixture).digest('hex'), '5c458191987bb2a31f6934680ae9df7ae2a5f75178873073b262a7e33ec933cb');
const { cases: rawAdmissionCases } = JSON.parse(rawAdmissionFixture);
assert.equal(rawAdmissionCases.length, 155);

const rawAccountingFixture = readFileSync(new URL('./fixtures/automation-android-raw-manifest-accounting-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rawAccountingFixture).digest('hex'), 'b507a0470216813f5d9d62123290ac844bfe37762ce09d41995fe8b9297d1193');
const { cases: rawAccountingCases } = JSON.parse(rawAccountingFixture);
assert.equal(rawAccountingCases.length, 100);

function compare(request) {
  return JSON.parse(compareAutomationComposerDraft(JSON.stringify(request)));
}

test('scheduled residual comparison preserves the native set contents and order', () => {
  for (const [name, request, expected] of cases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('scheduled residual frames accept bounded dates and counts only', () => {
  const request = ['android-scheduled-residual', false, false, 1, 2, [10, 11], [], [], [], [], [], []];
  assert.deepEqual(compare(request), [11]);
  for (const [index, value] of [
    [1, 'false'], [2, 0], [3, -1], [4, 2147483648], [5, Array(65).fill(10)],
    [6, ['10']], [7, [null]], [8, ['synthetic-id']], [9, [[10, 'synthetic-id']]],
    [10, [365241780472]], [11, [-365243219163]],
  ]) {
    const invalid = [...request];
    invalid[index] = value;
    assert.throws(() => compare(invalid));
  }
  assert.throws(() => compare([...request, []]));
});

test('scheduled recovery matches native grouping, operation precedence and refresh attachment', () => {
  for (const [name, request, expected] of groupCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('scheduled recovery frames reject operation strings, duplicate date keys and malformed maps', () => {
  const request = ['android-scheduled-residual-groups', false, 10, [11, 10, 12], [12], [[10, 0]], [], [[11, 0]], 1];
  assert.deepEqual(compare(request), [[0, [10, 11], true], [null, [12], false]]);
  for (const [index, value] of [
    [1, 'false'], [2, '10'], [3, [11, 11]], [4, Array(65).fill(10)], [5, [[10, 'operation']]],
    [6, [[10, 2], [10, 1]]], [7, [[10, 193]]], [7, [[10, 1, null]]], [8, 'fallback'], [8, -1],
  ]) {
    const invalid = [...request];
    invalid[index] = value;
    assert.throws(() => compare(invalid));
  }
  assert.throws(() => compare(request.slice(0, -1)));
});

test('the retry checkpoint matches native row selection and retains the later frontier', () => {
  for (const [name, request, expected] of checkpointCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('checkpoint frames accept bounded numeric ranks and safe integer sort keys', () => {
  const request = ['android-scheduled-retry-checkpoint', 100, 80, 1, [[1, 1, 1], [2, 2, 2]], [[1, 1, 9]]];
  assert.deepEqual(compare(request), [100, [2, 1]]);
  for (const [index, value] of [
    [1, '100'], [2, Number.MAX_SAFE_INTEGER + 1], [3, 'private-id'],
    [4, Array(33).fill([0, 1, 2])], [4, [[65, 9, 9]]], [5, [[1, 2]]],
    [5, [[0, 10.5, 9]]], [5, [[0, 9, '10']]],
  ]) {
    const invalid = [...request];
    invalid[index] = value;
    assert.throws(() => compare(invalid));
  }
  assert.throws(() => compare([...request, null]));
});

test('the Today Refresh checkpoint matches the native date and raw provider policies', () => {
  for (const [name, request, expected] of refreshCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('the Today Refresh settlement frame accepts only bounded slot and outcome facts', () => {
  const request = ['android-scheduled-refresh-settlement', 10, true, true, false, 2, 2, false];
  assert.deepEqual(compare(request), [10]);
  for (const [index, value] of [
    [1, Number.MAX_SAFE_INTEGER + 1], [2, 0], [3, 'raw'], [4, 'cancelled'],
    [5, 2147483648], [6, 1.5], [7, []],
  ]) {
    const invalid = [...request];
    invalid[index] = value;
    assert.throws(() => compare(invalid));
  }
  assert.throws(() => compare(request.slice(0, -1)));
});

test('the scheduled retry disposition agrees with the native WorkManager branches', () => {
  for (const [name, request, expected] of dispositionCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('retry disposition requires explicit flags and a positive, bounded cap', () => {
  const request = ['android-scheduled-retry-disposition', true, true, false, true, false, 2, 3];
  assert.deepEqual(compare(request), ['retry']);
  for (const [index, value] of [
    [1, null], [2, 'current'], [3, 1], [4, []], [5, 'raw'], [6, -1], [6, 0.5], [7, 0], [7, 2147483648],
  ]) {
    const invalid = [...request];
    invalid[index] = value;
    assert.throws(() => compare(invalid));
  }
  assert.throws(() => compare(request.slice(0, -1)));
});

test('raw range plans preserve native gaps, order and the first cancelled range', () => {
  for (const [name, request, expected] of rawRangeCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('raw range frames reject unbounded dates and excess provider outcomes', () => {
  const route = 'android-scheduled-raw-ranges';
  assert.deepEqual(compare([route, [20, 4, 3, 4, 25], [false, true]]), [[[3, 4], [20, 20], [25, 25]], 2]);
  for (const request of [
    [route, [3, 4], [false, true]], [route, Array(65).fill(1), []], [route, [1], [1]],
    [route, [365241780472], []], [route, [-365243219163], []], [route, ['1'], []], [route, null, []],
  ]) {
    assert.throws(() => compare(request));
  }
});

test('raw provider and range summaries retain exact native totals, artifacts and ordered failures', () => {
  for (const [name, request, expected] of rawAggregateCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('raw aggregate frames reject unbounded results and nested failure payloads', () => {
  const route = 'android-raw-result-aggregate';
  const row = [0, 1, 1, true, 429, [[10, 0]]];
  assert.deepEqual(compare([route, 4, [row]]), [0, 4, 1, true, 429, [[10, 0]]]);
  for (const request of [
    [route, '1', []], [route, null, Array(65).fill(row)],
    [route, null, [[0, 1, 1, true, null, [[10, 0, 'private']]]]],
    [route, null, [[0, 1, 1, true, null, [[10, -1]]]]],
    [route, null, Array(2).fill([0, 1, 1, true, null, Array(65).fill([10, 0])])],
  ]) {
    assert.throws(() => compare(request));
  }
});

test('raw provider selection matches native single-provider and all-connected results', () => {
  for (const [name, request, expected] of rawProviderCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('raw provider frames accept only bounded numeric identity ranks', () => {
  const route = 'android-raw-provider-selection';
  assert.deepEqual(compare([route, 5, 1, [1, 3, 3, 0]]), [5]);
  assert.deepEqual(compare([route, 1, 1, [1, 3, 3, 0]]), [0, 3]);
  for (const request of [
    [route, 'provider-id', 1, []], [route, 1, 66, []], [route, 1, 1, ['provider-id']],
    [route, 1, 1, [1.5]], [route, 1, 1, Array(65).fill(0)], [route, 1, 1, [], null],
  ]) {
    assert.throws(() => compare(request));
  }
});

test('raw previews match native refusals, issue order and available-file precedence', () => {
  for (const [name, request, expected] of rawPreviewCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('raw preview comparison refuses arbitrary artifact text and malformed outcomes', () => {
  const route = 'android-raw-preview-summary';
  assert.deepEqual(compare([route, 10, 12, false, ['RAW_ACCESS_DENIED', 'RAW_PARTIAL']]),
    [3, 3, null, ['RAW_ACCESS_DENIED', 'RAW_PARTIAL'], 1, [3, 10, 12]]);
  for (const request of [
    [route, '10', 12, false, null], [route, 10, 12, 0, null], [route, 10, 12, false, []],
    [route, 10, 12, false, ['artifact body']], [route, 10, 12, false, Array(65).fill('complete')],
  ]) {
    assert.throws(() => compare(request));
  }
});

test('raw preview request planning preserves native refusal priority and the exclusive end', () => {
  const tag = 'android-raw-preview-request';
  for (const [name, [, start, end, missingSelection], [count, , , issues]] of rawPreviewCases) {
    if (issues[0] === 'RAW_INVALID_DATE_RANGE') {
      assert.deepEqual(compare([tag, start, end, missingSelection]), ['invalid-date-range', count, null], name);
    } else if (issues[0] === 'RAW_SELECTION_REQUIRED') {
      assert.deepEqual(compare([tag, start, end, missingSelection]), ['selection-required', count, null], name);
    } else if (end < 365241780471) {
      assert.deepEqual(compare([tag, start, end, missingSelection]), ['ready', count, [start, end + 1]], name);
    }
  }
  assert.deepEqual(compare([tag, -365243219162, 365241780470, false]),
    ['ready', 2147483647, [-365243219162, 365241780471]]);
  assert.deepEqual(compare([tag, 365241780471, 365241780471, true]), ['selection-required', 1, null]);
  for (const frame of [
    [tag, 365241780471, 365241780471, false],
    [tag, '1', 2, false], [tag, 1, 2, 0], [tag, 0.5, 2, false], [tag, 1, 2, false, null],
  ]) assert.throws(() => compare(frame));
});

test('bounded raw preview bytes match native whole-file and split-window decoding', () => {
  for (const [name, request, expected] of rawPreviewByteCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('binary preview frames preserve native results at the full Android window bound', () => {
  const route = 'android-raw-preview-window-v1';
  const run = (total, maximum, headLimit, tailLimit, head, tail = null) => {
    const chunk = Buffer.concat(tail === null ? [head] : [head, tail]).toString('base64');
    return JSON.parse(compareAutomationComposerDraft(
      JSON.stringify([route, total, maximum, headLimit, tailLimit, head.length, tail?.length ?? null]), chunk));
  };
  const expected = ([head, tail, omitted]) =>
    [Buffer.from(head).toString('base64url'), Buffer.from(tail).toString('base64url'), omitted];
  for (const [name, [, total, maximum, headLimit, tailLimit, head, tail], oracle] of rawPreviewByteCases) {
    assert.deepEqual(run(total, maximum, headLimit, tailLimit, Buffer.from(head), tail === null ? null : Buffer.from(tail)),
      expected(oracle), name);
  }

  const maximum = 60 * 1024;
  const headLimit = 44 * 1024;
  const tailLimit = 16 * 1024;
  const whole = Buffer.alloc(maximum, 0);
  assert.deepEqual(run(maximum, maximum, headLimit, tailLimit, whole), [whole.toString('base64url'), '', 0]);
  const head = Buffer.concat([Buffer.alloc(headLimit - 2, 65), Buffer.from([0xf0, 0x9f])]);
  const tail = Buffer.concat([Buffer.from([0x98, 0x80]), Buffer.alloc(tailLimit - 2, 66)]);
  assert.deepEqual(run(maximum + 1, maximum, headLimit, tailLimit, head, tail),
    expected(['A'.repeat(headLimit - 2), 'B'.repeat(tailLimit - 2), 5]));
  assert.throws(() => compareAutomationComposerDraft(JSON.stringify([route, 1, 5, 4, 1, 1, null]), 'YR=='));
  assert.throws(() => compareAutomationComposerDraft(JSON.stringify([route, maximum + 1, maximum + 1, 0, 0, maximum + 1, null]), ''));
  assert.throws(() => compareAutomationComposerDraft(JSON.stringify(['android-raw-preview-bytes', 0, 1, 0, 0, [], null]), 'AA=='));
});

test('the Android preview controller accepts a full binary window through its chunk argument', () => {
  const bundle = readFileSync(new URL('../build/automation-composer-draft-host-conformance/automation-composer-draft-host.js', import.meta.url), 'utf8');
  const entry = readFileSync(new URL('../../../apps/android/typescript-host/src/main/js/automation-composer-draft-entry.js', import.meta.url), 'utf8');
  const host = runInNewContext(`${bundle}\n${entry}\nglobalThis.HealthMdDailyShadowHost.createControl()`);
  const bytes = Buffer.alloc(60 * 1024, 0);
  const control = JSON.stringify(['android-raw-preview-window-v1', bytes.length, bytes.length, 44 * 1024, 16 * 1024, bytes.length, null]);
  assert.ok(Buffer.byteLength(control) < 1024);
  const result = host.execute(control, bytes.toString('base64'));
  assert.ok(Buffer.byteLength(result) < 98304);
  assert.deepEqual(JSON.parse(result), { ok: true, result: [bytes.toString('base64url'), '', 0] });
  assert.equal(JSON.parse(host.execute(control, '')).error.code, 'automation_composer_draft_request_rejected');
  const plan = host.execute(control.replace('window-v1', 'window-v2'), bytes.toString('base64'));
  assert.ok(Buffer.byteLength(plan) < 64);
  assert.deepEqual(JSON.parse(plan), { ok: true, result: [bytes.length, 0, 0] });
});

test('binary preview plans select exact scalar boundaries and refuse noncontiguous repairs', () => {
  const route = 'android-raw-preview-window-v2';
  const run = (total, head, tail = null) => {
    const maximum = head.length + (tail?.length ?? 0);
    const chunk = Buffer.concat(tail === null ? [head] : [head, tail]).toString('base64');
    return JSON.parse(compareAutomationComposerDraft(
      JSON.stringify([route, total, maximum, head.length, tail?.length ?? 0, head.length, tail?.length ?? null]), chunk));
  };
  const utf8 = Buffer.from('🙂');
  for (let headCut = 1; headCut < utf8.length; headCut++) {
    for (let tailSkip = 1; tailSkip < utf8.length; tailSkip++) {
      const head = Buffer.concat([Buffer.from('A'), utf8.subarray(0, headCut)]);
      const tail = Buffer.concat([utf8.subarray(utf8.length - tailSkip), Buffer.from('B')]);
      const total = head.length + tail.length + 7;
      assert.deepEqual(run(total, head, tail), [1, tailSkip, total - 2]);
    }
  }
  assert.deepEqual(run(4, utf8), [4, 0, 0]);
  assert.deepEqual(run(2147483655, Buffer.from('A'), Buffer.from('B')), [1, 0, 2147483647]);
  assert.throws(() => run(2, Buffer.from([65, 0xf0])));
  assert.throws(() => run(5, Buffer.from([65, 0xff, 66]), Buffer.from('C')));
  assert.throws(() => run(4, Buffer.from([0xe0, 0x80]), Buffer.from('C')));
  assert.throws(() => run(6, Buffer.from('A'), Buffer.from([0x80, 0x80, 0x80, 0x80])));
});

test('preview windows validate their lengths and clamp native omitted-byte accounting', () => {
  const route = 'android-raw-preview-bytes';
  assert.deepEqual(compare([route, 2147483655, 2, 1, 1, [65], [66]]), ['A', 'B', 2147483647]);
  for (const request of [
    [route, 1, 2, 1, 1, [], null], [route, 1, 2, 1, 1, [65], []], [route, 3, 2, 1, 1, [65], []],
    [route, 3, 2, 1, 2, [65], [66, 67]], [route, 1, 2, 1, 1, [256], null],
    [route, 5000, 5000, 5000, 0, Array(5000).fill(65), null],
  ]) {
    assert.throws(() => compare(request));
  }
});

test('raw manifest status matches the native scope and report precedence', () => {
  for (const [name, request, expected] of rawManifestCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('raw manifest frames reject transient states, duplicate definitions and nonnumeric identities', () => {
  const route = 'android-raw-manifest-status';
  const inventory = [[0, [0]]];
  assert.deepEqual(compare([route, 'COMPLETE', false, [0], inventory, [[0, 'READ_ERROR']]]), ['PARTIAL']);
  for (const request of [
    [route, 'RUNNING', false, [0], inventory, []],
    [route, 'COMPLETE', false, ['metric-id'], inventory, []],
    [route, 'FAILED', false, [0], [[0, []], [0, [1]]], []],
    [route, 'COMPLETE', true, [], [], []],
    [route, 'COMPLETE', false, [0], inventory, [[0, 'arbitrary state']]],
  ]) {
    assert.throws(() => compare(request));
  }
});

test('raw report normalization matches the native duplicate and missing-report policies', () => {
  for (const [name, request, expected] of rawNormalizationCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('raw normalization keeps the more severe report and never clears a failed provider terminal status', () => {
  const tag = 'android-raw-report-normalization';
  const reports = [[0, 'READ_ERROR'], [0, 'EXPORTED'], [7, 'FEATURE_UNAVAILABLE']];
  const inventory = [[0, [0]], [1, [1]]];
  assert.deepEqual(compare([tag, 'FAILED', true, [0], inventory, reports]),
    ['FAILED', [[0, 'READ_ERROR'], [1, 'NOT_SELECTED']], 'FAILED']);
  assert.throws(() => compare([tag, 'COMPLETE', true, [0], inventory, Array(257).fill(reports[0])]));
  assert.throws(() => compare([tag, 'COMPLETE', true, [0], inventory, [[0, 'provider-private-payload']]]));
});

test('raw recovery issue codes and type ranks preserve native append order', () => {
  for (const [name, request, expected] of rawIssueCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('report byte transport preserves native cases and the full rank projection', () => {
  const route = 'android-raw-report-chunk-v1';
  const control = JSON.stringify([route]);
  const runBytes = bytes => JSON.parse(compareAutomationComposerDraft(control, bytes.toString('base64')));
  const run = value => runBytes(Buffer.from(JSON.stringify(value)));
  for (const [name, frame, expected] of [...rawManifestCases, ...rawIssueCases]) {
    assert.deepEqual(run(frame), expected, name);
  }
  const indices = Array.from({ length: 128 }, (_, index) => index);
  const metrics = Array.from({ length: 256 }, (_, index) => index);
  const definitions = indices.map(index => [index, Array.from({ length: 8 }, (_, offset) => (index * 8 + offset) % 256)]);
  const rows = indices.map(index => [index, 'HISTORY_PERMISSION_MISSING']);
  const normalization = ['android-raw-report-issues', 'COMPLETE', true, metrics, definitions, [...rows, ...rows], indices];
  const status = ['android-raw-manifest-status', 'COMPLETE', true, metrics, definitions, rows];
  assert.ok(Buffer.byteLength(JSON.stringify(normalization)) > 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(status)) > 1024);
  assert.deepEqual(run(normalization), compare(normalization));
  assert.deepEqual(run(status), ['PARTIAL']);
  assert.throws(() => runBytes(Buffer.alloc(16 * 1024 + 1, 32)));
  assert.throws(() => runBytes(Buffer.from([0xc0, 0xaf])));
  assert.throws(() => runBytes(Buffer.from('[')));
  assert.throws(() => run(['apply']));
  assert.throws(() => run(['android-raw-report-issues', ...normalization.slice(1, 5), [...rows, ...rows, rows[0]], indices]));
  assert.throws(() => compareAutomationComposerDraft(JSON.stringify([route, 0]), Buffer.from(JSON.stringify(status)).toString('base64')));
  assert.throws(() => compareAutomationComposerDraft(control, 'YR=='));
});

test('report selection returns the original source index and preserves first-on-tie precedence', () => {
  const select = frame => JSON.parse(compareAutomationComposerDraft('["android-raw-report-chunk-v1"]',
    Buffer.from(JSON.stringify(['android-raw-report-selection-v1', ...frame.slice(1)])).toString('base64')));
  for (const [name, frame, expected] of rawIssueCases) {
    assert.deepEqual(select(frame).slice(0, 4), expected, name);
  }
  const frame = ['android-raw-report-issues', 'COMPLETE', false, [], [[0, []], [1, []], [2, []]],
    [[0, 'EXPORTED'], [1, 'NOT_SELECTED'], [0, 'READ_ERROR'], [0, 'READ_ERROR']], []];
  const result = select(frame);
  assert.deepEqual(result.slice(0, 4), compare(frame));
  assert.deepEqual(result[1], [[0, 'READ_ERROR'], [1, 'READ_ERROR'], [2, 'READ_ERROR']]);
  assert.deepEqual(result[4], [2, 1, null]);
});

test('rank-only type scope captures only selected declarations and preserves inventory order', () => {
  const run = (selectedScope, selected, definitions) => JSON.parse(compareAutomationComposerDraft(
    '["android-raw-report-chunk-v1"]',
    Buffer.from(JSON.stringify(['android-raw-type-scope-v1', selectedScope, selected, definitions])).toString('base64'),
  ));
  const inventory = [[2, [4, 9]], [0, []], [1, [3, 4]]];
  assert.deepEqual(run(false, [], inventory), [[2, 0, 1]]);
  assert.deepEqual(run(true, [4, 6], inventory), [[2, 1]]);
  assert.deepEqual(run(true, [9], inventory), [[2]]);
  assert.deepEqual(run(true, [6], inventory), [[]]);
  assert.deepEqual(run(true, [], inventory), [[]]);
  for (const [selected, definitions] of [
    [[256], inventory], [['4'], inventory], [[4], [[2, [4]], [2, [9]]]], [[4], []],
    [[4], Array.from({ length: 9 }, (_, i) => [i, Array(128).fill(4)])],
  ]) assert.throws(() => run(true, selected, definitions));
});

test('existing typed issues suppress only the corresponding synthesized issue', () => {
  const tag = 'android-raw-report-issues';
  const frame = [tag, 'COMPLETE', false, [], [[0, []], [1, []]], [[1, 'READ_ERROR'], [0, 'READ_ERROR']]];
  assert.deepEqual(compare([...frame, []]).at(-1), [['type_status_issue_missing', 1], ['type_status_issue_missing', 0]]);
  assert.deepEqual(compare([...frame, [1]]).at(-1), [['type_status_issue_missing', 0]]);
  assert.throws(() => compare([...frame, [2]]));
  assert.throws(() => compare([...frame, ['identifier']]));
});

test('raw provider termination matches the native cancellation and terminal-state rules', () => {
  for (const [name, request, expected] of rawTerminationCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('raw stream comparison admits event kinds and bounded traces only', () => {
  const tag = 'android-raw-provider-termination';
  assert.deepEqual(compare([tag, ['PENDING', 'RUNNING', 'PARTIAL'], 'closed']), ['terminal', 'PARTIAL']);
  assert.deepEqual(compare([tag, ['COMPLETE'], 'failed']), ['terminal', 'FAILED']);
  assert.deepEqual(compare([tag, ['COMPLETE', 'item'], 'closed']), ['output-after-terminal', null]);
  assert.throws(() => compare([tag, ['raw-record-body'], 'closed']));
  assert.throws(() => compare([tag, Array(257).fill('item'), 'closed']));
  assert.throws(() => compare([tag, [], 'another-end']));
});

test('raw range admission matches native points and intervals across exact signed seconds', () => {
  for (const [name, request, expected] of rawAdmissionCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('raw range frames reject rounded timestamps, invalid nanoseconds and malformed records', () => {
  const tag = 'android-raw-range-admission';
  const lower = ['9007199254740993', 4];
  const upper = ['9007199254740994', 4];
  const frame = [tag, 'INSTANT', lower, upper, lower, null];
  assert.deepEqual(compare(frame), [true]);
  for (const [index, value] of [
    [2, [9007199254740994, 4]], [2, ['-0', 4]], [3, lower], [4, null],
    [4, ['9223372036854775808', 0]], [4, ['9007199254740993', 1000000000]], [5, upper],
  ]) {
    const invalid = [...frame];
    invalid[index] = value;
    assert.throws(() => compare(invalid));
  }
  assert.throws(() => compare([tag, 'OVERLAP', lower, upper, lower, null]));
});

test('raw manifest accounting matches native wire, report and issue counts', () => {
  for (const [name, request, expected] of rawAccountingCases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('binary accounting matches the immutable corpus and carries all 128 rows', () => {
  const control = JSON.stringify(['android-raw-manifest-accounting-ranks-v1']);
  const frame = ([, medical, definitions, records, issues]) => {
    const ranks = [medical, ...definitions, ...records.flat(), ...issues];
    const bytes = Buffer.alloc(3 + ranks.length * 2);
    bytes.set([definitions.length, records.length, issues.length]);
    ranks.forEach((rank, index) => bytes.writeUInt16LE(rank ?? 65535, 3 + index * 2));
    return bytes;
  };
  const run = bytes => JSON.parse(compareAutomationComposerDraft(control, bytes.toString('base64')));
  for (const [name, request, expected] of rawAccountingCases) {
    assert.deepEqual(run(frame(request)), expected, name);
  }
  const indexes = Array.from({ length: 128 }, (_, index) => index);
  const request = ['android-raw-manifest-accounting', 0, indexes.map(i => i + 1),
    indexes.map(i => [i + 129, i + 257, i + 385]), indexes.map(i => i + 513)];
  assert.ok(Buffer.byteLength(JSON.stringify(request)) > 1024);
  const maximum = frame(request);
  assert.equal(maximum.length, 1285);
  assert.deepEqual(run(maximum), compare(request));
  assert.throws(() => run(maximum.subarray(0, -1)));
  assert.throws(() => run(Buffer.concat([maximum, Buffer.alloc(2)])));
  const oversizedRows = Buffer.from(maximum);
  oversizedRows[0] = 129;
  assert.throws(() => run(oversizedRows));
  const invalidRank = Buffer.from(maximum);
  invalidRank.writeUInt16LE(641, maximum.length - 2);
  assert.throws(() => run(invalidRank));
  assert.throws(() => compareAutomationComposerDraft(control, maximum.toString('base64').replace(/=+$/, '')));
  assert.throws(() => compareAutomationComposerDraft(JSON.stringify([JSON.parse(control)[0], 0]), maximum.toString('base64')));
});

test('manifest accounting preserves endpoint precedence and omits undeclared per-type entries', () => {
  const tag = 'android-raw-manifest-accounting';
  const frame = [tag, 0, [0, 1], [[0, 1, 2], [0, null, 2]], [null, 1, 2]];
  assert.deepEqual(compare(frame), [2, 3, [[0, 2]], [[0, 1, 0], [1, 1, 1]]]);
  assert.throws(() => compare([tag, 0, [1, 1], [], []]));
  assert.throws(() => compare([tag, 0, [], [[0, 'provider-id', null]], []]));
  assert.throws(() => compare([tag, 0, [], [], Array(129).fill(null)]));
});
