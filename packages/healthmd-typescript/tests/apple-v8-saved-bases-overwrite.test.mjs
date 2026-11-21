import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { planAppleV8FallbackBases } from '../dist/operations/apple-v8-fallback-bases-plan.js';
import {
  AppleV8SavedBasesOverwriteFailure,
  planAppleV8SavedBasesOverwrite,
} from '../dist/operations/apple-v8-saved-bases-overwrite.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeSha = async chunks => sha(Buffer.concat(chunks));
const fixtureBytes = readFileSync(new URL('./fixtures/apple-v8-saved-bases-overwrite-oracle-v1.json', import.meta.url));
assert.equal(sha(fixtureBytes), 'ad360f348cc64a2db88e860994cd942642d99d32582f7bc9cee2ac843d3c6170');
const oracle = JSON.parse(fixtureBytes);
assert.equal(oracle.schema, 'healthmd.migration_apple_v8_saved_bases_overwrite_oracle');
assert.equal(oracle.version, 1);
assert.equal(oracle.formal_receipt_sha256, 'f6c8f34133a1b692b66bf920a40f52e9c0216bec9700a6305a106a87f5edcfc7');
assert.equal(oracle.native_capture_sha256, '52b30557ce73d939ebf874d000a090a5874ca6dc22b41d5ecc0b267eee03fbc9');
const expected = JSON.parse(oracle.expected_plan_utf8);
const [artifact] = expected.items;
const body = Buffer.from(artifact.content_base64, 'base64');
const request = Buffer.from(oracle.request_utf8, 'utf8');
const input = JSON.parse(oracle.request_utf8);

function exactWire({ plan, artifactBytes }) {
  const [{ byte_count, sha256: digest, ...identity }] = plan.items;
  return JSON.stringify({ ...plan, items: [{
    ...identity, content_base64: Buffer.from(artifactBytes).toString('base64'), byte_count, sha256: digest,
  }] });
}
function reject(code) {
  return error => error instanceof AppleV8SavedBasesOverwriteFailure && error.message === code && error.code === code;
}
function changeFrame(envelope, name, mutate) {
  const frame = JSON.parse(envelope[name]);
  mutate(frame);
  envelope[name] = JSON.stringify(frame);
}
function serialized(envelope) {
  return Buffer.from(JSON.stringify(envelope), 'utf8');
}

test('saved v8 Bases overwrite matches both native captures and raw retained Rust plan bytes', async () => {
  const seen = [];
  const out = await planAppleV8SavedBasesOverwrite(request, async chunks => {
    seen.push(chunks.map(chunk => Buffer.from(chunk)));
    return nativeSha(chunks);
  });
  assert.equal(exactWire(out), oracle.expected_plan_utf8);
  assert.equal(Buffer.byteLength(oracle.expected_plan_utf8), 1157);
  assert.equal(sha(oracle.expected_plan_utf8), '91fb263acf479aa36c6d6b6c0241ae181675335dce904b7361a4bc56e662b9b9');
  assert.deepEqual(Buffer.from(out.artifactBytes), body);
  assert.equal(body.length, 466);
  assert.equal(sha(body), '67bbe7a0f3515ad0d6ba28e9efea6b2157240a7c259c751fad3e1faaf734c835');
  assert.equal(artifact.artifact_id, 'dc6af94c9b92e45e41dec9833e862a22119d563cae5140c8f42d43ccebd369eb');
  const fields = [input.request_id, input.session_id, expected.profile,
    'Health/Bases/2026-07-25.md', 'text/markdown; charset=utf-8', 'overwrite', artifact.sha256];
  const identity = [Buffer.from('healthmd.artifact_id.v1\0')];
  for (const field of fields) {
    const bytes = Buffer.from(field);
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(bytes.length));
    identity.push(length, bytes);
  }
  assert.deepEqual(seen, [[body], identity]);
});

