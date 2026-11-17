import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';

const bytes = readFileSync(new URL('./fixtures/native-raw-multi-source-cli-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'), '4aaf3710c727889723e08e97cc6c27bf3664c44ecac0f04d52dedd6e437c9046');
const cases = JSON.parse(bytes).cases;

function streams() {
  const result = { stdout: '', stderr: '' };
  return { result, output: {
    stdout: { write(value) { result.stdout += value; } },
    stderr: { write(value) { result.stderr += value; } },
  } };
}

test('unordered native metadata reaches the shared CLI handler with exact nine native result transcripts', async () => {
  for (const entry of cases) {
    let calls = 0;
    const port = { async loadOwnerBoundUnorderedSources() { calls++; return structuredClone(entry.native_reply); } };
    const { result, output } = streams();
    const code = await runDesktopCli(entry.argv, output, { unorderedPairedSources: port });
    assert.equal(code, entry.exit, entry.case_id);
    assert.equal(result.stdout, entry.stdout_utf8, entry.case_id);
    assert.equal(result.stderr, entry.stderr_utf8, entry.case_id);
    assert.equal(calls, 1);
  }
});

test('ambiguous capability owners fail closed before either native read; offline catalog stays independent', async () => {
  let calls = 0;
  const capabilities = {
    pairedSources: { async loadOwnerBoundSources() { calls++; throw Error('not authorized'); } },
    unorderedPairedSources: { async loadOwnerBoundUnorderedSources() { calls++; throw Error('not authorized'); } },
  };
  const { result, output } = streams();
  assert.equal(await runDesktopCli(['--json', 'direct', 'devices'], output, capabilities), 1);
  assert.equal(JSON.parse(result.stdout).error, 'direct_storage_unavailable');
  assert.equal(result.stderr, '');
  assert.equal(calls, 0);
  const offline = streams();
  assert.equal(await runDesktopCli(['--json', 'mcp', 'schema'], offline.output, capabilities), 0);
  assert.equal(JSON.parse(offline.result.stdout).schema, 'healthmd.mcp_tool_catalog');
  assert.equal(calls, 0);
});

test('unordered capability is not opened for argument rejections', async () => {
  let calls = 0;
  const { result, output } = streams();
  const capabilities = { unorderedPairedSources: { async loadOwnerBoundUnorderedSources() { calls++; throw Error('not authorized'); } } };
  assert.equal(await runDesktopCli(['--json', 'direct', 'devices', '--eval=untrusted'], output, capabilities), 2);
  assert.equal(JSON.parse(result.stdout).error_kind, 'unknown_argument');
  assert.equal(calls, 0);
});
