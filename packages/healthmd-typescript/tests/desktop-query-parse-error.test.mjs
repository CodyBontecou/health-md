import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_QUERY_PARSE_ERROR_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { runDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/host.js')));
const { runClosedDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/closed-host.js')));
const { presentationForEnvironment } = await import(pathToFileURL(resolve(dist, 'desktop/internal/structured-presentation.js')));
const { parseOfflineQuery } = await import(pathToFileURL(resolve(dist, 'desktop/query-parse-error.js')));
function offlineQueryParseFailure(argv) {
  const parsed = parseOfflineQuery(argv);
  return parsed?.kind === 'error' ? parsed.document : undefined;
}
const raw = readFileSync(new URL('./fixtures/desktop-query-missing-value-rust-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),
  'b1b13453f5e6354bd4264ae687abb1f6a75bb24178a5f21356fb9a35a628a63c');
const fixture = JSON.parse(raw);
const entry = fixture.cases.find(value => value.case_id === 'query-missing-arguments-value');
assert.ok(entry);
const usage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';
async function run(argv, capabilities = {}, isTTY = false, env = {}, host = runDesktopCli) {
  let stdout = '', stderr = '';
  const exit = await host(argv, {
    stdout: { isTTY, write(part) { stdout += part; } },
    stderr: { write(part) { stderr += part; } },
    presentation: presentationForEnvironment(env, isTTY),
  }, capabilities);
  return { stdout, stderr, exit };
}

test('exact captured missing-value form returns the ordinary Rust failure before authority', async () => {
  let reads = 0;
  const capabilities = {};
  for (const name of ['pairedSources', 'unorderedPairedSources']) {
    Object.defineProperty(capabilities, name, { get() { reads += 1; throw Error('No native authority for parser failure'); } });
  }
  for (let repeat = 0; repeat < 2; repeat += 1) {
    const actual = await run(entry.argv, capabilities);
    assert.deepEqual(actual, { stdout: entry.stdout_utf8, stderr: entry.stderr_utf8, exit: entry.exit });
    assert.equal(Buffer.byteLength(actual.stdout), entry.stdout_bytes);
    assert.equal(createHash('sha256').update(actual.stdout).digest('hex'), entry.stdout_sha256);
    const document = JSON.parse(actual.stdout);
    assert.equal(document.error_kind, 'invalid_value');
    assert.equal(document.request_sent, false);
    assert.deepEqual(document.available_commands, document.guidance.available_operations);
    assert.equal(document.available_commands.length, 12);
  }
  assert.equal(reads, 0);
});

test('the frozen query unknown-flag capture matches and the root control stays outside query', async () => {
  const query = fixture.cases.find(value => value.case_id === 'query-unknown-flag');
  const root = fixture.cases.find(value => value.case_id === 'root-unknown-flag');
  assert.deepEqual(await run(query.argv), { stdout: query.stdout_utf8, stderr: query.stderr_utf8, exit: query.exit });
  assert.equal(offlineQueryParseFailure(root.argv), undefined);
  assert.deepEqual(await run(root.argv), { stdout: '', stderr: usage, exit: 2 });
});

test('piped query failures accept the default and command-local JSON selectors', async () => {
  const expected = { stdout: entry.stdout_utf8, stderr: entry.stderr_utf8, exit: entry.exit };
  for (const argv of [['query', '--arguments'], ['query', '--json', '--arguments'],
    ['query', '--human', '--json', '--arguments']]) {
    assert.deepEqual(await run(argv), expected);
  }
});

test('both hosts match native query failures for human and terminal output', async () => {
  const bytes = readFileSync(new URL('./fixtures/desktop-query-parser-presentation-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'e5730036a844fcf08b7c271a5f3a3665b75f420a38f6321033c05fc6f7757062');
  const { cases } = JSON.parse(bytes);
  const capabilities = new Proxy({}, {
    get() { throw Error('Parser failure accessed native authority'); },
    getOwnPropertyDescriptor() { throw Error('Parser failure inspected native authority'); },
  });
  for (const host of [runDesktopCli, runClosedDesktopCli]) {
    for (const item of cases) {
      const actual = await run(item.argv, capabilities, item.tty, item.env, host);
      assert.equal(actual.exit, item.exit, item.id);
      assert.equal(actual.stderr, '', item.id);
      assert.equal(Buffer.byteLength(actual.stdout), item.stdout_bytes, item.id);
      assert.equal(createHash('sha256').update(actual.stdout).digest('hex'), item.stdout_sha256, item.id);
    }
  }
});

test('both hosts match native query discovery and errors with global options on either side', async () => {
  const bytes = readFileSync(new URL('./fixtures/desktop-query-global-options-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'c20633f81f9a31164b59fca951d911c4f62d6faa8dfb0e086a66a211731cd0e6');
  const { cases } = JSON.parse(bytes);
  const capabilities = new Proxy({}, {
    get() { throw Error('Offline query accessed native authority'); },
    getOwnPropertyDescriptor() { throw Error('Offline query inspected native authority'); },
  });
  for (const host of [runDesktopCli, runClosedDesktopCli]) {
    for (const item of cases) {
      const actual = await run(item.argv, capabilities, false, { COLUMNS: '51', NO_COLOR: '1' }, host);
      const label = JSON.stringify(item.argv);
      assert.equal(actual.exit, item.exit, label);
      assert.equal(actual.stderr, '', label);
      assert.equal(Buffer.byteLength(actual.stdout), item.stdout_bytes, label);
      assert.equal(createHash('sha256').update(actual.stdout).digest('hex'), item.stdout_sha256, label);
    }
  }
});

test('complete query refusals match Rust without contacting native capabilities', async () => {
  const bytes = readFileSync(new URL('./fixtures/desktop-query-invocations-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    '07c050710fe1e9c665229b743c4e97afffd599321f50a128eb9071e67afa63a5');
  const { cases } = JSON.parse(bytes);
  const capabilities = new Proxy({}, {
    get() { throw Error('Refused query accessed native authority'); },
    getOwnPropertyDescriptor() { throw Error('Refused query inspected native authority'); },
  });
  for (const host of [runDesktopCli, runClosedDesktopCli]) {
    for (const item of cases) {
      const actual = await run(item.argv, capabilities, item.tty, item.env, host);
      assert.equal(actual.exit, item.exit, item.id);
      assert.equal(actual.stderr, '', item.id);
      assert.equal(Buffer.byteLength(actual.stdout), item.stdout_bytes, item.id);
      assert.equal(createHash('sha256').update(actual.stdout).digest('hex'), item.stdout_sha256, item.id);
    }
  }
});

test('query parser preserves native validation precedence and operation guidance', async () => {
  const operation = 'healthmd_sleep_sessions';
  for (const [args, kind, guidance] of [
    [[operation, '--arguments'], 'invalid_value', operation],
    [['--unrecognized', operation], 'unknown_argument', operation],
    [['--arguments', operation, '--unrecognized'], 'unknown_argument', operation],
    [['--timeout', 'x', '--unrecognized'], 'unknown_argument'],
    [['--timeout=x', '--unrecognized'], 'value_validation'],
    [['--timeout', 'x', '--help'], 'value_validation'],
    [['--timeout', 'x', '--help='], 'too_many_values'],
    [['--timeout', '1', '--timeout'], 'invalid_value'],
    [['--timeout', '1', '--timeout=bad'], 'argument_conflict'],
    [['--port=65536'], 'value_validation'],
    [['--wake-timeout=18446744073709551616'], 'value_validation'],
    [['--transport=invalid'], 'invalid_value'],
    [['--device=invalid'], 'value_validation'],
    [['--no-wake=true'], 'too_many_values'],
    [['--json', '--human'], 'argument_conflict'],
    [['--', operation, 'extra'], 'unknown_argument', operation],
  ]) {
    const actual = await run(['--json', 'query', ...args]);
    assert.equal(actual.exit, 2);
    assert.equal(actual.stderr, '');
    const failure = JSON.parse(actual.stdout);
    assert.equal(failure.error_kind, kind);
    assert.equal(failure.request_sent, false);
    assert.equal(failure.guidance.command, guidance ? `healthmd query ${guidance}` : 'healthmd query');
  }
});

test('the parser leaves well-formed and out-of-scope arguments to their existing handlers', async () => {
  for (const argv of [
    ['--json', 'query', 'healthmd_sleep_sessions', '--arguments', '{"dates":{"type":"all_available"}}'],
    ['--json', 'mcp', 'serve'], ['--json', 'direct', 'devices'],
  ]) {
    assert.equal(offlineQueryParseFailure(argv), undefined);
    assert.deepEqual(await run(argv), { stdout: '', stderr: usage, exit: 2 });
  }
  for (const args of [['--timeout=+0001'], ['--port', '0'], ['--device', '0'.repeat(32)], ['--transport', 'nearby'],
    ['--wake-timeout=18446744073709551615'], ['--help'], ['-hz'], ['--', '--unrecognized']]) {
    assert.equal(offlineQueryParseFailure(['--json', 'query', ...args]), undefined);
  }
});

test('piped and terminal help, incomplete query and data schema match native bytes', async () => {
  const helpRaw = readFileSync(new URL('./fixtures/desktop-help-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(helpRaw).digest('hex'),
    'a2a7c158e0e3e176613a86099265fc6b0948d0aaa52bf97675dd76c8ca83521b');
  for (const help of JSON.parse(helpRaw).cases) {
    assert.equal(offlineQueryParseFailure(help.argv), undefined);
    assert.deepEqual(await run(help.argv), { stdout: help.stdout_utf8, stderr: help.stderr_utf8, exit: help.exit });
    assert.deepEqual(await run(help.argv, {}, true), { stdout: help.stdout_utf8, stderr: help.stderr_utf8, exit: help.exit });
  }
  const queryRaw = readFileSync(new URL('./fixtures/desktop-query-discovery-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(queryRaw).digest('hex'),
    '496ac76b1601a60b51770a6188d48534f74f2cc0aa03686db8e816647fe0627d');
  const dataRaw = readFileSync(new URL('./fixtures/desktop-data-schema-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(dataRaw).digest('hex'),
    '2356f705bcaf30f1673a02046d0d2867272e1ab13dc6c6a1a5b3e404fa223ed0');
  const query = JSON.parse(queryRaw).cases.find(value => value.case_id === 'catalog');
  const data = JSON.parse(dataRaw).cases.find(value => value.case === '00-data-catalog');
  for (const sample of [query, data]) {
    assert.ok(sample);
    assert.equal(offlineQueryParseFailure(sample.argv), undefined);
    const actual = await run(sample.argv);
    assert.equal(actual.stdout, Buffer.from(sample.stdout_base64, 'base64').toString());
    assert.equal(actual.stderr, Buffer.from(sample.stderr_base64, 'base64').toString());
    assert.equal(actual.exit, sample.exit ?? sample.exit_status);
  }
});
