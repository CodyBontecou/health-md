import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  planAppleV8StepsJson,
  planAppleV8StepsJsonAndMarkdown,
} from '../dist/operations/apple-v8-steps-json-plan.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeSha256 = async chunks => hash(Buffer.concat(chunks));
const bytes = text => Buffer.from(text, 'utf8');
const raw = readFileSync(new URL('./fixtures/apple-v8-steps-json-markdown-plan-oracle-v1.json', import.meta.url));
assert.equal(hash(raw), '46e8fa8d24bfadc032c1dd2a7f9f84cd19baff36db0e9c3dfa6857b8db5a68e0');
const { actual, synthetic_controls: controls } = JSON.parse(raw);

function planWith(
  document,
  sha256 = nativeSha256,
  { folder = actual.folder, batch = actual.semantic_batch_utf8 } = {},
) {
  return planAppleV8StepsJsonAndMarkdown(bytes(actual.semantic_configuration_utf8), bytes(batch),
    actual.request_id, folder, document, sha256);
}

function assertRustPlan({ plan, artifactBytes }, expectedPlanText, expectedPlanDigest) {
  const expectedBytes = bytes(expectedPlanText);
  assert.equal(hash(expectedBytes), expectedPlanDigest);
  const expected = JSON.parse(expectedPlanText);
  assert.equal(artifactBytes.length, expected.items.length);
  const items = plan.items.map(({ byte_count, sha256, ...identity }, index) => {
    const body = artifactBytes[index];
    assert.ok(body instanceof Uint8Array);
    const actualBody = Buffer.from(body);
    const expectedItem = expected.items[index];
    assert.deepEqual(actualBody, Buffer.from(expectedItem.content_base64, 'base64'));
    assert.equal(body.byteLength, byte_count);
    assert.equal(hash(body), sha256);
    return { ...identity, content_base64: actualBody.toString('base64'), byte_count, sha256 };
  });
  const result = bytes(JSON.stringify({ ...plan, items }));
  assert.deepEqual(result, expectedBytes);
  assert.equal(hash(result), expectedPlanDigest);
}

test('actual Swift input produces the two ordered v8 artifacts and full Rust plan bytes', async () => {
  const hashes = [];
  const result = await planWith(actual.native_document, async chunks => {
    hashes.push(chunks.map(chunk => Buffer.from(chunk)));
    return nativeSha256(chunks);
  });
  assert.equal(bytes(actual.expected_plan_utf8).length, 1897);
  assert.equal(actual.expected_plan_sha256, '33243de990d2eb236b66761ed735326b43f3e0e23725b8f90fce76901104248b');
  assertRustPlan(result, actual.expected_plan_utf8, actual.expected_plan_sha256);

  const items = result.plan.items;
  assert.deepEqual(items.map(item => item.relative_path), ['Health/2026-03-15.json', 'Health/2026-03-15.md']);
  assert.deepEqual(items.map(item => item.byte_count), [358, 480]);
  assert.deepEqual(items.map(item => item.sha256), [
    '6e717f14acf8291a9f02a1ed8d458bd95e2dd6d27d1a36f60707c00be4cc468d',
    'd1ebd094cb73c82028eae96d452a5ec8718dac8c4d5ba09f4506756d1b9e0157',
  ]);
  assert.equal(hashes.length, 4);
  for (const [index, item] of items.entries()) {
    assert.deepEqual(hashes[index * 2], [Buffer.from(result.artifactBytes[index])]);
    const fields = [actual.request_id, result.plan.session_id, result.plan.profile,
      item.relative_path, item.media_type, item.write_mode, item.sha256];
    const expectedIdentity = [bytes('healthmd.artifact_id.v1\0')];
    for (const field of fields) {
      const fieldBytes = bytes(field);
      const length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(fieldBytes.length));
      expectedIdentity.push(length, fieldBytes);
    }
    assert.deepEqual(hashes[index * 2 + 1], expectedIdentity);
    assert.equal(item.artifact_id, await nativeSha256(expectedIdentity));
  }

  const jsonOnly = await planAppleV8StepsJson(bytes(actual.semantic_configuration_utf8),
    bytes(actual.semantic_batch_utf8), actual.request_id, actual.folder, nativeSha256);
  assert.deepEqual(result.plan.items[0], jsonOnly.plan.items[0]);
  assert.deepEqual(result.artifactBytes[0], jsonOnly.artifactBytes);
});

