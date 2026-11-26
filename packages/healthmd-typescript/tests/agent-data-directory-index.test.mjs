import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, open, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildAgentDataDirectoryIndex, scanAgentDataDirectory,
  serializeAgentDataDirectoryIndex } from '../dist/desktop/internal/agent-data-directory-index.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const timestamp = new Date('2023-11-14T22:13:20.000Z');
const daily = '{"schema":"healthmd.health_data","schema_version":18446744073709551615,"date":"2026-03-15","activity":{"steps":21}}';
const maxLine = 2_097_152;
const header = '{"kind":"header","header":{"schema":"healthmd.raw-snapshot","version":1,"snapshotId":"synthetic"}}';
const issue = '{"kind":"issue"}';
const record = '{"kind":"record","record":{"wireType":"synthetic-雪","startDate":"2026-03-15T04:00:00Z"}}';
const manifest = '{"kind":"manifest","manifest":{"schema":"healthmd.raw-snapshot.manifest","version":1,"status":"COMPLETE","snapshotId":"synthetic","recordCount":1}}';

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

test('directory indexing streams a large NDJSON source with exact line identities', async t => {
  const root = await directory(t);
  const path = join(root, 'large.ndjson');
  // Put CR and LF on opposite sides of the file read boundary. Issue lines hit
  // the native 2 MiB limit, and the final manifest has no line terminator.
  const chunks = [
    Buffer.from(header.padEnd(65_535) + '\r\n'),
    ...Array(33).fill(Buffer.from(issue.padEnd(maxLine - 1) + '\n')),
    Buffer.from(record + '\r\n' + manifest),
  ];
  const artifactHash = createHash('sha256');
  const file = await open(path, 'wx');
  try {
    for (const chunk of chunks) {
      await file.writeFile(chunk);
      artifactHash.update(chunk);
    }
  } finally { await file.close(); }
  await utimes(path, timestamp, timestamp);
  const stat = await lstat(root, { bigint: true });
  const scan = await scanAgentDataDirectory(root, stat);
  const [candidate] = scan.files;
  assert.equal(typeof candidate.indexNdjson, 'function');
  candidate.read = async () => { throw Error('directory index must not read the full payload'); };
  assert.ok(candidate.byteCount > 67_108_864n);
  const result = await buildAgentDataDirectoryIndex(root, stat, scan);
  const [artifact] = result.artifacts;
  const [item] = result.records;
  const digest = artifactHash.digest('hex');
  assert.equal(artifact.artifact_id, digest);
  assert.equal(artifact.byte_count, candidate.byteCount);
  assert.deepEqual(item.locator, { type: 'ndjson_line', line: 35 });
  assert.deepEqual(item.metric_ids, ['healthmd.raw-snapshot#wire:synthetic-雪']);
  assert.equal(item.record_id, sha256('healthmd.agent-data.record.v1\n' + digest +
    JSON.stringify(item.locator) + JSON.stringify(item.metric_ids)));
  assert.equal(result.invalid_artifact_count, 0);
  assert.equal(result.ignored_file_count, 0);
});

test('directory indexing rejects overlong and post-manifest NDJSON and ignores foreign headers', async t => {
  const root = await directory(t);
  await put(root, 'overlong.ndjson', header + '\n' + issue.padEnd(maxLine) + '\n' + record + '\n' + manifest);
  await put(root, 'trailing.ndjson', header + '\n' + record + '\n' + manifest + '\n\n');
  await put(root, 'foreign.ndjson', header.replace('healthmd.raw-snapshot', 'synthetic.foreign') + '\n');
  const stat = await lstat(root, { bigint: true });
  const result = await buildAgentDataDirectoryIndex(root, stat, await scanAgentDataDirectory(root, stat));
  assert.deepEqual(result.artifacts, []);
  assert.equal(result.invalid_artifact_count, 2);
  assert.equal(result.ignored_file_count, 1);
});
