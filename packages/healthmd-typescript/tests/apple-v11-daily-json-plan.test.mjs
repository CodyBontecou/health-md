import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planAppleV11DailyJson } from '../dist/operations/internal/apple-v11-daily-json-plan.js';

const fixture = readFileSync(new URL(
  '../../../apps/apple/Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-daily-json-render-oracle-v1.json',
  import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(fixture), 'e2584b2ed605b8eb18b8638e387fd2c8b7150914d48525bdb2be37b0be66f2cb');
const { cases } = JSON.parse(fixture);
const formatsFixture = readFileSync(new URL(
  '../../../apps/apple/Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-daily-formats-oracle-v1.json',
  import.meta.url));
assert.equal(sha(formatsFixture), '87bb37c8094c27d20f7c95add79fae4e7b815025e81c0cb1871326e0c30c8bd2');
const formatCases = JSON.parse(formatsFixture).cases;
const active = { isCancelled: () => false };
const encode = value => Buffer.from(JSON.stringify(value));
const valid = () => JSON.parse(cases[0].request_utf8);
const hash = async chunks => sha(Buffer.concat(chunks));

test('native Apple v11 daily formats preserve exact Rust bodies, paths, identities and hash order', async () => {
  assert.deepEqual(cases.map(({ name }) => name), ['daily-complete-split', 'daily-fold-filtered', 'daily-empty']);
  assert.deepEqual(formatCases.map(({ name }) => name),
    ['daily-four-formats', 'daily-custom-without-metadata', 'daily-fold-organized', 'daily-four-empty']);
  for (const { name, request_utf8, native } of [...cases, ...formatCases]) {
    const offers = [];
    const result = await planAppleV11DailyJson(Buffer.from(request_utf8), async chunks => {
      const digest = await hash(chunks);
      offers.push(digest);
      return digest;
    }, active);
    const { items, ...header } = native;
    const expectedBodies = [];
    const expectedItems = items.map(({ content_base64, ...item }) => {
      expectedBodies.push(Buffer.from(content_base64, 'base64'));
      return item;
    });
    assert.deepEqual(result.plan, { ...header, items: expectedItems }, name);
    assert.deepEqual(result.artifactBytes.map(bytes => Buffer.from(bytes)), expectedBodies, name);
    assert.deepEqual(offers, expectedItems.flatMap(item => [item.sha256, item.artifact_id]), name);
  }
});

test('combined daily planning refuses misplaced details, crossed paths and malformed settings before hashing', async () => {
  const faults = [
    body => { body.days[0].paths.markdown = body.days[0].paths.obsidian_bases; },
    body => { body.days[0].paths.csv = 'Health/entry.md'; },
    body => { body.days[0].presentation.native_details.csv_rows[0].date = '2027-02-01'; },
    body => { body.presentation.formats = ['csv', 'json', 'json']; },
    body => { body.presentation.markdown.custom_template = '{{#activity}}broken'; },
    body => { body.days[0].presentation.metrics.push(body.days[0].presentation.metrics[0]); },
  ];
  const unexpected = () => assert.fail('invalid input reached hashing');
  for (const change of faults) {
    const request = JSON.parse(formatCases[0].request_utf8);
    change(request);
    await assert.rejects(planAppleV11DailyJson(encode(request), unexpected, active), { message: 'invalid_daily_json_request' });
  }
});

test('native Apple v11 ordered JSON rejects crossed captures and unsafe documents before hashing', async () => {
  const faults = [
    value => { value.registry_sha256 = '0'.repeat(64); },
    value => { value.calendar_timezone = 'America/New_York'; },
    value => { value.write_mode = 'append'; },
    value => { value.days[1].owner_date = value.days[0].owner_date; },
    value => { value.days[0].relative_path = 'Health/../daily.json'; },
    value => {
      value.days[0].relative_path = 'Health/Å.json';
      value.days[1].relative_path = 'health/Å.json';
    },
    value => { value.days[0].json_root.entries.push(value.days[0].json_root.entries[0]); },
    value => { value.days[0].json_root.entries[0].key = 'Σ'; },
    value => { value.days[0].json_root.entries[0].value = { value_type: 'number', decimal: '1e99999' }; },
  ];
  const unexpected = () => assert.fail('invalid input reached hashing');
  for (const change of faults) {
    const request = valid();
    change(request);
    await assert.rejects(planAppleV11DailyJson(encode(request), unexpected, active), { message: 'invalid_daily_json_request' });
  }
  await assert.rejects(planAppleV11DailyJson(Buffer.alloc(2 * 1024 * 1024 + 1), unexpected, active),
    { message: 'invalid_daily_json_request' });
  await assert.rejects(planAppleV11DailyJson(Buffer.from('{"profile":"crossed",' + cases[0].request_utf8.slice(1)),
    unexpected, active), { message: 'invalid_daily_json_request' });
});

test('native Apple v11 ordered JSON never returns a partial plan after cancellation or hash refusal', async () => {
  let cancelled = false;
  let offers = 0;
  await assert.rejects(planAppleV11DailyJson(encode(valid()), async chunks => {
    if (++offers === 4) cancelled = true;
    return hash(chunks);
  }, { isCancelled: () => cancelled }), { message: 'cancelled' });
  assert.equal(offers, 4);
  await assert.rejects(planAppleV11DailyJson(encode(valid()), async () => 'invalid digest', active),
    { message: 'hash_unavailable' });
  assert.equal((await planAppleV11DailyJson(encode(valid()), hash, active)).plan.items.length, 3);
});