for (const control of controls) {
  test(`independent Rust Markdown line control: ${control.id}`, async () => {
    assertRustPlan(await planWith(control.native_document), control.expected_plan_utf8, control.expected_plan_sha256);
  });
}

test('the Markdown body is owned before the first asynchronous boundary', async () => {
  const document = structuredClone(actual.native_document);
  const pending = planWith(document);
  document.lines.splice(0, document.lines.length, 'changed');
  document.trailing_newline = !document.trailing_newline;
  assertRustPlan(await pending, actual.expected_plan_utf8, actual.expected_plan_sha256);
});

test('malformed and oversized Markdown and invalid capture boundaries refuse before hashing', async () => {
  let count = 0;
  const forbiddenHash = async () => { count++; return 'a'.repeat(64); };
  for (const document of [
    null,
    { lines: [] },
    { lines: [], trailing_newline: 'true' },
    { lines: [], trailing_newline: false, format: 'markdown' },
    Object.create({ lines: [], trailing_newline: false }),
    { lines: [1], trailing_newline: false },
    { lines: ['unsplit\nline'], trailing_newline: false },
    { lines: ['bad\0line'], trailing_newline: false },
    { lines: ['\ud800'], trailing_newline: false },
  ]) {
    await assert.rejects(planWith(document, forbiddenHash),
      { name: 'AppleV8StepsMarkdownFailure', code: 'invalid_request', message: 'invalid_request' });
  }
  for (const line of ['👟'.repeat(1100), 'a'.repeat(3900)]) {
    await assert.rejects(planWith({ lines: [line], trailing_newline: true }, forbiddenHash),
      { name: 'AppleV8StepsMarkdownFailure', code: 'request_too_large', message: 'request_too_large' });
  }
  await assert.rejects(planWith(actual.native_document, forbiddenHash, { folder: '../Health' }),
    { name: 'AppleV8StepsJsonPlanFailure', code: 'invalid_request', message: 'invalid_request' });
  await assert.rejects(planWith(actual.native_document, forbiddenHash, { batch: '{' }),
    { name: 'SemanticFailure', code: 'invalid_semantic_batch', message: 'semantic batch is invalid' });
  assert.equal(count, 0);
});

test('the mixed plan admits the exact UTF-8 Markdown artifact limit', async () => {
  const empty = controls.find(control => control.id === 'native-empty-body');
  const header = Buffer.from(JSON.parse(empty.expected_plan_utf8).items[1].content_base64, 'base64');
  const limit = 4096;
  const line = 'é'.repeat(Math.floor((limit - header.length) / 2)) + 'x';
  assert.equal(bytes(line).length, limit - header.length);
  const { plan, artifactBytes: [, markdown] } = await planWith({ lines: [line], trailing_newline: false });
  assert.equal(markdown.byteLength, limit);
  assert.deepEqual(Buffer.from(markdown), Buffer.concat([header, bytes(line)]));
  assert.equal(plan.items[1].byte_count, limit);
  assert.equal(plan.items[1].sha256, hash(markdown));
});

test('a malformed fourth digest refuses the entire mixed plan', async () => {
  let count = 0;
  await assert.rejects(planWith(actual.native_document, async chunks => {
    count++;
    return count === 4 ? 'A'.repeat(64) : nativeSha256(chunks);
  }), { name: 'AppleV8StepsJsonPlanFailure', code: 'hash_unavailable', message: 'hash_unavailable' });
  assert.equal(count, 4);
  assertRustPlan(await planWith(actual.native_document), actual.expected_plan_utf8, actual.expected_plan_sha256);
});
