import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ingestFreshCompleteAppleV8Upload } from '../dist/operations/agent-data-ingest-fresh.js';
import { writeDesktopJson } from '../dist/desktop/json.js';

const fixtures = new URL('../../../apps/cli/tests/typescript-host/agent-data/ingest-replay/', import.meta.url);
const manifest = readFileSync(new URL('manifest.json', fixtures));
const expected = readFileSync(new URL('receipt.json', fixtures));
const { owner_date: ownerDate, sha256, byte_count: byteCount } = JSON.parse(manifest);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function freshHost({ verifiedHash = sha256, body, persist = true } = {}) {
  const calls = [];
  return { calls, ports: {
    async readManifest() { calls.push('manifest'); return manifest; },
    async readArtifactByteCount() { calls.push('length'); return String(byteCount); },
    async hashArtifact() { calls.push('verify'); return verifiedHash; },
    async readVerifiedArtifact(input) {
      calls.push('upload');
      assert.deepEqual(input, { ownerDate, sha256, byteCountDecimal: String(byteCount) });
      return body;
    },
    async hashIndexInput(bytes) { calls.push(bytes.length); return hash(bytes); },
    async yieldToHost() {},
    async promoteCompleteFresh(input, index) {
      calls.push('commit');
      assert.deepEqual(input, { ownerDate, sha256, byteCountDecimal: String(byteCount) });
      assert.equal(index.artifact.artifact_id, sha256);
      assert.equal(index.records.length, 1);
      assert.equal(index.records[0].locator.pointer, '/activity/steps');
      assert.equal(index.records[0].record_id, hash(Buffer.from(
        'healthmd.agent-data.record.v1\n' + sha256 + '{"type":"json_pointer","pointer":"/activity/steps"}' +
        '["healthmd.health_data#/activity/steps"]',
      )));
      return { ownerDate, revisionId: sha256, byteCountDecimal: String(byteCount),
        completeRevisionPresent: persist, partialRevisionPresent: false };
    },
  } };
}

test('fresh upload promotes the derived index before writing exact accepted receipt', async () => {
  const body = readFileSync(new URL('day.json', fixtures));
  const { calls, ports } = freshHost({ body });
  const receipt = await ingestFreshCompleteAppleV8Upload(ports);
  const output = [];
  writeDesktopJson(receipt, { stdout: { write: value => output.push(value) }, stderr: { write: assert.fail } });
  assert.deepEqual(Buffer.from(output.join('')), expected);
  assert.deepEqual(calls, ['manifest', 'length', 'verify', 'upload', 186, 185, 'commit']);
});

test('unverified native ownership or inconsistent payload keeps promotion closed', async () => {
  const rejected = freshHost({ verifiedHash: '0'.repeat(64) });
  await assert.rejects(ingestFreshCompleteAppleV8Upload(rejected.ports), { code: 'artifact_unverified' });
  assert.deepEqual(rejected.calls, ['manifest', 'length', 'verify']);

  const changed = freshHost({ body: new Uint8Array(186) });
  await assert.rejects(ingestFreshCompleteAppleV8Upload(changed.ports), { message: 'Private fresh Apple-v8 index scope' });
  assert.deepEqual(changed.calls, ['manifest', 'length', 'verify', 'upload', 186]);
});

test('native unconfirmed commit cannot produce an accepted receipt', async () => {
  const { calls, ports } = freshHost({ body: readFileSync(new URL('day.json', fixtures)), persist: false });
  await assert.rejects(ingestFreshCompleteAppleV8Upload(ports), { code: 'native_result_invalid' });
  assert.equal(calls.at(-1), 'commit');
});
