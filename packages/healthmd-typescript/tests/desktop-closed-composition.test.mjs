import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_CLOSED_COMPOSITION_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { runDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/host.js')));
const { runClosedDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/closed-host.js')));
const digest = value => createHash('sha256').update(value).digest('hex');
const pins = {
  "desktop-query-discovery-rust-v1": "496ac76b1601a60b51770a6188d48534f74f2cc0aa03686db8e816647fe0627d",
  "desktop-help-rust-v1": "a2a7c158e0e3e176613a86099265fc6b0948d0aaa52bf97675dd76c8ca83521b",
  "desktop-direct-devices-rust-v1": "95b432b1941e7ea2f12f079abdf5afc8ac28fce8ac7814976dbaa46c548db895",
  "private-ios-v3-sleep-sessions-native-v1": "7bdebcbc89c7290edf8365749d3a8efc27a5b6bd021eb779a3d34dff6d4190a5",
  "private-ios-v3-workouts-native-v1": "29b581b504e6efe9af46741aed6eafcfd5548143eb57d5a256cdd4719b92fa46"
};
function fixture(name) {
  const raw = readFileSync(new URL('./fixtures/' + name + '.json', import.meta.url));
  assert.equal(digest(raw), pins[name]);
  return JSON.parse(raw);
}
async function invoke(entry, argv, capabilities = {}, isTTY = false) {
  let stdout = '', stderr = '';
  const exit = await entry(argv, {
    stdout: { isTTY, write(value) { stdout += value; } },
    stderr: { write(value) { stderr += value; } },
  }, capabilities);
  return { exit, stdout, stderr };
}
const entries = [runDesktopCli, runClosedDesktopCli];
const fallback = { exit: 2, stdout: '', stderr: 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n' };

test('both composition roots retain native offline output and never inspect native capabilities', async () => {
  let reads = 0;
  const poison = {};
  for (const key of ['pairedSources', 'unorderedPairedSources', 'periodComparison', 'sleepSessions', 'workouts']) {
    Object.defineProperty(poison, key, { get() { reads++; throw Error('native capability read'); } });
  }
  const queries = fixture('desktop-query-discovery-rust-v1');
  const help = fixture('desktop-help-rust-v1');
  for (const entry of entries) {
    for (const sample of queries.cases) assert.deepEqual(await invoke(entry, sample.argv, poison), {
      exit: sample.exit, stdout: Buffer.from(sample.stdout_base64, 'base64').toString('utf8'),
      stderr: Buffer.from(sample.stderr_base64, 'base64').toString('utf8'),
    });
    for (const sample of help.cases) assert.deepEqual(await invoke(entry, sample.argv, poison), {
      exit: sample.exit, stdout: sample.stdout_utf8, stderr: sample.stderr_utf8,
    });
    for (const argv of [['--json', 'mcp', 'schema'], ['--json', 'mcp', 'schema', '--data'], ['mcp', 'schema', '--help']]) {
      assert.deepEqual(await invoke(entry, argv, poison), await invoke(runDesktopCli, argv));
    }
  }
  assert.equal(reads, 0);
});

test('typed native paired-source successes and errors retain exact incumbent outputs in both roots', async () => {
  const source = fixture('desktop-direct-devices-rust-v1');
  for (const entry of entries) for (const sample of source.cases.filter(row => row.native_reply !== undefined)) {
    let calls = 0;
    const native = Object.freeze({ async loadOwnerBoundSources() { calls++; return sample.native_reply; } });
    assert.deepEqual(await invoke(entry, sample.argv, { pairedSources: native }), {
      exit: sample.exit, stdout: sample.stdout_utf8, stderr: sample.stderr_utf8,
    });
    assert.equal(calls, 1);
  }
});

test('pure statically selected sleep and workout projections retain native exact bytes and callback custody', async () => {
  for (const [name, key, tool, schema] of [
    ['private-ios-v3-sleep-sessions-native-v1', 'sleepSessions', 'healthmd_sleep_sessions', 'healthmd.native_validated_sleep_sessions_query'],
    ['private-ios-v3-workouts-native-v1', 'workouts', 'healthmd_workouts', 'healthmd.native_validated_workouts_query'],
  ]) for (const sample of fixture(name).cases) {
    const argv = ['--json', '--port', '0', '--device', '00000000-0000-4000-8000-00000000A002',
      'query', tool, '--arguments', sample.arguments_utf8, '--timeout', '5', '--wake-timeout', '0', '--no-wake'];
    for (const entry of entries) {
      let calls = 0;
      const native = Object.freeze({ schema, schemaVersion: 1, async queryValidatedPage(bytes) {
        calls++;
        assert.equal(this, native);
        assert.deepEqual(bytes, new Uint8Array(Buffer.from(sample.query_json_utf8)));
        return Object.freeze({ schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
          queryJsonUtf8: new Uint8Array(Buffer.from(sample.query_json_utf8)),
          responseJsonUtf8: new Uint8Array(Buffer.from(sample.response_json_utf8)) });
      } });
      assert.deepEqual(await invoke(entry, argv, { [key]: native }), {
        exit: sample.exit, stdout: sample.stdout_utf8, stderr: sample.stderr_utf8,
      });
      assert.equal(calls, 1);
      assert.deepEqual(await invoke(entry, argv), fallback);
      assert.deepEqual(await invoke(entry, argv, Object.create({ [key]: native })), fallback);
      let getter = 0;
      const guarded = { get [key]() { getter++; throw Error('native getter'); } };
      assert.deepEqual(await invoke(entry, argv, guarded), {
        exit: 1, stdout: '', stderr: key === 'sleepSessions'
          ? 'healthmd: private native sleep query unavailable\n' : 'healthmd: private native workout query unavailable\n',
      });
      assert.equal(getter, 0);
      const duplicate = await invoke(entry, [...argv, '--no-wake'], guarded);
      assert.equal(duplicate.exit, 2);
      assert.equal(duplicate.stderr, '');
      assert.equal(JSON.parse(duplicate.stdout).error_kind, 'argument_conflict');
      assert.deepEqual(await invoke(entry, argv, guarded, true), fallback);
      assert.equal(getter, 0);
      assert.equal(calls, 1);
    }
  }
});

test('portable entry keeps lazy imports; closed composition has no forbidden runtime-loading expression', () => {
  const source = name => readFileSync(resolve(dist, name), 'utf8');
  assert.match(source('desktop/host.js'), /import\(["']\.\/private-ios-v3-sleep-sessions\.js["']\)/);
  assert.match(source('desktop/host.js'), /import\(["']\.\/private-ios-v3-workouts\.js["']\)/);
  const forbidden = /\bimport\s*\(|\bimport\.meta|\beval\s*\(|\bnew\s+Function\b/;
  for (const name of ['desktop/closed-host.js', 'desktop/internal/desktop-cli-router.js',
    'desktop/private-ios-v3-sleep-sessions.js', 'desktop/private-ios-v3-workouts.js']) {
    assert.equal(forbidden.test(source(name)), false, name);
  }
  assert.ok(!source('desktop/closed-host.js').includes('./host.js'));
});
