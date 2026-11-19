import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_QUERY_PARSE_ERROR_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { runDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/host.js')));
const { offlineQueryParseFailure } = await import(pathToFileURL(resolve(dist, 'desktop/query-parse-error.js')));
const raw = readFileSync(new URL('./fixtures/desktop-query-missing-value-rust-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),
  'b1b13453f5e6354bd4264ae687abb1f6a75bb24178a5f21356fb9a35a628a63c');
const fixture = JSON.parse(raw);
const entry = fixture.cases.find(value => value.case_id === 'query-missing-arguments-value');
assert.ok(entry);
const usage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';
async function run(argv, capabilities = {}, isTTY = false) {
  let stdout = '', stderr = '';
  const exit = await runDesktopCli(argv, {
    stdout: { isTTY, write(part) { stdout += part; } },
    stderr: { write(part) { stderr += part; } },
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

test('two native unknown-flag captures remain unadmitted preview fallback controls', async () => {
  const controls = fixture.cases.filter(value => value.case_id !== entry.case_id);
  assert.equal(controls.length, 2);
  for (const control of controls) {
    // Native errors are provenance/control observations, not new preview expected outputs.
    assert.equal(control.observed_error_kind, 'unknown_argument');
    assert.equal(offlineQueryParseFailure(control.argv), undefined);
    assert.deepEqual(await run(control.argv), { stdout: '', stderr: usage, exit: 2 });
  }
  for (const argv of [
    ['query', '--arguments'], ['query', '--json', '--arguments'], ['--json', 'query', '--arguments', '{}'],
    ['--json', 'query', 'healthmd_sleep_sessions', '--arguments'], ['--json', '--json', 'query', '--arguments'],
    ['--json', 'query', '--arguments='], ['--json', 'mcp', 'serve'], ['--json', 'direct', 'devices'],
  ]) {
    assert.equal(offlineQueryParseFailure(argv), undefined);
    assert.deepEqual(await run(argv), { stdout: '', stderr: usage, exit: 2 });
  }
  assert.deepEqual(await run(entry.argv, {}, true), { stdout: '', stderr: usage, exit: 2 }, 'Unqualified TTY path unchanged');
});

test('prior piped help and TTY fallback, incomplete query and data schema stay exact', async () => {
  const helpRaw = readFileSync(new URL('./fixtures/desktop-help-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(helpRaw).digest('hex'),
    'a2a7c158e0e3e176613a86099265fc6b0948d0aaa52bf97675dd76c8ca83521b');
  for (const help of JSON.parse(helpRaw).cases) {
    assert.equal(offlineQueryParseFailure(help.argv), undefined);
    assert.deepEqual(await run(help.argv), { stdout: help.stdout_utf8, stderr: help.stderr_utf8, exit: help.exit });
    assert.deepEqual(await run(help.argv, {}, true), { stdout: '', stderr: usage, exit: 2 });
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
