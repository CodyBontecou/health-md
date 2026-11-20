import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  registerCompleteAgentDataOverPartial, replayCompleteAgentDataUpload,
} from '../dist/operations/agent-data-ingest-replay.js';
import { writeDesktopJson } from '../dist/desktop/json.js';

const manifest = readFileSync(new URL('../../../apps/cli/tests/typescript-host/agent-data/ingest-replay/manifest.json', import.meta.url));
const expected = readFileSync(new URL('../../../apps/cli/tests/typescript-host/agent-data/ingest-replay/receipt.json', import.meta.url));
const source = JSON.parse(manifest);
const snapshot = {
  ownerDate: source.owner_date, revisionId: source.sha256, byteCountDecimal: String(source.byte_count),
  completeRevisionPresent: true, partialRevisionPresent: false,
};
assert.equal(createHash('sha256').update(expected).digest('hex'), '2b58d4377493e46addb4a0afcce612a8628279254a234a4e60f004968935e6a1');
function host({ bytes = manifest, count = snapshot.byteCountDecimal, digest = source.sha256, state = snapshot } = {}) {
  const calls = [];
  return {
    calls,
    ports: {
      async readManifest() { calls.push('manifest'); return bytes; },
      async readArtifactByteCount() { calls.push('length'); return count; },
      async hashArtifact() { calls.push('hash'); return digest; },
      async promoteCompleteReplay(input) {
        calls.push('promote');
        assert.deepEqual(input, { ownerDate: source.owner_date, byteCountDecimal: snapshot.byteCountDecimal, sha256: source.sha256 });
        return state;
      },
      async yieldToHost() {},
    },
  };
}

test('complete parsed transfer serializes exact incumbent receipt over native partition facts', async () => {
  const duplicates = Buffer.from(manifest.toString().replace('"byte_count":186', '"byte_count":185,"byte_count":186'));
  for (const bytes of [manifest, duplicates]) {
    const { calls, ports } = host({ bytes });
    const actual = await replayCompleteAgentDataUpload(ports);
    const output = [];
    writeDesktopJson(actual, { stdout: { write: value => output.push(value) }, stderr: { write: assert.fail } });
    assert.deepEqual(Buffer.from(output.join('')), expected);
    assert.deepEqual(calls, ['manifest', 'length', 'hash', 'promote']);
  }
});

test('invalid or outside-scope manifests never ask the native host for artifact data', async () => {
  for (const [change, code] of [
    [{ owner_date: '2026-02-30' }, 'manifest_incomplete'],
    [{ record_count: 0 }, 'manifest_incomplete'],
    [{ byte_count: 0 }, 'manifest_incomplete'],
    [{ byte_count: 67_108_865 }, 'manifest_incomplete'],
    [{ unrecognized: true }, 'manifest_incomplete'],
    [{ platform: 'android' }, 'outside_scope'],
  ]) {
    const { calls, ports } = host({ bytes: Buffer.from(JSON.stringify({ ...source, ...change })) });
    await assert.rejects(replayCompleteAgentDataUpload(ports), { code });
    assert.deepEqual(calls, ['manifest']);
  }
});

test('length and hash are checked before atomic replay; invalid native facts fail without serialization', async () => {
  for (const [override, expected, code] of [
    [{ count: '185' }, ['manifest', 'length'], 'artifact_unverified'],
    [{ digest: '0'.repeat(64) }, ['manifest', 'length', 'hash'], 'artifact_unverified'],
    [{ state: { ...snapshot, partialRevisionPresent: true } }, ['manifest', 'length', 'hash', 'promote'], 'native_result_invalid'],
  ]) {
    const { calls, ports } = host(override);
    await assert.rejects(replayCompleteAgentDataUpload(ports), { code });
    assert.deepEqual(calls, expected);
  }
});


test('an already indexed complete upload supersedes a retained partial with the exact incumbent receipt', async () => {
  const { calls, ports } = host();
  ports.registerPreviouslyIndexedComplete = async (...arguments_) => {
    calls.push('register');
    assert.deepEqual(arguments_, [snapshot.ownerDate, snapshot.byteCountDecimal, snapshot.revisionId]);
    return { ...snapshot, partialRevisionPresent: true };
  };
  const actual = await registerCompleteAgentDataOverPartial(ports);
  const output = [];
  writeDesktopJson(actual, { stdout: { write: value => output.push(value) }, stderr: { write: assert.fail } });
  assert.equal(Buffer.byteLength(output.join('')), 587);
  assert.equal(createHash('sha256').update(output.join('')).digest('hex'),
    'f39d417f660ad82f35251f22ff69854d53cdd201c5d412de612c86d01780c28c');
  assert.deepEqual(calls, ['manifest', 'length', 'hash', 'register']);
});

test('complete-over-partial refuses unverified intake and requires both native partition facts', async () => {
  for (const [options, result, sequence, code] of [
    [{ digest: '0'.repeat(64) }, snapshot, ['manifest', 'length', 'hash'], 'artifact_unverified'],
    [{}, snapshot, ['manifest', 'length', 'hash', 'register'], 'native_result_invalid'],
    [{}, { ...snapshot, completeRevisionPresent: false, partialRevisionPresent: true },
      ['manifest', 'length', 'hash', 'register'], 'native_result_invalid'],
    [{}, { ...snapshot, ownerDate: '2026-03-16', partialRevisionPresent: true },
      ['manifest', 'length', 'hash', 'register'], 'native_result_invalid'],
  ]) {
    const { calls, ports } = host(options);
    ports.registerPreviouslyIndexedComplete = async () => { calls.push('register'); return result; };
    await assert.rejects(registerCompleteAgentDataOverPartial(ports), { code });
    assert.deepEqual(calls, sequence);
  }
  const { calls, ports } = host();
  const abort = Error('held transaction aborted');
  ports.registerPreviouslyIndexedComplete = async () => { calls.push('register'); throw abort; };
  await assert.rejects(registerCompleteAgentDataOverPartial(ports), abort);
  assert.deepEqual(calls, ['manifest', 'length', 'hash', 'register']);
});
