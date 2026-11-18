import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  AppleV8StepsJsonPlanFailure,
  planAppleV8StepsJson,
} from '../dist/operations/apple-v8-steps-json-plan.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeSha256 = async chunks => hash(Buffer.concat(chunks));
const bytes = text => Buffer.from(text, 'utf8');
const raw = readFileSync(new URL('./fixtures/apple-v8-steps-json-plan-oracle-v1.json', import.meta.url));
assert.equal(hash(raw), '6c95b0e44087e1369f53a87c55673e482af21b68a687e49a57425be97bc72761');
const fixture = JSON.parse(raw);
const config = bytes(fixture.semantic_configuration_utf8);
const batch = bytes(fixture.semantic_batch_utf8);

function toRustPlan({ plan, artifactBytes }) {
  const [{ byte_count, sha256, ...identity }] = plan.items;
  return {
    ...plan,
    items: [{
      ...identity,
      content_base64: Buffer.from(artifactBytes).toString('base64'),
      byte_count,
      sha256,
    }],
  };
}

function ownFailure(code) {
  return error => {
    assert.ok(error instanceof AppleV8StepsJsonPlanFailure);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  };
}

test('Apple v8 captured input reproduces the raw native and Rust artifact plan', async () => {
  const expected = bytes(fixture.expected_plan_utf8);
  assert.equal(expected.length, 953);
  assert.equal(hash(expected), fixture.expected_plan_sha256);
  const result = await planAppleV8StepsJson(config, batch, fixture.request_id, fixture.folder, nativeSha256);
  assert.ok(result.artifactBytes instanceof Uint8Array);
  const plan = bytes(JSON.stringify(toRustPlan(result)));
  assert.deepEqual(plan, expected);
  assert.equal(hash(plan), fixture.expected_plan_sha256);
});

test('the plan uses semantic steps and byte-sized identity fields', async () => {
  const edited = JSON.parse(batch);
  edited.records[0].value.number.decimal = '9007199254740993';
  const requestId = 'm6-é';
  const inputs = [];
  const result = await planAppleV8StepsJson(config, bytes(JSON.stringify(edited)), requestId, fixture.folder,
    async chunks => {
      inputs.push(chunks.map(chunk => Buffer.from(chunk)));
      return nativeSha256(chunks);
    });
  assert.match(Buffer.from(result.artifactBytes).toString('utf8'), /"steps" : 9007199254740993\n/);
  assert.equal(result.plan.request_id, requestId);
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[0], [Buffer.from(result.artifactBytes)]);
  const [item] = result.plan.items;
  const fields = [requestId, result.plan.session_id, result.plan.profile, item.relative_path,
                 item.media_type, item.write_mode, item.sha256];
  const expectedIdentity = [bytes('healthmd.artifact_id.v1\0')];
  for (const field of fields) {
    const fieldBytes = bytes(field);
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(fieldBytes.length));
    expectedIdentity.push(length, fieldBytes);
  }
  assert.deepEqual(inputs[1], expectedIdentity);
  assert.equal(item.artifact_id, await nativeSha256(expectedIdentity));
});

test('folder, request identity and semantic scope refuse before hashing', async () => {
  let calls = 0;
  const unexpectedHash = async () => { calls++; return 'a'.repeat(64); };
  await assert.rejects(planAppleV8StepsJson(config, batch, fixture.request_id, '../Health', unexpectedHash),
    ownFailure('invalid_request'));
  await assert.rejects(planAppleV8StepsJson(config, new Uint8Array(4_097 - config.byteLength),
    fixture.request_id, fixture.folder, unexpectedHash), ownFailure('request_too_large'));
  for (const requestId of ['', 'folder/name', 'x\u0085', 'x\ud800', 'é'.repeat(65)]) {
    await assert.rejects(planAppleV8StepsJson(config, batch, requestId, fixture.folder, unexpectedHash),
      ownFailure('invalid_request'));
  }
  const changed = JSON.parse(config);
  changed.calendar_time_zone = 'America/Los_Angeles';
  await assert.rejects(
    planAppleV8StepsJson(bytes(JSON.stringify(changed)), batch, fixture.request_id, fixture.folder, unexpectedHash),
    { name: 'SemanticFailure', code: 'host_scope_unsupported', message: 'shadow operation is unsupported' });
  await assert.rejects(planAppleV8StepsJson(config, bytes('{'), fixture.request_id, fixture.folder, unexpectedHash),
    { name: 'SemanticFailure', code: 'invalid_semantic_batch', message: 'semantic batch is invalid' });
  assert.equal(calls, 0);
});

test('failed or malformed SHA results cannot produce a plan', async () => {
  const planWith = sha256 => planAppleV8StepsJson(config, batch, fixture.request_id, fixture.folder, sha256);
  await assert.rejects(planWith(async () => { throw new Error('native SHA provider data'); }), ownFailure('hash_unavailable'));
  await assert.rejects(planWith(async () => 'a'.repeat(64) + '\n'), ownFailure('hash_unavailable'));
  let calls = 0;
  await assert.rejects(planWith(async chunks => {
    calls++;
    return calls === 1 ? nativeSha256(chunks) : 'A'.repeat(64);
  }), ownFailure('hash_unavailable'));
  assert.equal(calls, 2);
});
