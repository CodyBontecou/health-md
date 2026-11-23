import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveImportPaths, scanImportSources } from '../dist/desktop/internal/agent-data-import-filesystem.mjs';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const runner = join(dist, 'desktop/internal/private-agent-data-import-main.mjs');

async function sandbox(body) {
  const workspace = await mkdtemp(join(await realpath(tmpdir()), 'healthmd-import-'));
  try {
    const root = join(workspace, 'input');
    const database = join(workspace, 'store.sqlite');
    await mkdir(root);
    await body(workspace, root, database);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

function invoke(scope, root, database, permit = true, write = true) {
  const options = permit ? ['--permission', `--allow-fs-read=${dist}`, `--allow-fs-read=${scope}`] : [];
  if (permit && write) options.push(`--allow-fs-write=${scope}`);
  return spawnSync(process.execPath, ['--no-warnings', ...options, runner,
    '--json', 'data', 'import', '--database', database, '--directory', root], { encoding: 'utf8', timeout: 15_000 });
}

test('the private importer scans selected files and persists only recognized artifact rows', () => sandbox(async (scope, root, database) => {
  const bytes = Buffer.from('[]');
  await mkdir(join(root, 'nested'));
  await writeFile(join(root, 'nested', 'day.JSON'), bytes);
  await writeFile(join(root, 'alias.json'), bytes);
  await writeFile(join(root, '.json'), bytes);
  await writeFile(join(root, 'irrelevant.txt'), bytes);
  await writeFile(join(root, 'invalid.jsonl'), 'bad');
  if (sep === '/') await symlink(join(root, 'nested'), join(root, 'cycle'));
  const output = invoke(scope, root, database);
  assert.equal(output.status, 0, output.stderr || output.stdout);
  const result = JSON.parse(output.stdout);
  assert.equal(result.scanned_file_count, 3);
  assert.equal(result.imported_artifact_count, 1);
  assert.equal(result.duplicate_artifact_count, 1);
  assert.equal(result.invalid_file_count, 1);
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    assert.deepEqual(Buffer.from(db.prepare('SELECT payload FROM artifacts').get().payload), bytes);
    assert.equal(db.prepare('SELECT count(*) AS count FROM artifact_sources').get().count, 2);
  } finally {
    db.close();
  }
}));

test('write permission and the private invocation are each required before creating a database', () => sandbox(async (scope, root, database) => {
  const denied = invoke(scope, root, database, false);
  assert.equal(denied.status, 2);
  assert.equal(denied.stderr, 'Private Agent Data import unavailable.\n');
  const readonly = invoke(scope, root, database, true, false);
  assert.equal(readonly.status, 1);
  assert.equal(JSON.parse(readonly.stdout).message, 'the Agent Data database could not be created');
  await assert.rejects(lstat(database), { code: 'ENOENT' });
}));

test('a database under the source directory and source-root symlinks are rejected', () => sandbox(async (scope, root, database) => {
  const inside = join(root, 'store.sqlite');
  await assert.rejects(resolveImportPaths(inside, root), /outside the import directory/u);
  await assert.rejects(lstat(inside), { code: 'ENOENT' });
  if (sep === '/') {
    const alias = join(scope, 'alias');
    await symlink(root, alias);
    await assert.rejects(resolveImportPaths(database, alias), /existing non-symlink directory/u);
    await symlink(database, join(scope, 'symlink.sqlite'));
    await assert.rejects(resolveImportPaths(join(scope, 'symlink.sqlite'), root), /non-symlink file/u);
  }
}));

test('a scanned identity cannot be replaced by another inode or symlink before reading', () => sandbox(async (scope, root, database) => {
  const path = join(root, 'test.json');
  await writeFile(path, '[]');
  const resolved = await resolveImportPaths(database, root);
  const [candidate] = await scanImportSources(root, resolved.source);
  await rename(path, join(scope, 'old.json'));
  await writeFile(path, '[]');
  await assert.rejects(candidate.read());
  if (sep === '/') {
    await rm(path);
    await symlink(join(scope, 'old.json'), path);
    await assert.rejects(candidate.read());
  }
}));

test('the host enforces the nesting limit before starting the import audit', () => sandbox(async (scope, root, database) => {
  await mkdir(join(root, ...Array.from({ length: 33 }, () => 'x')), { recursive: true });
  const output = invoke(scope, root, database);
  assert.equal(output.status, 1);
  assert.equal(JSON.parse(output.stdout).message, 'the Agent Data directory exceeds the supported nesting depth');
  assert.ok((await readFile(database)).length > 0);
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS count FROM imports').get().count, 0);
  } finally {
    db.close();
  }
}));
