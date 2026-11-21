import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  AppleV8SavedAllFourOverwriteFailure,
  planAppleV8SavedAllFourOverwrite,
} from '../dist/operations/apple-v8-saved-all-four-overwrite.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fixture = readFileSync(new URL('./fixtures/apple-v8-saved-all-four-overwrite-oracle-v1.json', import.meta.url));
assert.equal(sha(fixture), '41ebc66365b469fff35adb0271b2ae8a2120308dc3ffaba9f9e5ae2044f7024e');
const oracle = JSON.parse(fixture);
assert.equal(oracle.runtime_receipt_sha256, '058864d9ecd60ffb1b5532fa3bf91e6c5fd9bc341ce2726619dd20bde6ea70cd');
const request = Buffer.from(oracle.request_utf8);
const expected = JSON.parse(oracle.expected_plan_utf8);
assert.equal(sha(Buffer.from(oracle.expected_plan_utf8)), '9546f3b6d50d615776e3e6f18f0bca807079aa770a7b4a04268d51d51258532d');

function plannedWire({ plan, artifactBytes }) {
  return JSON.stringify({
    ...plan,
    items: plan.items.map(({ byte_count, sha256: digest, ...identity }, index) => ({
      ...identity, content_base64: Buffer.from(artifactBytes[index]).toString('base64'), byte_count, sha256: digest,
    })),
  });
}

function rejects(code) {
  return error => error instanceof AppleV8SavedAllFourOverwriteFailure && error.message === code && error.code === code;
}

function change(owner, name, modify) {
  const part = JSON.parse(owner[name]);
  modify(part);
  owner[name] = JSON.stringify(part);
}

test('one actual saved v8 native capture yields the exact original complete Rust wire plan', async () => {
  const offers = [];
  const result = await planAppleV8SavedAllFourOverwrite(request, async chunks => {
    const input = Buffer.concat(chunks);
    offers.push([input.length, sha(input)]);
    return offers.at(-1)[1];
  });
  assert.equal(plannedWire(result), oracle.expected_plan_utf8);
  assert.deepEqual(result.artifactBytes.map(body => Buffer.from(body)), expected.items.map(item => Buffer.from(item.content_base64, 'base64')));
  assert.deepEqual(offers, expected.items.flatMap((item, index) => [
    [item.byte_count, item.sha256], [[267, 261, 271, 277][index], item.artifact_id],
  ]));
});

test('sealed policy, crossed frame, and all three inconsistent native documents refuse before SHA', async () => {
  const cases = [
    owner => { owner.pin.core_source_revision = '97edd116e3ceb68492dd6f19111b948668970cc7'; },
    owner => { owner.session_id += '-other'; },
    owner => { owner.extension = 'not admitted'; },
    owner => change(owner, 'semantic_result', value => { value.days[0].values[0].value.number.decimal = '8501'; }),
    owner => change(owner, 'render_configuration', value => { value.write_mode = 'append'; }),
    owner => change(owner, 'render_configuration', value => { value.formats.reverse(); }),
    owner => change(owner, 'render_configuration', value => { value.paths.bases_suffix = ''; }),
    owner => change(owner, 'render_batch', value => { value.days[0].metrics[0].display_value = '8501'; }),
    owner => change(owner, 'render_batch', value => { value.days[0].profile_documents.csv_rows.at(-1).cells.push(''); }),
    owner => change(owner, 'render_batch', value => { value.days[0].profile_documents.json_root.entries[0].value.entries[0].value.decimal = '8501'; }),
    owner => change(owner, 'render_batch', value => { value.days[0].profile_documents.markdown_body.lines[2] = '8,501 steps'; }),
    owner => change(owner, 'render_batch', value => { value.days[0].bases_frontmatter_blocks.push({ key: 'unbound' }); }),
    owner => { owner.render_batch = owner.render_batch.replace('"batch_index":0', '"batch_index":0,"batch_index":0'); },
  ];
  let calls = 0;
  const hash = async () => { calls++; return '0'.repeat(64); };
  for (const mutate of cases) {
    const owner = JSON.parse(request);
    mutate(owner);
    await assert.rejects(planAppleV8SavedAllFourOverwrite(Buffer.from(JSON.stringify(owner)), hash), rejects('invalid_request'));
  }
  await assert.rejects(planAppleV8SavedAllFourOverwrite(Buffer.alloc(8193), hash), rejects('request_too_large'));
  const encodedWide = JSON.parse(request);
  encodedWide.semantic_batch = 'ñ'.repeat(2100);
  await assert.rejects(planAppleV8SavedAllFourOverwrite(Buffer.from(JSON.stringify(encodedWide)), hash), rejects('request_too_large'));
  assert.equal(calls, 0);
});

test('late native SHA refusal is sanitized and a fresh exact request still works', async () => {
  let calls = 0;
  await assert.rejects(planAppleV8SavedAllFourOverwrite(request, async chunks => {
    if (++calls === 8) throw Error('opaque host fault');
    return sha(Buffer.concat(chunks));
  }), rejects('hash_unavailable'));
  assert.equal(calls, 8);
  const immutableInput = Buffer.from(request);
  const next = planAppleV8SavedAllFourOverwrite(immutableInput, async chunks => sha(Buffer.concat(chunks)));
  immutableInput.fill(0);
  assert.equal(plannedWire(await next), oracle.expected_plan_utf8);
});
