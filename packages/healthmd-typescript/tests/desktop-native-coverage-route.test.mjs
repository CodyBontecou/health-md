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
    for (const [argv, terminal, own] of [
      [[...words, '--all-pages'], false, true],
      [words.map(value => value === '--no-wake' ? '--wake' : value), false, true],
      [words.map(value => value === sample.arguments_utf8 ? value + ' ' : value), false, true],
      [words, true, true],
      [words, false, false],
    ]) {
      const h = fixture(undefined, terminal);
      assert.equal(await run(argv, h.output, own ? h.capabilities : Object.create(h.capabilities)), 2);
      assert.deepEqual(h.stdout, []);
      assert.equal(h.calls(), 0);
    }
    const h = fixture();
    let getter = 0;
    assert.equal(await run(words, h.output, { get coverage() { getter++; return h.capabilities.coverage; } }), 1);
    assert.deepEqual([h.stdout, h.stderr], [[], [unavailable]]);
    assert.equal(getter, 0);
  });
}
