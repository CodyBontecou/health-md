import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  AppleV8SavedAllFourUTCDateFailure,
  planAppleV8SavedAllFourUTCDateOverwrite as plan,
} from '../dist/operations/internal/apple-v8-saved-all-four-utc-date-overwrite.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function fixture(name, digest) {
  const bytes = readFileSync(new URL(`fixtures/${name}.json`, import.meta.url));
  assert.equal(sha(bytes), digest);
  return JSON.parse(bytes);
}
const base = fixture('apple-v8-saved-all-four-overwrite-oracle-v1',
  '41ebc66365b469fff35adb0271b2ae8a2120308dc3ffaba9f9e5ae2044f7024e');
const variants = fixture('apple-v8-saved-all-four-utc-owner-dates-oracle-v1',
  '551fe81de305db3f210364bb731a7ad9c427b2dd958ad868d956bf1a9f1f9712');
assert.equal(variants.base_fixture_sha256, '41ebc66365b469fff35adb0271b2ae8a2120308dc3ffaba9f9e5ae2044f7024e');
assert.equal(variants.rust_oracle_sha256, '0ca27ab54ec34ab28e923f14f09b4d60e51d1f820ea98b0d72d3ccb8363dd5c5');
const cases = [{ owner_date: '2026-03-15', ...base }, ...variants.cases];
const digestPlan = [
  '9546f3b6d50d615776e3e6f18f0bca807079aa770a7b4a04268d51d51258532d',
  'e2965c8419bfcd139149d3e7ad46c09650313e08efd959f166d7c2786e6179ba',
  '2a28f7b24fcbc5487a9b2ba11f025e9802532b3838513eaafcaf759ebb80f6a2',
];

function phaseOffers(raw) {
  return raw.items.flatMap(item => {
    const fields = [raw.request_id, raw.session_id, raw.profile, item.relative_path, item.media_type, item.write_mode, item.sha256];
    const identity = Buffer.concat([Buffer.from('healthmd.artifact_id.v1\0'), ...fields.flatMap(value => {
      const buffer = Buffer.from(value);
      const length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(buffer.length));
      return [length, buffer];
    })]);
    assert.equal(sha(identity), item.artifact_id);
    const payload = Buffer.from(item.content_base64, 'base64');
    assert.equal(sha(payload), item.sha256);
    assert.equal(payload.length, item.byte_count);
    return [payload, identity];
  });
}

function wire({ plan, artifactBytes }) {
  return JSON.stringify({ ...plan, items: plan.items.map(({ byte_count, sha256, ...identity }, index) =>
    ({ ...identity, content_base64: Buffer.from(artifactBytes[index]).toString('base64'), byte_count, sha256 })) });
}

function failure(code) {
  return error => error instanceof AppleV8SavedAllFourUTCDateFailure && error.code === code;
}

for (const [index, sample] of cases.entries()) {
  test(`exact date-bound v8 plan for ${sample.owner_date}`, async () => {
    const request = Buffer.from(sample.request_utf8);
    const offers = [];
    const actual = plan(request, async chunks => {
      const bytes = Buffer.concat(chunks);
      offers.push(bytes);
      const digest = sha(bytes);
      for (const chunk of chunks) chunk.fill(0); // producer cannot lose custody to the port
      return digest;
    });
    request.fill(0); // own the original wire before any yield
    const raw = wire(await actual);
    assert.equal(raw, sample.expected_plan_utf8);
    assert.equal(Buffer.byteLength(raw), 3598);
    assert.equal(sha(raw), digestPlan[index]);
    assert.deepEqual(offers, phaseOffers(JSON.parse(sample.expected_plan_utf8)));
    assert.deepEqual(offers.map(bytes => bytes.length), [390, 267, 358, 261, 480, 271, 404, 277]);
  });
}

