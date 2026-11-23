import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const serve = join(dist, 'desktop/internal/private-agent-data-sqlite-serve-main.mjs');
const importEntry = join(dirname(serve), 'private-agent-data-import-main.mjs');
const all = { type: 'all_available' };
const grant = { schema: 'healthmd.agent_data_grant', schema_version: 1, metrics: all, sources: all,
  dates: all, times: all, detail_levels: ['common', 'lossless'], bulk_download: true };
const permission = scope => ['--permission', '--allow-fs-read=' + dist, '--allow-fs-read=' + scope];
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } };
const ready = { jsonrpc: '2.0', method: 'notifications/initialized' };
const call = (id, method, params) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'healthmd_data_' + method, arguments: params } });
const page = { max_items: 250, max_bytes: 262144, cursor: null };

function fixture(t) {
  const scope = mkdtempSync(join(realpathSync(tmpdir()), 'hm-agent-data-serve-'));
  t.after(() => rmSync(scope, { recursive: true, force: true }));
  const source = join(scope, 'exports');
  mkdirSync(source);
  writeFileSync(join(source, 'day.json'), '{"schema":"healthmd.health_data","schema_version":8,"date":"2026-03-15","activity":{"steps":21}}');
  const database = join(scope, 'store.sqlite');
  const grantPath = join(scope, 'grant.json');
  writeFileSync(grantPath, JSON.stringify(grant));
  const imported = spawnSync(process.execPath, ['--no-warnings', ...permission(scope), '--allow-fs-write=' + scope,
    importEntry, '--json', 'data', 'import', '--database', database, '--directory', source], { encoding: 'utf8', timeout: 5000 });
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(JSON.parse(imported.stdout).record_count, 1);
  function launch(databasePath, accessPath, frames = [], flags = permission(scope), command = null) {
    return spawnSync(process.execPath, ['--no-warnings', ...flags, serve, ...(command ??
        ['mcp', 'serve-data', '--database', databasePath, '--grant', accessPath])], {
      cwd: scope, input: frames.map(frame => JSON.stringify(frame) + '\n').join(''),
      encoding: 'utf8', timeout: 5000,
    });
  }
  return { scope, database, grantPath, launch };
}

function assertRefusal(result, status, stderr) {
  assert.equal(result.status, status, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, stderr + '\n');
}

test('private packaged SQLite stdio reads a real database without a filesystem write grant', t => {
  const { database, grantPath, launch } = fixture(t);
  const original = readFileSync(database);
  chmodSync(database, 0o400);
  const result = launch(database, grantPath, [initialize, ready, call(2, 'records', { page, metrics: all, detail_level: 'common' })],
    ['--permission', '--allow-fs-read=' + dist, '--allow-fs-read=' + database, '--allow-fs-read=' + grantPath]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const [init, records] = result.stdout.trimEnd().split('\n').map(JSON.parse);
  assert.equal(init.result.serverInfo.name, 'healthmd-mcp');
  assert.equal(records.result.isError, false);
  const [item] = JSON.parse(records.result.content[0].text).items;
  assert.equal(item.value, 21);
  assert.deepEqual(readFileSync(database), original);
});

test('private SQLite serve gates exact argv, read permission and grant/store ownership before replying', t => {
  const { scope, database, grantPath, launch } = fixture(t);
  const missing = join(scope, 'missing.sqlite');
  const aliases = join(scope, 'aliases');
  mkdirSync(aliases);
  const symlink = join(aliases, 'store-link');
  const hardlink = join(aliases, 'store-copy');
  symlinkSync(database, symlink);
  linkSync(database, hardlink);
  const badGrant = join(scope, 'invalid.json');
  writeFileSync(badGrant, Buffer.from([0x22, 0xff, 0x22]));
  const oversized = join(scope, 'oversize');
  writeFileSync(oversized, Buffer.alloc(1_048_577));
  const malformedStore = join(scope, 'broken.sqlite');
  copyFileSync(badGrant, malformedStore);
  const cases = [
    [launch(database, grantPath, [initialize], []), 2, 'Private Agent Data SQLite serve unavailable.'],
    [launch(database, grantPath, [initialize], permission(scope),
      ['mcp', 'serve-data', '--database', database, '--grant', grantPath, '--directory', scope]),
      2, 'Private Agent Data SQLite serve unavailable.'],
    [launch(missing, grantPath, [initialize]), 1, 'healthmd: the Agent Data database does not exist; run `healthmd data import`'],
    [launch(symlink, grantPath, [initialize]), 1, 'healthmd: the Agent Data database must be an existing non-symlink file'],
    [launch(database, symlink, [initialize]), 1, 'healthmd: the Agent Data grant must be a bounded non-symlink file'],
    [launch(database, hardlink, [initialize]), 1, 'healthmd: the Agent Data grant must be stored outside the Agent Data database'],
    [launch(database, oversized, [initialize]), 1, 'healthmd: the Agent Data grant must be a bounded non-symlink file'],
    [launch(malformedStore, badGrant, [initialize]), 1, 'healthmd: the Agent Data grant is not valid JSON'],
    [launch(database, grantPath, [initialize], ['--permission', '--allow-fs-read=' + dist]),
      1, 'healthmd: the Agent Data database does not exist; run `healthmd data import`'],
  ];
  for (const [result, status, message] of cases) assertRefusal(result, status, message);
});
