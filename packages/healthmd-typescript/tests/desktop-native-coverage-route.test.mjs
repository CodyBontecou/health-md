import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';

const bytes = readFileSync(new URL('./fixtures/private-ios-v3-coverage-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  '67d0c6588aa6327ea1c16c5a83e9e19c37f61bb6934beb5c2a1717440d26bf79');
const sample = JSON.parse(bytes).cases[0];
const words = [
  '--json', '--port', '0', '--device', '00000000-0000-4000-8000-000000000002',
  'query', 'healthmd_coverage', '--arguments', sample.arguments_utf8,
  '--timeout', '5', '--wake-timeout', '0', '--no-wake',
];
const unavailable = 'healthmd: private native coverage query unavailable\n';
const bytesOf = value => new TextEncoder().encode(value);

function fixture(response = sample.response_json_utf8, terminal = false) {
  const stdout = [], stderr = [];
  let calls = 0;
  const capabilities = { coverage: Object.freeze({
    schema: 'healthmd.native_validated_coverage_query',
    schemaVersion: 1,
    async queryValidatedPage(request) {
      calls++;
      assert.deepEqual(request, bytesOf(sample.query_json_utf8));
      return { schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
        queryJsonUtf8: bytesOf(sample.query_json_utf8), responseJsonUtf8: bytesOf(response) };
    },
  }) };
  const output = {
    stdout: { write(value) { stdout.push(value); }, isTTY: terminal },
    stderr: { write(value) { stderr.push(value); } },
  };
  return { capabilities, output, stdout, stderr, calls: () => calls };
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} selects only the exact hosted native coverage bytes`, async () => {
    const selected = fixture();
    assert.equal(await run(words, selected.output, selected.capabilities), 0);
    assert.deepEqual([selected.stdout, selected.stderr], [[sample.stdout_utf8], []]);
    assert.equal(selected.calls(), 1);

    const malformed = fixture(JSON.stringify({ ...JSON.parse(sample.response_json_utf8), items: [{}] }));
    assert.equal(await run(words, malformed.output, malformed.capabilities), 1);
    assert.deepEqual([malformed.stdout, malformed.stderr], [[], [unavailable]]);
    assert.equal(malformed.calls(), 1);
  });

  test(`${run.name} coverage leaves unadmitted arguments and capability accessors closed`, async () => {
    for (const [argv, terminal, own, errorKind] of [
      [[...words, '--all-pages'], false, true, 'unknown_argument'],
      [words.map(value => value === '--no-wake' ? '--wake' : value), false, true, 'unknown_argument'],
      [words.map(value => value === sample.arguments_utf8 ? value + ' ' : value), false, true],
      [words, true, true],
      [words, false, false],
    ]) {
      const h = fixture(undefined, terminal);
      assert.equal(await run(argv, h.output, own ? h.capabilities : Object.create(h.capabilities)), 2);
      if (errorKind === undefined) {
        assert.deepEqual(h.stdout, []);
      } else {
        assert.deepEqual(h.stderr, []);
        assert.equal(JSON.parse(h.stdout.join('')).error_kind, errorKind);
      }
      assert.equal(h.calls(), 0);
    }
    const h = fixture();
    let getter = 0;
    assert.equal(await run(words, h.output, { get coverage() { getter++; return h.capabilities.coverage; } }), 1);
    assert.deepEqual([h.stdout, h.stderr], [[], [unavailable]]);
    assert.equal(getter, 0);
  });
}

const rejectionBytes = readFileSync(new URL('./fixtures/private-ios-v3-query-rejected-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(rejectionBytes).digest('hex'),
  'd7c5122acd67a8b8cbf4c3a3e8e24e2f53b134c298d2f9fb9ab0825bee0b69d8');
const rejectionCases = JSON.parse(rejectionBytes).cases;
assert.equal(rejectionCases.length, 2);

function rejectionCapability(source, calls, replyOverride = {}) {
  const { code, message, retryable } = JSON.parse(source.rejection_json_utf8);
  return Object.freeze({
    schema: 'healthmd.native_validated_coverage_rejection_query',
    schemaVersion: 1,
    async queryValidatedRejection(request) {
      calls.push(request);
      assert.deepEqual(request, bytesOf(source.query_json_utf8));
      return { schema: 'healthmd.native_validated_query_rejection', schemaVersion: 1,
        queryJsonUtf8: bytesOf(source.query_json_utf8), code, message, retryable, ...replyOverride };
    },
  });
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} emits the bound coverage refusal for the same argv as a successful empty page`, async () => {
    for (const source of rejectionCases) {
      assert.equal(source.arguments_utf8, sample.arguments_utf8);
      assert.equal(source.query_json_utf8, sample.query_json_utf8);
      const h = fixture();
      const calls = [];
      assert.equal(await run(words, h.output, { coverage: rejectionCapability(source, calls) }), 1);
      assert.deepEqual([h.stdout, h.stderr], [[source.stdout_utf8], []]);
      assert.equal(calls.length, 1);
      assert.equal(h.calls(), 0);
    }
  });

  test(`${run.name} denies crossed coverage roles and ambiguous bindings before dispatch`, async () => {
    const calls = [], source = rejectionCases[0], raw = rejectionCapability(source, calls);
    let getterReads = 0;
    const variants = [
      { coverage: Object.freeze({ ...raw, queryValidatedPage: raw.queryValidatedRejection }) },
      { coverage: Object.freeze({ ...raw, future: true }) },
      { coverage: Object.freeze({ ...raw, [Symbol('extra')]: true }) },
      { coverage: Object.freeze({ ...raw, schema: 'healthmd.native_validated_coverage_query' }) },
      { coverage: Object.freeze({ ...raw, schemaVersion: 2 }) },
      { coverage: Object.freeze({ ...raw, get schema() { getterReads++; return raw.schema; } }) },
      { coverage: Object.freeze({ ...raw, get queryValidatedRejection() { getterReads++; return raw.queryValidatedRejection; } }) },
      Object.defineProperty({}, 'coverage', { get() { getterReads++; return raw; } }),
    ];
    for (const capabilities of variants) {
      const h = fixture();
      assert.equal(await run(words, h.output, capabilities), 1);
      assert.deepEqual([h.stdout, h.stderr], [[], [unavailable]]);
    }
    for (const [argv, terminal, capabilities, errorKind] of [
      [words, false, Object.create({ coverage: raw })],
      [words, true, { coverage: raw }],
      [[...words, '--all-pages'], false, { coverage: raw }, 'unknown_argument'],
      [words.map(word => word === source.arguments_utf8 ? word + ' ' : word), false, { coverage: raw }],
    ]) {
      const h = fixture(undefined, terminal);
      assert.equal(await run(argv, h.output, capabilities), 2);
      if (errorKind === undefined) {
        assert.deepEqual(h.stdout, []);
      } else {
        assert.deepEqual(h.stderr, []);
        assert.equal(JSON.parse(h.stdout.join('')).error_kind, errorKind);
      }
    }
    assert.deepEqual(calls, []);
    assert.equal(getterReads, 0);
  });

  test(`${run.name} withholds malformed native refusal without another dispatch`, async () => {
    const cases = [
      { queryJsonUtf8: bytesOf('{}') },
      { code: 'wrong' },
      { retryable: false },
      { schema: 'healthmd.native_validated_query_page', responseJsonUtf8: bytesOf(sample.response_json_utf8) },
    ];
    for (const reply of cases) {
      const h = fixture(), calls = [];
      assert.equal(await run(words, h.output, { coverage: rejectionCapability(rejectionCases[0], calls, reply) }), 1);
      assert.deepEqual([h.stdout, h.stderr], [[], [unavailable]]);
      assert.equal(calls.length, 1);
      assert.equal(h.calls(), 0);
    }
  });
}
