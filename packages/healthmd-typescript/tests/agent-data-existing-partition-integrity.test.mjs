import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { writeDesktopJson } from '../dist/desktop/json.js';
import {
  rejectCompleteAgentDataChecksum,
  rejectExistingPartitionAgentDataIntegrity as rejectExisting,
} from '../dist/operations/agent-data-ingest-replay.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const raw = readFileSync(new URL('./fixtures/agent-data-existing-partition-integrity-native-v1.json', import.meta.url));
assert.equal(hash(raw), '4bb1a53ec30a49ca337dd01fac0af0083c625455dfb587f9ae6bac6028efd29a');
const fixture = JSON.parse(raw);
const [truncated, checksum] = fixture.cases;
const original = Object.freeze(fixture.existing_partition);

function bound(sample, {
  count = fixture.native_actual_count_decimal, digest = fixture.native_actual_sha256,
  manifest = sample.manifest_utf8, partition = original,
} = {}) {
  const calls = [];
  const mutate = () => { calls.push('mutation'); assert.fail('mutation not admitted'); };
  return {
    calls,
    ports: Object.freeze({
      async readManifest() { calls.push('manifest'); return Buffer.from(manifest); },
      async readArtifactByteCount() { calls.push('length'); return count; },
      async hashArtifact() { calls.push('hash'); return digest; },
      async readExistingCompletePartition(ownerDate) {
        calls.push('partition');
        assert.equal(arguments.length, 1);
        assert.equal(ownerDate, original.ownerDate);
        return partition;
      },
      get promoteCompleteReplay() { return mutate(); },
      get beginTransaction() { return mutate(); },
      async yieldToHost() {},
    }),
  };
}

test('actual native existing-partition refusals preserve exact stdout and length-before-hash order', async () => {
  assert.equal(fixture.source_commit, '5019308dbf947b564f246c64378b038f2eab8b80');
  assert.equal(fixture.native_receipt_sha256, 'cbd5872afb1c4bf699c9c786627dec17ee7b31c267632f69190ad95117522e13');
  assert.deepEqual(fixture.cases.map(row => [row.case, row.stdout_bytes]), [
    ['truncated', 452], ['checksum-invalid', 459],
  ]);
  for (const [sample, sequence] of [
    [truncated, ['manifest', 'length', 'partition']],
    [checksum, ['manifest', 'length', 'hash', 'partition']],
  ]) {
    assert.equal(hash(sample.manifest_utf8), sample.manifest_sha256);
    assert.equal(hash(sample.stdout_utf8), sample.stdout_sha256);
    assert.equal(Buffer.byteLength(sample.stdout_utf8), sample.stdout_bytes);
    assert.notEqual(JSON.parse(sample.manifest_utf8).sha256, original.revisionId);

    const { calls, ports } = bound(sample);
    const response = await rejectExisting(ports);
    let stdout = '';
    writeDesktopJson(response, { stdout: { write: chunk => { stdout += chunk; } },
      stderr: { write: assert.fail } });
    assert.equal(stdout, sample.stdout_utf8);
    assert.equal(response.partition.authoritative.revision_id, original.revisionId);
    assert.deepEqual(calls, sequence);
  }
});

test('malformed manifest, invalid length, invalid digest and genuine match stop before partition', async () => {
  const source = JSON.parse(checksum.manifest_utf8);
  for (const [changes, sequence, code] of [
    [{ manifest: '{' }, ['manifest'], 'manifest_incomplete'],
    [{ manifest: JSON.stringify({ ...source, platform: 'android' }) }, ['manifest'], 'outside_scope'],
    [{ count: '0184' }, ['manifest', 'length'], 'artifact_unverified'],
    [{ count: '18446744073709551616' }, ['manifest', 'length'], 'artifact_unverified'],
    [{ digest: 'A'.repeat(64) }, ['manifest', 'length', 'hash'], 'artifact_unverified'],
    [{ digest: source.sha256 }, ['manifest', 'length', 'hash'], 'outside_scope'],
  ]) {
    const { ports, calls } = bound(checksum, changes);
    await assert.rejects(rejectExisting(ports), { code });
    assert.deepEqual(calls, sequence);
  }
});

test('an absent, mismatched or unbounded native partition cannot produce a refusal receipt', async () => {
  let reads = 0;
  const getter = Object.freeze({ ...original, get revisionId() { reads++; return original.revisionId; } });
  for (const partition of [
    null, { ...original }, Object.freeze(Object.create(original)), getter,
    Object.freeze({ ...original, ownerDate: '2026-03-16' }),
    Object.freeze({ ...original, revisionId: 'not-a-digest' }),
    Object.freeze({ ...original, completeRevisionPresent: false }),
    Object.freeze({ ...original, partialRevisionPresent: true }),
    Object.freeze({ ...original, extra: 'refuse' }),
  ]) {
    const { calls, ports } = bound(truncated, { partition });
    await assert.rejects(rejectExisting(ports), { code: 'native_result_invalid' });
    assert.deepEqual(calls, ['manifest', 'length', 'partition']);
  }
  assert.equal(reads, 0);
});

test('the earlier fresh-store checksum path keeps its original unscoped envelope', async () => {
  const { ports, calls } = bound(checksum);
  assert.deepEqual(await rejectCompleteAgentDataChecksum(ports), {
    schema: 'healthmd.agent_ingest_response', schema_version: 1, outcome: 'rejected',
    rejection: { code: 'checksum_invalid' },
  });
  assert.deepEqual(calls, ['manifest', 'length', 'hash']);
});