test('saved v8 Bases rejects unrelated authority, archive UPDATE and crossed owner frames before any hash', async () => {
  let hashes = 0;
  const never = async () => { hashes++; return 'a'.repeat(64); };
  const mutations = [
    wire => { wire.pin.engine = 'rust'; },
    wire => { wire.pin.profile = 'apple_health_data_v11'; },
    wire => { wire.pin.render_profile_revision = 1; },
    wire => { wire.pin.core_source_revision = '6b00bc3880198600130e1cf62b8f8a93494488cc'; },
    wire => { wire.request_id = 'crossed-request'; },
    wire => { wire.session_id = 'crossed-session'; },
    wire => { wire.pin.calendar_time_zone = 'UTC'; },
    wire => changeFrame(wire, 'semantic_configuration', f => { f.selected_selection_ids.reverse(); }),
    wire => changeFrame(wire, 'semantic_batch', f => { f.records[0].start.nanoseconds = 1; }),
    wire => changeFrame(wire, 'semantic_batch', f => { f.records[0].value.number.decimal = '1235'; }),
    wire => changeFrame(wire, 'semantic_result', f => { f.days[0].values[1].value.number.bits = '4034800000000001'; }),
    wire => changeFrame(wire, 'render_configuration', f => { f.write_mode = 'update'; }),
    wire => changeFrame(wire, 'render_configuration', f => { f.paths.base_directory = '../Health'; }),
    wire => changeFrame(wire, 'render_configuration', f => { f.custom_frontmatter.fixture = 'true'; }),
    wire => changeFrame(wire, 'render_batch', f => { f.days[0].owner_date = '2026-07-26'; }),
    wire => changeFrame(wire, 'render_batch', f => { f.days[0].profile_documents.markdown_body = {}; }),
    wire => changeFrame(wire, 'render_batch', f => { f.days[0].archive_diagnostics = null; }),
    wire => changeFrame(wire, 'render_batch', f => { f.days[0].metrics[0].unit = 'count'; }),
    wire => { wire.render_batch = wire.render_batch.replace('"public_value":1234', '"public_value":1234.0'); },
    wire => { wire.render_batch = wire.render_batch.replace('"batch_index":0', '"batch_index":0,"batch_index":0'); },
  ];
  for (const mutate of mutations) {
    const copy = structuredClone(input);
    mutate(copy);
    await assert.rejects(planAppleV8SavedBasesOverwrite(serialized(copy), never), reject('invalid_request'));
  }
  await assert.rejects(planAppleV8SavedBasesOverwrite(Buffer.from('{"schema":'), never), reject('invalid_request'));
  await assert.rejects(planAppleV8SavedBasesOverwrite(Buffer.from([0x22, 0xed, 0xa0, 0x80, 0x22]), never), reject('invalid_request'));
  await assert.rejects(planAppleV8SavedBasesOverwrite(Buffer.alloc(8193), never), reject('request_too_large'));
  const oversizedFrame = { ...input, render_batch: 'é'.repeat(1025) };
  await assert.rejects(planAppleV8SavedBasesOverwrite(serialized(oversizedFrame), never), reject('request_too_large'));
  const archivedWire = Buffer.from(`{"configuration":${input.render_configuration},"semantic_result":${input.semantic_result},"batch":${input.render_batch}}`);
  await assert.rejects(planAppleV8FallbackBases(archivedWire, never), { code: 'invalid_request' });
  assert.equal(hashes, 0);
});

test('copied frames and hash failure retain no partial saved overwrite and permit recovery', async () => {
  const copy = Buffer.from(request);
  const pending = planAppleV8SavedBasesOverwrite(copy, nativeSha);
  copy.fill(0);
  assert.equal(exactWire(await pending), oracle.expected_plan_utf8);
  await assert.rejects(planAppleV8SavedBasesOverwrite(request, async () => { throw Error('private host diagnostic'); }),
    reject('hash_unavailable'));
  let offers = 0;
  await assert.rejects(planAppleV8SavedBasesOverwrite(request, async chunks => {
    offers++;
    return offers === 1 ? nativeSha(chunks) : 'A'.repeat(64);
  }), reject('hash_unavailable'));
  assert.equal(offers, 2);
  assert.equal(exactWire(await planAppleV8SavedBasesOverwrite(request, nativeSha)), oracle.expected_plan_utf8);
});
