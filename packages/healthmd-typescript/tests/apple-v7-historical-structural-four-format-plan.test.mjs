import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  planAppleV7HistoricalFourFormats,
  planAppleV7HistoricalStructuralFourFormats,
} from '../dist/operations/apple-v7-historical-four-format-plan.js';
import { AppleV7HistoricalJsonPlanFailure } from '../dist/operations/apple-v7-historical-json-plan.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = async chunks => sha(Buffer.concat(chunks));
const oracleBytes = readFileSync(new URL('./fixtures/apple-v7-historical-structural-four-format-oracle-v1.json', import.meta.url));
assert.equal(sha(oracleBytes), 'db56468fb279964a4b71b8c3ab9014a6df43595a34bacecaaba2204be3dee9a1');
const oracle = JSON.parse(oracleBytes);
assert.equal(oracle.schema, 'healthmd.test_apple_v7_historical_structural_four_format_v1');
assert.deepEqual(oracle.cases.map(row => row.id), ['archive-control', 'zero-year-end', 'int-max-leap-day']);
const [control, zero, max] = oracle.cases;
const names = ['csv', 'json_markdown', 'bases'];
const encode = value => Buffer.from(JSON.stringify(value));

function failure(code) {
  return error => {
    assert.ok(error instanceof AppleV7HistoricalJsonPlanFailure);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  };
}

function serialize(actual) {
  return encode({
    ...actual.plan,
    items: actual.plan.items.map(({ byte_count, sha256, ...identity }, index) => ({
      ...identity, content_base64: Buffer.from(actual.artifactBytes[index]).toString('base64'), byte_count, sha256,
    })),
  });
}

function change(request, selection, mutate) {
  const outer = JSON.parse(request);
  for (const name of selection) {
    const child = JSON.parse(outer[name]);
    mutate(child);
    outer[name] = JSON.stringify(child);
  }
  return encode(outer);
}

test('qualified structural comparison matches three native four-format plans and eight SHA offers each', async () => {
  for (const [caseIndex, row] of oracle.cases.entries()) {
    const request = Buffer.from(row.request_utf8);
    const expected = Buffer.from(row.expected_plan_utf8);
    assert.equal(sha(request), row.request_sha256);
    assert.equal(sha(expected), row.expected_plan_sha256);
    const offers = [];
    const actual = await planAppleV7HistoricalStructuralFourFormats(request, async chunks => {
      const input = Buffer.concat(chunks);
      offers.push(input);
      return sha(input);
    });
    assert.deepEqual(serialize(actual), expected);
    assert.equal(expected.length, [4123, 4091, 4221][caseIndex]);
    assert.deepEqual(offers.map(input => input.length), row.hash_offer_bytes);
    assert.deepEqual(offers.map(sha), row.hash_offer_sha256);
    for (const [index, item] of actual.plan.items.entries()) {
      assert.deepEqual(offers[index * 2], Buffer.from(actual.artifactBytes[index]));
      const preimage = [Buffer.from('healthmd.artifact_id.v1\0')];
      for (const text of [actual.plan.request_id, actual.plan.session_id, actual.plan.profile,
        item.relative_path, item.media_type, item.write_mode, item.sha256]) {
        const field = Buffer.from(text);
        const length = Buffer.alloc(8);
        length.writeBigUInt64BE(BigInt(field.length));
        preimage.push(length, field);
      }
      assert.deepEqual(offers[index * 2 + 1], Buffer.concat(preimage));
      assert.equal(sha(offers[index * 2 + 1]), item.artifact_id);
    }
  }
});

test('legacy four-format scope and archived wire are independent of the new schema', async () => {
  for (const row of oracle.cases) {
    const outer = JSON.parse(row.request_utf8);
    const { schema, ...legacy } = outer;
    await assert.rejects(planAppleV7HistoricalStructuralFourFormats(encode(legacy), hash), failure('invalid_request'));
    await assert.rejects(planAppleV7HistoricalFourFormats(encode({ schema, ...legacy }), hash), failure('invalid_request'));
    if (row === control) {
      assert.deepEqual(serialize(await planAppleV7HistoricalFourFormats(encode(legacy), hash)),
        Buffer.from(row.expected_plan_utf8));
    } else {
      await assert.rejects(planAppleV7HistoricalFourFormats(encode(legacy), hash), failure('invalid_request'));
    }
  }
});

