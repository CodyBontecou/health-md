import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildAgentDataDirectoryIndex, scanAgentDataDirectory,
  serializeAgentDataDirectoryIndex } from '../dist/desktop/internal/agent-data-directory-index.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const timestamp = new Date('2023-11-14T22:13:20.000Z');
const daily = '{"schema":"healthmd.health_data","schema_version":18446744073709551615,"date":"2026-03-15","activity":{"steps":21}}';

async function directory(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'hm-directory-index-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function put(root, name, content) {
  const path = join(root, name);
  await writeFile(path, content);
  await utimes(path, timestamp, timestamp);
  return path;
}

test('directory cache matches a stock v1 capture and keeps unsigned values and canonical aliases', async t => {
  const root = await directory(t);
  await mkdir(join(root, 'z'));
  await put(root, 'z/duplicate.JSON', daily);
  await put(root, 'a.json', daily);
  await put(root, 'unrelated.json', '{"name":"synthetic"}');
  await put(root, 'invalid.json', '{');
  await put(root, 'ignore.txt', 'text');
  const stat = await lstat(root, { bigint: true });
  const scan = await scanAgentDataDirectory(root, stat);
  const result = await buildAgentDataDirectoryIndex(root, stat, scan);
  assert.equal(result.artifacts[0].relative_path, 'a.json');
  assert.equal(result.artifacts[0].schemas[0].schema_version, 18_446_744_073_709_551_615n);
  assert.equal(result.records[0].source_schema_version, 18_446_744_073_709_551_615n);
  assert.equal(result.ignored_file_count, 2);
  assert.equal(result.invalid_artifact_count, 1);
  assert.equal(sha256(serializeAgentDataDirectoryIndex(result) + '\n'), 'bd2420eb0a28d823d4971f68c8ebe4acc42e6bac736505eae849bc00487ad203');
});

test('an index build refuses metadata drift during the admitted directory scan', async t => {
  const root = await directory(t);
  const path = await put(root, 'day.json', daily);
  const stat = await lstat(root, { bigint: true });
  const scan = await scanAgentDataDirectory(root, stat);
  const [candidate] = scan.files;
  const read = candidate.read;
  candidate.read = async () => {
    const bytes = await read();
    await writeFile(path, daily + '\n');
    return bytes;
  };
  await assert.rejects(buildAgentDataDirectoryIndex(root, stat, scan),
    { message: 'the Agent Data directory changed during indexing' });
});
