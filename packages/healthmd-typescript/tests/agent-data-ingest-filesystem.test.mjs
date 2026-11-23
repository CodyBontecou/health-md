import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const runner = join(dist, 'desktop/internal/private-agent-data-ingest-main.mjs');
const { cases } = JSON.parse(await readFile(new URL('./fixtures/agent-data-daily-ingest-index-native-v1.json', import.meta.url)));
const first = cases[0];
const bytes = Buffer.concat(first.artifact.map(([piece, count]) => {
  const part = Buffer.from(piece, 'base64');
  return Buffer.alloc(part.byteLength * count, part);
}));

async function fixture(body) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'healthmd-ingest-'));
  try {
    const uploads = join(root, 'uploads');
    await mkdir(uploads);
    const paths = { root, db: join(root, 'db.sqlite'), manifest: join(uploads, 'manifest.json'), artifact: join(uploads, 'payload.JSON') };
    await writeFile(paths.manifest, Buffer.from(first.manifest_base64, 'base64'));
    await writeFile(paths.artifact, bytes);
    await body(paths);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function invoke({ root, db, manifest, artifact }, permit = true, writable = true) {
  const args = permit ? ['--permission', `--allow-fs-read=${dist}`, `--allow-fs-read=${root}`] : [];
  if (permit && writable) args.push(`--allow-fs-write=${root}`);
  return spawnSync(process.execPath, ['--no-warnings', ...args, runner, '--json', 'data', 'ingest',
    '--database', db, '--manifest', manifest, '--artifact', artifact], { encoding: 'utf8', timeout: 15_000 });
}
function receipt(output) {
  assert.equal(output.status, 0, output.stderr || output.stdout);
  return JSON.parse(output.stdout);
}

test('the private CLI verifies and persists exact upload bytes through a real SQLite connection', () => fixture(async paths => {
  const result = receipt(invoke(paths));
  assert.equal(result.outcome, 'accepted');
  assert.equal(receipt(invoke(paths)).stored.revision_id, result.stored.revision_id);
  const db = new DatabaseSync(paths.db, { readOnly: true });
  try {
    assert.deepEqual(Buffer.from(db.prepare('SELECT payload FROM artifacts').get().payload), bytes);
    assert.ok(db.prepare('SELECT count(*) AS total FROM records').get().total > 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM ingested_partitions').get().total, 1);
  } finally { db.close(); }
}));

test('a sparse artifact larger than its declaration is truncated and preserves the authoritative partition', () => fixture(async paths => {
  const accepted = receipt(invoke(paths));
  await truncate(paths.artifact, 128 * 1_048_576);
  const refused = receipt(invoke(paths));
  assert.equal(refused.rejection.code, 'truncated');
  assert.deepEqual(refused.partition, accepted.partition);
}));

test('path and permission failures leave no new database', () => fixture(async paths => {
  const noHost = invoke(paths, false);
  assert.equal(noHost.status, 2);
  assert.equal(noHost.stderr, 'Private Agent Data ingest unavailable.\n');
  for (const [override, writable, message] of [
    [{ manifest: 'relative.json' }, true, 'the Agent Data manifest path must be absolute'],
    [{ artifact: 'relative.json' }, true, 'the Agent Data artifact path must be absolute'],
    [{}, false, 'the Agent Data database could not be created'],
  ]) {
    const result = invoke({ ...paths, ...override }, true, writable);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stdout).message, message);
    assert.ok(!result.stdout.includes(paths.root));
    await assert.rejects(lstat(paths.db), { code: 'ENOENT' });
  }
}));

test('database aliases fail before writing, including a hardlink to the same inode', () => fixture(async paths => {
  assert.equal(receipt(invoke(paths)).outcome, 'accepted');
  const old = await readFile(paths.db);
  const alias = join(paths.root, 'alias.json');
  await link(paths.db, alias);
  const failed = invoke({ ...paths, artifact: alias });
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).message, 'the Agent Data database must be stored outside the upload files');
  assert.deepEqual(await readFile(paths.db), old);
}));

test('an authorized artifact symlink retains the format of its original CLI name', () => fixture(async paths => {
  if (sep === '/') {
    const named = join(paths.root, 'alias.ndjson');
    await symlink(paths.artifact, named);
    assert.equal(receipt(invoke({ ...paths, artifact: named })).outcome, 'accepted');
    const db = new DatabaseSync(paths.db, { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT count(*) AS total FROM records').get().total, 0);
      assert.equal(db.prepare('SELECT physical_format FROM artifacts').get().physical_format, 'json');
    } finally { db.close(); }
  }
}));

test('an artifact symlink cannot extend the private read grant', () => fixture(async paths => {
  if (sep === '/') {
    const outside = await mkdtemp(join(await realpath(tmpdir()), 'healthmd-outside-upload-'));
    try {
      const target = join(outside, 'real.json');
      await writeFile(target, bytes);
      const alias = join(paths.root, 'alias.json');
      await symlink(target, alias);
      const refused = receipt(invoke({ ...paths, artifact: alias }));
      assert.equal(refused.rejection.code, 'transient');
      const db = new DatabaseSync(paths.db, { readOnly: true });
      try { assert.equal(db.prepare('SELECT count(*) AS total FROM artifacts').get().total, 0); }
      finally { db.close(); }
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  }
}));
