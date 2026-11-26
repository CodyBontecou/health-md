import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { writeDirectV1FileReceipt } from '../dist/protocol/direct-v1-file-receipt.js';

const id = 'AB000000-0000-4000-8000-000000000001';
const input = {
  jobID: id, destination: '/synthetic', status: 'success', successCount: '1', totalCount: '1',
  failedDates: [], files: [],
};
const emptyDigest = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const file = {
  path: 'notes/override.md', generatedByteCount: '0', generatedSHA256: emptyDigest, writeMode: 'overwrite',
  skipped: false, commit: { path: 'notes/override.md', committed: true, sha256: emptyDigest },
};
const noop = async () => {};
const unavailable = { async write() { throw Error('synthetic sink failure'); } };

function sink() {
  const parts = [];
  return {
    async write(bytes) { assert.ok(bytes.length <= 65_536); parts.push(Buffer.from(bytes)); },
    async sha256() { return createHash('sha256').update(this.bytes()).digest('hex'); },
    bytes() { return Buffer.concat(parts); },
  };
}

test('matches signed 64-bit receipt totals and UTF-8 path order while counting skipped bytes', async () => {
  const receipt = sink();
  const sidecar = sink();
  const result = await writeDirectV1FileReceipt({
    ...input, files: [
      { ...file, path: '📱/note.md' },
      { ...file, path: 'é.md' },
      { ...file, path: 'Z.md' },
      { ...file, path: 'skipped.md', skipped: true, generatedByteCount: '9223372036854775807', commit: undefined },
    ],
  }, receipt, sidecar, noop);
  assert.deepEqual(result, { status: 'written', byteCount: String(receipt.bytes().length) });
  const json = receipt.bytes().toString();
  assert.match(json, /"total_bytes":9223372036854775807/);
  assert.deepEqual(JSON.parse(json).relative_paths, ['Z.md', 'é.md', '📱/note.md']);
  assert.deepEqual(JSON.parse(json).skipped_relative_paths, ['skipped.md']);
  assert.equal(sidecar.bytes().length, 0);
});

test('refuses aggregate overflow before touching either sink', async () => {
  assert.deepEqual(await writeDirectV1FileReceipt({
    ...input, files: [
      { ...file, generatedByteCount: '9223372036854775807' }, { ...file, path: 'other.md', generatedByteCount: '1' },
    ],
  }, unavailable, unavailable, noop), { status: 'invalid_transfer' });
});

test('stages a valid overwrite history sidecar before emitting its bound receipt', async () => {
  const target = sink();
  const history = sink();
  const observation = '{"all_available":false}';
  const result = await writeDirectV1FileReceipt({ ...input, files: [file], historyObservationJSON: observation },
    target, history, noop);
  const path = `.healthmd/history-observations/${id.toLowerCase()}.json`;
  assert.deepEqual(result, {
    status: 'written', byteCount: String(target.bytes().length),
    sidecar: { path, byteCount: String(history.bytes().length), sha256: await history.sha256() },
  });
  assert.deepEqual(JSON.parse(history.bytes()).artifacts, [{
    relative_path: file.path, write_mode: 'overwrite', generated_byte_count: 0,
    generated_sha256: emptyDigest, committed_sha256: emptyDigest,
  }]);
  assert.deepEqual(JSON.parse(target.bytes()).history_sidecar, {
    relative_path: path, byte_count: history.bytes().length, sha256: await history.sha256(),
  });
});

test('a failed history stage or digest leaves the receipt sink untouched', async () => {
  for (const stage of [unavailable, { async write() {}, async sha256() { return 'crossed'; } }]) {
    const receipt = sink();
    assert.deepEqual(await writeDirectV1FileReceipt({
      ...input, historyObservationJSON: '{}', files: [file],
    }, receipt, stage, noop), { status: 'storage_error' });
    assert.equal(receipt.bytes().length, 0);
  }
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_FILE_RECEIPT_ORACLE;
if (oracle) {
  for (const row of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 file receipt / ${row.name}`, async () => {
      const receipt = sink();
      const sidecar = sink();
      assert.deepEqual(await writeDirectV1FileReceipt(row.input, receipt, sidecar, noop), row.expected);
      assert.deepEqual(receipt.bytes(), Buffer.from(row.receipt ?? '', 'base64'));
      assert.deepEqual(sidecar.bytes(), Buffer.from(row.sidecar ?? '', 'base64'));
    });
  }
}
