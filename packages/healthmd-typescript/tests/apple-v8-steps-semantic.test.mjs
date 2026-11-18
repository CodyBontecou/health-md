import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  createAndroidFrozenSdkSemanticSession,
  createAppleV8StepsSemanticSession,
  SemanticFailure,
} from '../dist/domain/android-frozen-sdk.js';
import { losslessJson } from '../dist/encoding/json.js';
import { exactScalars } from '../dist/encoding/numbers.js';

const fixtureBytes = readFileSync(new URL('./fixtures/apple-v8-steps-semantic-oracle-v1.json', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(fixtureBytes), 'cc84734d42860c1bc1179626d99a4cc1fe4457a72ce90ebbaf6699a688546e98');
const fixture = JSON.parse(fixtureBytes);
const deps = { json: losslessJson, scalars: exactScalars, yieldToHost: async () => {} };
const configuration = Buffer.from(fixture.semantic_configuration_utf8);
const batchBytes = Buffer.from(fixture.semantic_batch_utf8);
const ready = { isCancelled: () => false };

async function bytes(ast) {
  const chunks = [];
  await losslessJson.writeCanonical(ast, {
    async write(chunk) { chunks.push(Buffer.from(chunk)); },
  }, deps.yieldToHost);
  return Buffer.concat(chunks);
}

function outsideScope(error) {
  assert.ok(error instanceof SemanticFailure);
  assert.equal(error.code, 'host_scope_unsupported');
  assert.equal(error.message, 'shadow operation is unsupported');
  return true;
}

test('two Apple steps sessions match the exact native and independent Rust semantic bytes', async () => {
  for (const _ of [1, 2]) {
    const session = await createAppleV8StepsSemanticSession(configuration, deps);
    const result = await bytes(await session.processBatch(batchBytes, ready));
    assert.deepEqual(result, Buffer.from(fixture.semantic_result_utf8));
    assert.equal(result.length, 692);
    assert.equal(sha(result), fixture.semantic_result_sha256);
  }
});

test('Apple and Android session entry points enforce their independent profile limits', async () => {
  await assert.rejects(createAndroidFrozenSdkSemanticSession(configuration, deps), outsideScope);
  const config = JSON.parse(configuration);
  config.calendar_time_zone = 'America/Los_Angeles';
  await assert.rejects(createAppleV8StepsSemanticSession(Buffer.from(JSON.stringify(config)), deps), outsideScope);
});

test('refusing a broader Apple batch does not consume the single admitted batch', async () => {
  const session = await createAppleV8StepsSemanticSession(configuration, deps);
  const batch = JSON.parse(batchBytes);
  batch.records.push(batch.records[0]);
  await assert.rejects(session.processBatch(Buffer.from(JSON.stringify(batch)), ready), outsideScope);

  const result = await bytes(await session.processBatch(batchBytes, ready));
  assert.deepEqual(result, Buffer.from(fixture.semantic_result_utf8));
  await assert.rejects(session.processBatch(batchBytes, ready), { code: 'semantic_session_terminal' });
});
