import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = realpathSync(process.env.HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE ??
  fileURLToPath(new URL('..', import.meta.url)));
const dist = join(root, 'dist');
const runner = join(dist, 'desktop/internal/private-direct-v2-runner.mjs');
const failure = 'Private Direct v2 desktop runner unavailable.\n';
const id = '11111111-2222-4333-8444-555555555555';
const request = {
  created_at: '2026-07-24T10:11:12Z',
  date_selection: { type: 'all_available' },
  expires_at: '2026-07-31T10:11:12Z',
  job_id: id,
  product: { product_id: 'generated_files_v1', settings_policy: 'saved_device_settings' },
  source_installation_id: id,
};
const probe = { probe: 1 };
const initial = { version: 1, request: Buffer.from(JSON.stringify(request)).toString('base64') };
const line = frame => JSON.stringify(frame) + '\n';

function run(input, { permission = true, args = [] } = {}) {
  const permissions = permission ? ['--permission', `--allow-fs-read=${dist}/*`] : [];
  const result = spawnSync(process.execPath, [...permissions, runner, ...args], {
    cwd: root, env: {}, input, encoding: 'utf8', timeout: 6000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

test('private desktop runner sends the exact request and handles native EOF', () => {
  const result = run([
    probe, initial, { ok: true }, { ok: true, requested: false }, { ok: true, eof: true },
  ].map(line).join(''));
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  const expected = { payload: request, protocol_version: 2, type: 'export_request' };
  const calls = result.stdout.trimEnd().split('\n').map(frame => JSON.parse(frame));
  const startup = calls.shift();
  assert.equal(startup.version, 1);
  assert.ok(startup.loadedLibraries.length > 0);
  assert.ok(startup.loadedLibraries.every(path => typeof path === 'string'));
  assert.deepEqual(calls, [
    { method: 'send', bytes: Buffer.from(JSON.stringify(expected)).toString('base64') },
    { method: 'cancellationRequested', bytes: '' },
    { method: 'receive', bytes: '' },
    { outcome: 'disconnected' },
  ]);
});

test('private desktop runner refuses invalid startup framing without opening a native port', () => {
  for (const [input, options] of [
    [line(initial), { permission: false }],
    [line(initial), { args: ['unexpected'] }],
    [line({ ...initial, version: 2 })],
    [line({ ...initial, request: initial.request + ' ' })],
    [JSON.stringify(initial)],
    [Buffer.from([255, 10])],
    ['x'.repeat(4 * Math.ceil((2 * 1024 * 1024) / 3) + 257)],
  ]) {
    const result = run(input, options);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, failure);
  }
});

test('private desktop runner fails closed on a malformed cancellation reply', () => {
  const result = run([probe, initial, { ok: true }, { ok: true, requested: 'internal details' }].map(line).join(''));
  assert.equal(result.status, 2);
  assert.equal(result.stderr, failure);
  assert.deepEqual(result.stdout.trimEnd().split('\n').slice(1).map(frame => JSON.parse(frame).method),
    ['send', 'cancellationRequested']);
});
