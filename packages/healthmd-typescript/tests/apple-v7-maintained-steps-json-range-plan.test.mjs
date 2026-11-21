import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AppleV7HistoricalJsonPlanFailure } from '../dist/operations/apple-v7-historical-json-plan.js';
import {
  planAppleV7MaintainedStepsJson,
  planAppleV7MaintainedStepsJsonRange,
} from '../dist/operations/apple-v7-maintained-steps-json-plan.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = async chunks => sha(Buffer.concat(chunks));
const fixture = readFileSync(new URL('./fixtures/apple-v7-maintained-steps-json-range-oracle-v1.json', import.meta.url));
assert.equal(sha(fixture), 'a09c399a932326b38b6aee5e84825334ec6d4614255323fb5af6f09722171448');
const row = JSON.parse(fixture).case;
const request = Buffer.from(row.request_utf8);
const expected = Buffer.from(row.expected_plan_utf8);

function wire(result) {
  return Buffer.from(JSON.stringify({
    ...result.plan,
    items: result.plan.items.map(({ byte_count, sha256, ...identity }, index) => ({
      ...identity, content_base64: Buffer.from(result.artifactBytes[index]).toString('base64'), byte_count, sha256,
    })),
  }));
}

function failsWith(code) {
  return error => error instanceof AppleV7HistoricalJsonPlanFailure
    && error.code === code && error.message === code;
}

function tamper(key, mutate) {
  const outer = JSON.parse(request);
  const inner = JSON.parse(outer[key]);
  mutate(inner);
  outer[key] = JSON.stringify(inner);
  return Buffer.from(JSON.stringify(outer));
}

test('saved v7 two-day JSON range matches the exact Rust output and ordered hash inputs', async () => {
  assert.equal(sha(request), row.request_sha256);
  assert.equal(sha(expected), row.expected_plan_sha256);
  assert.equal(expected.length, 1723);
  const offers = [];
  const result = await planAppleV7MaintainedStepsJsonRange(request, async chunks => {
    const bytes = Buffer.concat(chunks);
    offers.push(bytes);
    return sha(bytes);
  });
  assert.deepEqual(wire(result), expected);
  assert.equal(result.plan.total_byte_count, 713);
  assert.deepEqual(result.plan.items.map(item => item.relative_path), row.owner_dates.map(day => `Health/${day}.json`));
  assert.deepEqual(result.artifactBytes.map(body => JSON.parse(Buffer.from(body)).activity.steps), [8500, 0]);
  assert.deepEqual(offers.map(bytes => bytes.length), row.hash_offer_byte_counts);
  assert.deepEqual(offers.map(sha), row.hash_offer_sha256);
  for (const [index, item] of result.plan.items.entries()) {
    assert.deepEqual(offers[index * 2], Buffer.from(result.artifactBytes[index]));
    const preimage = [Buffer.from('healthmd.artifact_id.v1\0')];
    for (const value of [result.plan.request_id, result.plan.session_id, result.plan.profile,
      item.relative_path, item.media_type, item.write_mode, item.sha256]) {
      const field = Buffer.from(value);
      const length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(field.length));
      preimage.push(length, field);
    }
    assert.deepEqual(offers[index * 2 + 1], Buffer.concat(preimage));
  }
});

test('admits only matching, ordered adjacent days with complete v7 documents before hashing', async () => {
  const malformed = [
    Buffer.from([0xff]), Buffer.from('{'),
    Buffer.from('{"request_id":"m6-request",' + row.request_utf8.slice(1)),
    Buffer.from(row.request_utf8.replace('"version":1', '"version":1,"generate_range_summary":true')),
    Buffer.from(row.request_utf8.replace('healthmd.private_apple_v7_maintained_steps_json_range', 'healthmd.private_apple_v7_maintained_steps_json')),
    Buffer.from(row.request_utf8.replaceAll('2026-03-16', '2026-03-17')),
    Buffer.from(row.request_utf8.replaceAll('2026-03-16', '2026-03-15')),
    tamper('semantic_result', frame => { frame.days.reverse(); }),
    tamper('semantic_result', frame => { frame.records_accepted = 1; }),
    tamper('render_configuration', frame => { frame.write_mode = 'update'; }),
    tamper('render_configuration', frame => { frame.request_id = 'crossed-request'; }),
    tamper('render_batch', frame => { frame.session_id = 'crossed-session'; }),
    tamper('render_batch', frame => { frame.days.reverse(); }),
    tamper('render_batch', frame => { frame.days.pop(); }),
    tamper('render_batch', frame => { frame.days[1].profile_documents.json_root.entries[0].value.entries[0].value.decimal = '1'; }),
  ];
  let offers = 0;
  const noHash = async () => { offers++; return '0'.repeat(64); };
  for (const value of malformed) {
    await assert.rejects(planAppleV7MaintainedStepsJsonRange(value, noHash), failsWith('invalid_request'));
  }
  const outer = JSON.parse(request);
  outer.render_batch = ' '.repeat(4097);
  await assert.rejects(planAppleV7MaintainedStepsJsonRange(Buffer.from(JSON.stringify(outer)), noHash),
    failsWith('request_too_large'));
  await assert.rejects(planAppleV7MaintainedStepsJsonRange(Buffer.alloc(8193), noHash), failsWith('request_too_large'));
  await assert.rejects(planAppleV7MaintainedStepsJson(request, noHash), failsWith('invalid_request'));
  assert.equal(offers, 0);
});

test('each corrupt native hash aborts the range without returning a partial plan and permits recovery', async () => {
  for (let failAt = 1; failAt <= 4; failAt++) {
    let calls = 0;
    await assert.rejects(planAppleV7MaintainedStepsJsonRange(request, chunks =>
      ++calls === failAt ? Promise.resolve('A'.repeat(64)) : hash(chunks)), failsWith('hash_unavailable'));
    assert.equal(calls, failAt);
  }
  assert.deepEqual(wire(await planAppleV7MaintainedStepsJsonRange(request, hash)), expected);
});