test('calendar, metadata, exact scale and date projection fail before SHA', async () => {
  const source = variants.cases[0].request_utf8;
  function modify(frame, change) {
    const request = JSON.parse(source);
    const decoded = JSON.parse(request[frame]);
    change(decoded);
    request[frame] = JSON.stringify(decoded);
    return JSON.stringify(request);
  }
  const malformed = [
    source.replaceAll('2024-02-29', '2023-02-29'),
    source.replaceAll('2024-02-29', '0000-02-29'),
    source.replaceAll('2024-02-29', '9999-01-01'),
    modify('semantic_configuration', value => { value.selected_selection_ids.push('distance'); }),
    modify('semantic_configuration', value => { value.calendar_time_zone = 'GMT'; }),
    modify('semantic_batch', value => { value.records[0].source_ordinal = '2'; }),
    modify('semantic_batch', value => { value.records[0].start.epoch_seconds = '1709251200'; }),
    modify('semantic_batch', value => { value.records[0].start.nanoseconds = 1; }),
    modify('semantic_batch', value => { value.records[0].value.number.decimal = '9223372036854775808'; }),
    modify('semantic_result', value => { value.days[0].values[0].value.number.decimal = '8501'; }),
    modify('semantic_result', value => { value.records_filtered = 1; }),
    modify('render_configuration', value => { value.write_mode = 'update'; }),
    modify('render_configuration', value => { value.formats.reverse(); }),
    modify('render_batch', value => { value.days[0].profile_documents.csv_rows[5].cells[0] = '2024-03-01'; }),
    modify('render_batch', value => { value.days[0].profile_documents.json_root.entries.reverse(); }),
    modify('render_batch', value => { value.days[0].profile_documents.markdown_body.trailing_newline = false; }),
    source.replace('"schema":', '"version":1,"schema":'), // duplicate full envelope property
    '{',
  ];
  let calls = 0;
  const hash = async () => { calls++; throw Error('unexpected hash'); };
  for (const wire of malformed) await assert.rejects(plan(Buffer.from(wire), hash), failure('invalid_request'));
  await assert.rejects(plan(Buffer.alloc(8193), hash), failure('request_too_large'));
  const oversize = JSON.parse(source);
  oversize.render_batch = ' '.repeat(4097);
  await assert.rejects(plan(Buffer.from(JSON.stringify(oversize)), hash), failure('request_too_large'));
  assert.equal(calls, 0);
});

test('abort during first or final hash prevents output and later calls; a clean request recovers', async () => {
  const sample = variants.cases[1];
  const request = Buffer.from(sample.request_utf8);
  const hash = async chunks => sha(Buffer.concat(chunks));
  const never = async () => { assert.fail('pre-cancelled run reached SHA'); };
  await assert.rejects(plan(request, never, { isCancelled: () => true }), failure('cancelled'));
  for (const halt of [1, 8]) {
    let cancelled = false;
    let offered = 0;
    let release;
    let complete;
    const suspended = new Promise(resolve => { release = resolve; });
    const reached = new Promise(resolve => { complete = resolve; });
    const result = plan(request, async chunks => {
      if (++offered === halt) {
        complete();
        await suspended;
      }
      return hash(chunks);
    }, { isCancelled: () => cancelled });
    let resolved = false;
    const observer = result.then(() => { resolved = true; }, () => {});
    await Promise.race([reached, result.then(() => assert.fail('no suspend before publication'))]);
    assert.equal(resolved, false);
    cancelled = true;
    release();
    await assert.rejects(result, failure('cancelled'));
    await observer;
    assert.equal(offered, halt);
    assert.equal(resolved, false);
  }
  for (const broken of [async () => 'wrong shape', async () => { throw Error('host-private'); }]) {
    let offered = 0;
    await assert.rejects(plan(request, async chunks => (++offered === 8 ? broken() : hash(chunks))), failure('hash_unavailable'));
    assert.equal(offered, 8);
  }
  assert.equal(wire(await plan(request, hash)), sample.expected_plan_utf8);
});