test('crossed tuples and each malformed presentation refuse before native hashing', async () => {
  const crossed = { ...JSON.parse(zero.request_utf8), bases: JSON.parse(max.request_utf8).bases };
  const malformed = [
    encode(crossed),
    change(zero.request_utf8, ['csv'], child => { child.csv_presentation.csv_rows = []; }),
    change(zero.request_utf8, ['json_markdown'], child => { child.markdown_presentation.title = '2026-12-30'; }),
    change(zero.request_utf8, ['bases'], child => { child.bases_presentation.bases_frontmatter_blocks = [{ key: 'extra' }]; }),
    change(zero.request_utf8, ['bases'], child => { child.bases_presentation.metrics[0].display_value = '1'; }),
    change(zero.request_utf8, ['bases'], child => { child.session_id = 'crossed-session'; }),
    change(zero.request_utf8, ['bases'], child => { child.registry_version = 2; }),
    change(zero.request_utf8, names, child => { child.profile = 'apple_health_data_v11'; }),
    change(zero.request_utf8, names, child => { child.engine = 'rust'; }),
    Buffer.from('{"schema":"healthmd.apple_v7_structural_four_format_comparison",' + zero.request_utf8.slice(1)),
    Buffer.from([0xff]),
  ];
  let offers = 0;
  const noHash = async () => { offers++; return '0'.repeat(64); };
  for (const input of malformed) {
    await assert.rejects(planAppleV7HistoricalStructuralFourFormats(input, noHash), failure('invalid_request'));
  }
  await assert.rejects(planAppleV7HistoricalStructuralFourFormats(Buffer.alloc(6145), noHash),
    failure('request_too_large'));
  const oversizeChild = { ...JSON.parse(zero.request_utf8), bases: ' '.repeat(2049) };
  assert.ok(encode(oversizeChild).length < 6144);
  await assert.rejects(planAppleV7HistoricalStructuralFourFormats(encode(oversizeChild), noHash),
    failure('request_too_large'));
  assert.equal(offers, 0);
});

test('illegal civil days and noncanonical or unsupported metric numbers refuse before hashing', async () => {
  let offers = 0;
  const noHash = async () => { offers++; return '0'.repeat(64); };
  for (const owner_date of ['2027-02-29', '2028-2-29', '2028-02-30', '0000-01-01', '9999-01-01']) {
    await assert.rejects(planAppleV7HistoricalStructuralFourFormats(
      change(zero.request_utf8, names, child => { child.owner_date = owner_date; }), noHash), failure('invalid_request'));
  }
  for (const steps_decimal of ['-1', '-0', '00', '0\n', '9223372036854775808']) {
    await assert.rejects(planAppleV7HistoricalStructuralFourFormats(
      change(zero.request_utf8, names, child => { child.steps_decimal = steps_decimal; }), noHash), failure('invalid_request'));
  }
  for (const body_fat_percent_bits of ['3fe0000000000000\n', '3FE0000000000000', '4034000000000000',
    '3fd0000000000000', '8000000000000000', '7ff0000000000000']) {
    await assert.rejects(planAppleV7HistoricalStructuralFourFormats(
      change(zero.request_utf8, names, child => { child.body_fat_percent_bits = body_fat_percent_bits; }), noHash),
    failure('invalid_request'));
  }
  assert.equal(offers, 0);
});

test('a corrupt native digest at any exchange returns no partial plan and allows recovery', async () => {
  const request = Buffer.from(max.request_utf8);
  for (let corruptAt = 1; corruptAt <= 8; corruptAt++) {
    let offers = 0;
    await assert.rejects(planAppleV7HistoricalStructuralFourFormats(request, chunks =>
      ++offers === corruptAt ? Promise.resolve('0'.repeat(64) + '\n') : hash(chunks)), failure('hash_unavailable'));
    assert.equal(offers, corruptAt);
  }
  const recovered = await planAppleV7HistoricalStructuralFourFormats(request, hash);
  assert.deepEqual(serialize(recovered), Buffer.from(max.expected_plan_utf8));
});
