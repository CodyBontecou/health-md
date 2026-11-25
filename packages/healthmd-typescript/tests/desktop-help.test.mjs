import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_DESKTOP_HELP_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { runDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/host.js')));
const { offlineHelpText } = await import(pathToFileURL(resolve(dist, 'desktop/offline-help.js')));
const raw = readFileSync(new URL('./fixtures/desktop-help-rust-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),
  'a2a7c158e0e3e176613a86099265fc6b0948d0aaa52bf97675dd76c8ca83521b');
const fixture = JSON.parse(raw);
assert.equal(fixture.cases.length, 4);
const usage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';
async function run(argv, capabilities = {}, isTTY = false, presentation) {
  let stdout = '', stderr = '';
  const exit = await runDesktopCli(argv, {
    stdout: { isTTY, write(part) { stdout += part; } },
    stderr: { write(part) { stderr += part; } },
    presentation,
  }, capabilities);
  return { stdout, stderr, exit };
}

test('native root and query help stay plain in pipes and terminals before native authority access', async () => {
  let reads = 0;
  const capabilities = {};
  for (const key of ['pairedSources', 'unorderedPairedSources']) {
    Object.defineProperty(capabilities, key, { get() { reads += 1; throw Error('Native authority must remain unopened'); } });
  }
  for (const entry of fixture.cases) {
    for (let repeat = 0; repeat < 2; repeat += 1) {
      assert.equal(offlineHelpText(entry.argv), entry.stdout_utf8);
      const result = await run(entry.argv, capabilities);
      assert.deepEqual(result, { stdout: entry.stdout_utf8, stderr: entry.stderr_utf8, exit: entry.exit });
      assert.equal(Buffer.byteLength(result.stdout), entry.stdout_bytes);
      assert.equal(createHash('sha256').update(result.stdout).digest('hex'), entry.stdout_sha256);
      assert.ok(!result.stdout.startsWith('{'), '--json help must remain native plain text');
    }
  }
  assert.equal(reads, 0);
  for (const entry of fixture.cases) {
    assert.deepEqual(await run(entry.argv, capabilities, true, { columns: '40', color: true }),
      { stdout: entry.stdout_utf8, stderr: '', exit: 0 });
  }
  assert.equal(reads, 0);
});

test('offline MCP schema help and its parser precedence match native pipes and terminals', async () => {
  const schemaRaw = readFileSync(new URL('./fixtures/desktop-schema-help-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(schemaRaw).digest('hex'),
    '721435c2c4b9a44c12ea5c4e9f6846133019a192ae026cd2cb53f866faaa7887');
  const schema = JSON.parse(schemaRaw);
  const capabilities = {};
  for (const key of ['pairedSources', 'unorderedPairedSources', 'periodComparison', 'sleepSessions', 'workouts']) {
    Object.defineProperty(capabilities, key, { get() { throw Error('Offline schema must not access native authority'); } });
  }
  assert.equal(schema.cases.length, 13);
  for (const entry of schema.cases) {
    const label = JSON.stringify(entry.argv);
    const { stdout, stderr, exit } = await run(entry.argv, capabilities, entry.terminal, {
      columns: entry.environment.COLUMNS,
      color: entry.terminal && entry.environment.NO_COLOR === undefined,
    });
    assert.equal(exit, entry.exit, label);
    assert.equal(Buffer.byteLength(stdout), entry.stdout_bytes, label);
    assert.equal(createHash('sha256').update(stdout).digest('hex'), entry.stdout_sha256, label);
    assert.equal(stderr, '', label);
    if (exit === 0) assert.equal(stdout, schema.stdout_utf8, label);
  }
});

test('unqualified help variants and neighboring execution keep the existing preview fallback', async () => {
  for (const argv of [
    [], ['--version'], ['--json', '--json', '--help'],
    ['status'], ['--json', 'direct', 'devices'], ['--json', 'mcp', 'serve'],
    ['--json', 'query', 'healthmd_metric_chart', '--arguments', '{"dates":{"type":"all_available"},"metrics":{"type":"all_available"}}'],
  ]) {
    assert.equal(offlineHelpText(argv), undefined);
    assert.deepEqual(await run(argv), { stdout: '', stderr: usage, exit: 2 });
  }
});

test('parsed root and query help respect native precedence before querying the bound source', async () => {
  const root = fixture.cases.find(entry => entry.argv.join(' ') === '--help');
  const reference = fixture.cases.find(entry => entry.argv.join(' ') === 'query --help');
  assert.ok(root && reference);
  const shortRaw = readFileSync(new URL('./fixtures/desktop-root-short-help-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(shortRaw).digest('hex'), '7c34c300d807b4dbd0d4a3a0be9a7676f3136fac34ef12f8a030836be18a1720');
  const short = JSON.parse(shortRaw);
  const capabilities = new Proxy({}, {
    getOwnPropertyDescriptor() { assert.fail('offline help inspected a native capability'); },
  });
  const groups = [
    [root, [['help'], ['--help', '--json'], ['--human', '--help'], ['--help', 'query', 'junk'],
      ['--port', 'query', 'help']]],
    [short, [['-h']]],
    [reference, [['query', '-h'], ['query', '-hfalse'], ['help', 'query'], ['query', '--json', '--help'],
      ['query', '--help', '--arguments', '{}'], ['--json', 'query', '--help', '--arguments', '{}'],
      ['--port', 'invalid', 'query', '--help'], ['query', '--json', '--human', '--help']]],
  ];
  for (const [entry, forms] of groups) {
    for (const argv of forms) {
      const expected = { stdout: entry.stdout_utf8, stderr: '', exit: 0 };
      assert.deepEqual(await run(argv, capabilities), expected, JSON.stringify(argv));
      assert.deepEqual(await run(argv, capabilities, true, { columns: '40', color: true }), expected, JSON.stringify(argv));
    }
  }
  const trailing = await run(['query', '--', '--help'], capabilities);
  assert.deepEqual(trailing, await run(['query'], capabilities));
  const pending = await run(['query', '--arguments', '--help', 'junk'], capabilities);
  assert.equal(pending.exit, 2);
  assert.equal(JSON.parse(pending.stdout).error_kind, 'invalid_value');
});

test('existing incomplete query and Agent Data schema bytes stay unchanged', async () => {
  const queriesRaw = readFileSync(new URL('./fixtures/desktop-query-discovery-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(queriesRaw).digest('hex'),
    '496ac76b1601a60b51770a6188d48534f74f2cc0aa03686db8e816647fe0627d');
  const dataRaw = readFileSync(new URL('./fixtures/desktop-data-schema-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(dataRaw).digest('hex'),
    '2356f705bcaf30f1673a02046d0d2867272e1ab13dc6c6a1a5b3e404fa223ed0');
  const query = JSON.parse(queriesRaw).cases.find(entry => entry.case_id === 'catalog');
  const schema = JSON.parse(dataRaw).cases.find(entry => entry.case === '00-data-catalog');
  for (const entry of [query, schema]) {
    assert.ok(entry);
    assert.equal(offlineHelpText(entry.argv), undefined);
    const actual = await run(entry.argv);
    assert.equal(actual.exit, entry.exit ?? entry.exit_status);
    assert.equal(actual.stdout, Buffer.from(entry.stdout_base64, 'base64').toString());
    assert.equal(actual.stderr, Buffer.from(entry.stderr_base64, 'base64').toString());
  }
});
