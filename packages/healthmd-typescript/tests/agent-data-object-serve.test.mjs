import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const entry = join(dist, 'desktop/internal/private-agent-data-object-serve-main.mjs');
const permissions = scope => ['--permission', '--allow-fs-read=' + dist,
  '--allow-fs-read=' + scope, '--allow-fs-write=' + scope];
const all = { type: 'all_available' };
const grant = JSON.stringify({ schema: 'healthmd.agent_data_grant', schema_version: 1,
  metrics: all, sources: all, dates: all, times: all, detail_levels: ['common', 'lossless'], bulk_download: true });

test('private object-store entry refuses invalid authority and TLS configuration before creating its index', t => {
  const scope = mkdtempSync(join(realpathSync(tmpdir()), 'hm-object-serve-'));
  t.after(() => rmSync(scope, { recursive: true, force: true }));
  const grantPath = join(scope, 'grant.json');
  const invalid = join(scope, 'invalid.json');
  const cache = join(scope, 'private', 'v1.json');
  writeFileSync(grantPath, grant);
  writeFileSync(invalid, '{}');
  const configured = {
    HEALTHMD_OBJECT_STORE_ACCESS_KEY_ID: 'SYNTHETIC_REWRITE',
    HEALTHMD_OBJECT_STORE_SECRET_ACCESS_KEY: 'synthetic-test-only',
  };
  const args = ['--object-store-url', 'https://127.0.0.1:1', '--bucket', 'test-bucket'];
  function refusal(argv, env, message, status = 1) {
    const result = spawnSync(process.execPath, ['--no-warnings', ...permissions(scope), entry, 'mcp', 'serve-data', ...argv], {
      cwd: scope, encoding: 'utf8', timeout: 5000, env,
      input: '{"jsonrpc":"2.0","method":"initialize","id":1}\n',
    });
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, message + '\n');
  }
  refusal([...args, '--grant', grantPath, '--secret-access-key', 'synthetic'], {},
    'Private Agent Data object-store serve unavailable.', 2);
  refusal([...args, '--grant', grantPath, '--index', cache], {},
    'healthmd: the object store credentials are not configured; set HEALTHMD_OBJECT_STORE_ACCESS_KEY_ID and HEALTHMD_OBJECT_STORE_SECRET_ACCESS_KEY');
  refusal([...args, '--grant', grantPath, '--index', cache], { ...configured, HEALTHMD_OBJECT_STORE_CA_CERT: 'relative.pem' },
    'healthmd: the object store CA certificate path must be absolute');
  refusal([...args, '--grant', join(scope, 'missing.json'), '--index', cache],
    { ...configured, HEALTHMD_OBJECT_STORE_CA_CERT: invalid },
    'healthmd: the object store CA certificate is not valid PEM');
  refusal([...args, '--grant', invalid, '--index', cache, '--prefix='], configured,
    'healthmd: the Agent Data grant is invalid');
  refusal([...args, '--grant', grantPath, '--index', grantPath], configured,
    'healthmd: the Agent Data index must be stored outside the grant file');
  assert.equal(readFileSync(grantPath, 'utf8'), grant);
  assert.equal(existsSync(cache), false);
});
