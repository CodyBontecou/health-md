import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const entry = join(dist, 'desktop/internal/private-agent-data-directory-serve-main.mjs');
const all = { type: 'all_available' };
const grant = { schema: 'healthmd.agent_data_grant', schema_version: 1, metrics: all, sources: all,
  dates: all, times: all, detail_levels: ['common', 'lossless'], bulk_download: true };
const input = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'healthmd_data_records',
    arguments: { metrics: all, detail_level: 'common', page: { max_items: 250, max_bytes: 262144, cursor: null } } } },
].map(frame => JSON.stringify(frame) + '\n').join('');
const daily = '{"schema":"healthmd.health_data","schema_version":18446744073709551615,"date":"2026-03-15","activity":{"steps":21}}';

function fixture(t) {
  const scope = mkdtempSync(join(realpathSync(tmpdir()), 'hm-directory-serve-'));
  t.after(() => rmSync(scope, { recursive: true, force: true }));
  const root = join(scope, 'exports');
  mkdirSync(root);
  const day = join(root, 'day.json');
  writeFileSync(day, daily);
  const grantPath = join(scope, 'grant.json');
  writeFileSync(grantPath, JSON.stringify(grant));
  const cache = join(scope, 'cache');
  mkdirSync(cache);
  function command(args, { read = [scope], write = [cache], permission = true } = {}) {
    const flags = permission ? ['--permission', '--allow-fs-read=' + dist,
      ...read.map(path => '--allow-fs-read=' + path), ...write.map(path => '--allow-fs-write=' + path)] : [];
    return ['--no-warnings', ...flags, entry, 'mcp', 'serve-data', ...args];
  }
  const env = { ...process.env, HOME: scope, XDG_DATA_HOME: scope, LOCALAPPDATA: scope };
  const run = (args, options) => spawnSync(process.execPath, command(args, options),
    { cwd: scope, env, encoding: 'utf8', input, timeout: 5000 });
  async function read(args, options) {
    const child = spawn(process.execPath, command(args, options),
      { cwd: scope, env, signal: AbortSignal.timeout(5000) });
    const ended = once(child, 'close');
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const stdout = [];
    const lines = createInterface({ input: child.stdout });
    child.stdin.on('error', () => {});
    child.stdin.write(input);
    for await (const line of lines) {
      stdout.push(line);
      if (stdout.length === 2) break;
    }
    child.stdin.end();
    const [status] = await ended;
    return { status, stderr, stdout: stdout.join('\n') };
  }
  return { scope, root, day, grantPath, cache, run, read };
}

function assertRecord(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const [init, rows] = result.stdout.trimEnd().split('\n').map(JSON.parse);
  assert.equal(init.result.serverInfo.name, 'healthmd-mcp');
  assert.equal(rows.result.isError, false, rows.result.content[0].text);
  assert.match(rows.result.content[0].text, /"schema_version":18446744073709551615/u);
  assert.equal(JSON.parse(rows.result.content[0].text).items[0].value, 21);
}

function assertRefusal(result, message, status = 1) {
  assert.equal(result.status, status, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, message + '\n');
}

test('private directory entry serves with only read permission on its source and grant', async t => {
  const { root, day, grantPath, cache, read } = fixture(t);
  const target = join(cache, 'nested', 'v1.json');
  assertRecord(await read(['--grant=' + grantPath, '--directory=' + root, '--index=' + target],
    { read: [root, grantPath, cache] }));
  assert.match(readFileSync(target, 'utf8'), /"source_schema_version":18446744073709551615/u);
  assert.equal(readFileSync(day, 'utf8'), daily);
});

test('default private cache uses the canonical directory binding', async t => {
  const { scope, root, grantPath, read } = fixture(t);
  const base = process.platform === 'darwin' ? join(scope, 'Library', 'Application Support') : scope;
  const binding = createHash('sha256').update(root).digest('hex');
  assertRecord(await read(['--directory', root, '--grant', grantPath], { write: [scope] }));
  const index = join(base, 'Health.md', 'CLI', 'AgentData', 'v1', 'indexes', binding + '.json');
  assert.equal(JSON.parse(readFileSync(index, 'utf8')).schema, 'healthmd.agent_data_index');
});

test('private directory entry refuses crossed stores, grants and index writes before reading stdin', t => {
  const { root, grantPath, cache, run } = fixture(t);
  const target = join(cache, 'v1.json');
  const internal = join(root, 'grant.json');
  writeFileSync(internal, JSON.stringify(grant));
  const argv = ['--directory', root, '--grant', grantPath];
  const copied = join(cache, 'grant.json');
  writeFileSync(copied, JSON.stringify(grant));
  assertRefusal(run([...argv, '--database', target]), 'Private Agent Data directory serve unavailable.', 2);
  assertRefusal(run(argv, { permission: false }), 'Private Agent Data directory serve unavailable.', 2);
  assertRefusal(run(['--directory', root, '--grant', internal, '--index', target]),
    'healthmd: the Agent Data grant must be stored outside the export directory');
  assertRefusal(run(['--directory', root, '--grant', copied, '--index', copied]),
    'healthmd: the Agent Data index must be stored outside the grant file');
  assert.equal(readFileSync(copied, 'utf8'), JSON.stringify(grant));
  assertRefusal(run([...argv, '--index', target], { write: [] }),
    'healthmd: the Agent Data index directory is inaccessible');
  const inside = join(root, 'new', 'v1.json');
  assertRefusal(run([...argv, '--index', inside]), 'healthmd: the Agent Data index must be stored outside the export directory');
  if (process.platform !== 'win32') {
    symlinkSync(grantPath, target);
    assertRefusal(run([...argv, '--index', target]), 'healthmd: the Agent Data index path must not be a symlink');
  }
  assert.equal(existsSync(join(root, 'new')), false);
});
