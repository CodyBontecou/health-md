import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { rejectCompleteAgentDataChecksum } from '../dist/operations/agent-data-ingest-replay.js';
import { writeDesktopJson } from '../dist/desktop/json.js';

const get = name => readFileSync(new URL('../../../apps/cli/tests/typescript-host/agent-data/ingest-checksum-rejection/' + name, import.meta.url));
const request = get('manifest.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const payload = Buffer.from(get('day.base64').toString(), 'base64');
const expected = get('receipt.json');
assert.equal(hash(payload), 'a4d2321070d091aad57baadd30b105185605c0fba4fbf118aa69849f58ddfd95');
assert.equal(hash(expected), '84d75dfe517e2553eca62e2ab04a2a8969c4d8038c9e765f3efb759dd4b0b768');

function facts({ size = String(payload.length), digest = hash(payload) } = {}) {
  const accessed = [];
  return { accessed, ports: {
    async readManifest() { accessed.push('manifest'); return request; },
    async readArtifactByteCount() { accessed.push('length'); return size; },
    async hashArtifact() { accessed.push('hash'); return digest; },
    async yieldToHost() {},
  } };
}

test('actual same-length native checksum difference yields exact incumbent rejection stdout', async () => {
  const { ports, accessed } = facts();
  const result = await rejectCompleteAgentDataChecksum(ports);
  const output = [];
  writeDesktopJson(result, { stdout: { write: value => output.push(value) }, stderr: { write: assert.fail } });
  assert.deepEqual(Buffer.from(output.join('')), expected);
  assert.deepEqual(accessed, ['manifest', 'length', 'hash']);
});

test('wrong byte count and invalid or matching hashes cannot produce checksum_invalid', async () => {
  const wrongSize = facts({ size: '20' });
  await assert.rejects(rejectCompleteAgentDataChecksum(wrongSize.ports), { code: 'artifact_unverified' });
  assert.deepEqual(wrongSize.accessed, ['manifest', 'length']);
  const manifestDigest = JSON.parse(request).sha256;
  for (const digest of ['wrong', manifestDigest]) {
    const wrongScope = facts({ digest });
    await assert.rejects(rejectCompleteAgentDataChecksum(wrongScope.ports), { code: 'outside_scope' });
    assert.deepEqual(wrongScope.accessed, ['manifest', 'length', 'hash']);
  }
});
