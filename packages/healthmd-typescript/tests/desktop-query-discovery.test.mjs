import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const { runDesktopCli } = await import(new URL('../dist/desktop/host.js', import.meta.url));
const { runClosedDesktopCli } = await import(new URL('../dist/desktop/closed-host.js', import.meta.url));
const frozenBytes = readFileSync(new URL('./fixtures/desktop-query-discovery-rust-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(frozenBytes).digest('hex'), '496ac76b1601a60b51770a6188d48534f74f2cc0aa03686db8e816647fe0627d');
const frozen = JSON.parse(frozenBytes);
assert.equal(frozen.cases.length, 15);
const usage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';

test('ordinary and closed hosts render exact native query guidance across output modes', async () => {
  const raw = readFileSync(new URL('./fixtures/desktop-query-presentation-rust-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), 'd3e642e8971c567ad32a5d59f29b6ffcbb339f8c98be313cf1f3ba322802cbc4');
  const fixture = JSON.parse(raw);
  assert.equal(fixture.cases.length, 34);
  let capabilityReads = 0;
  const capabilities = new Proxy({}, {
    get() { capabilityReads += 1; throw new Error('query discovery accessed a capability'); },
    getOwnPropertyDescriptor() { capabilityReads += 1; throw new Error('query discovery inspected a capability'); },
  });
  for (const entry of fixture.cases) {
    for (const host of [runDesktopCli, runClosedDesktopCli]) {
      let stdout = '', stderr = '';
      const status = await host(entry.argv, {
        stdout: { isTTY: entry.tty, write(value) { stdout += value; } },
        stderr: { write(value) { stderr += value; } },
        presentation: { columns: entry.columns, color: entry.color },
      }, capabilities);
      assert.equal(status, entry.exit, entry.case_id);
      assert.equal(stderr, '', entry.case_id);
      assert.equal(Buffer.byteLength(stdout), entry.stdout_length, entry.case_id);
      assert.equal(createHash('sha256').update(stdout).digest('hex'), entry.stdout_sha256, entry.case_id);
    }
  }
  assert.equal(capabilityReads, 0);
});

function run(command, args, cwd, env) {
  const result = spawnSync(command, args, { cwd, env, input: Buffer.alloc(0), timeout: 30_000 });
  assert.equal(result.signal, null);
  assert.equal(result.error, undefined);
  return result;
}

function exact(result, entry) {
  const stdout = Buffer.from(entry.stdout_base64, 'base64');
  assert.equal(stdout.length, entry.stdout_length);
  assert.equal(createHash('sha256').update(stdout).digest('hex'), entry.stdout_sha256);
  assert.equal(result.status, entry.exit, `${entry.case_id} exit`);
  assert.deepEqual(result.stdout, stdout, `${entry.case_id} whole stdout`);
  assert.deepEqual(result.stderr, Buffer.from(entry.stderr_base64, 'base64'), `${entry.case_id} whole stderr`);
}

test('sealed offline query bootstrap uses the pinned runtime and reproduces the native catalog', () => {
  const asset = readFileSync(new URL('../build/desktop-host/offline-query-catalog-shadow.cjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--permission', '--input-type=commonjs', '-'], {
    input: asset, env: {}, timeout: 10_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  if (process.versions.node === '24.3.0') {
    exact(result, frozen.cases.find(entry => entry.case_id === 'catalog'));
  } else {
    assert.equal(result.status, 1);
    assert.equal(result.stdout.length, 0);
  }
});

test('query guidance precedes native capability access, with exact fallback and no execution', async () => {
  let nativeReads = 0;
  const capabilities = {};
  for (const key of ['pairedSources', 'unorderedPairedSources']) {
    Object.defineProperty(capabilities, key, { get() { nativeReads += 1; throw Error('native authority must remain untouched'); } });
  }
  for (const entry of frozen.cases) {
    let stdout = '', stderr = '';
    const status = await runDesktopCli(entry.argv, {
      stdout: { write(value) { stdout += value; } },
      stderr: { write(value) { stderr += value; } },
    }, capabilities);
    exact({ status, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) }, entry);
  }
  assert.equal(nativeReads, 0);
  for (const argv of [
    ['--json', 'query', 'healthmd_sleep_sessions', '--arguments', '{"dates":{"type":"all_available"}}'],
  ]) {
    let stdout = '', stderr = '';
    const status = await runDesktopCli(argv, {
      stdout: { write(value) { stdout += value; } },
      stderr: { write(value) { stderr += value; } },
    });
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.equal(stderr, usage, 'Existing unsupported preview execution stays unchanged');
  }
});

test('ordinary installed preview query route equals all actual public Rust bytes twice', () => {
  const owned = mkdtempSync(path.join(tmpdir(), 'healthmd-query-discovery-'));
  try {
    const env = { ...process.env, NO_COLOR: '1', TERM: 'dumb' };
    const packed = run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', owned], packageRoot, env);
    assert.equal(packed.status, 0, packed.stderr.toString());
    const archive = path.join(owned, JSON.parse(packed.stdout.toString())[0].filename);
    const install = path.join(owned, 'installed');
    const installed = run('npm', ['install', '--prefix', install, '--offline', '--ignore-scripts', '--no-package-lock', '--no-audit', '--no-fund', archive], owned, env);
    assert.equal(installed.status, 0, installed.stderr.toString());
    const executable = path.join(install, 'node_modules/.bin/healthmd-js-preview');
    assert.ok(existsSync(executable));
    const runtimePath = [path.dirname(process.execPath), env.PATH].join(path.delimiter);
    for (const replay of [1, 2]) {
      for (const entry of frozen.cases) {
        const state = path.join(owned, `never-created-state-${replay}-${entry.case_id}`);
        const invocationEnv = { ...env, HEALTHMD_CLI_DATA_DIR: state };
        assert.equal(existsSync(state), false);
        exact(run(executable, entry.argv, owned, { ...invocationEnv, PATH: runtimePath }), entry);
        assert.equal(existsSync(state), false);
      }
    }
  } finally {
    // Only this test's regenerable install/tarball is removed; immutable oracle remains tracked.
    rmSync(owned, { recursive: true, force: true });
  }
});
