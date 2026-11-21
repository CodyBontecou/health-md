import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  AppleV8NativeCsvOverwriteFailure,
  planAppleV8NativeCsvOverwrite,
} from '../dist/operations/apple-v8-native-csv-overwrite.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeSha = async chunks => sha(Buffer.concat(chunks));
const fixtureBytes = readFileSync(new URL('./fixtures/apple-v8-native-csv-overwrite-oracle-v1.json', import.meta.url));
assert.equal(sha(fixtureBytes), '5a1453565b3fa79a2a03a059efa99945d7dff6fd64d9296b6b90c648ca9d8905');
const oracle = JSON.parse(fixtureBytes);
assert.equal(oracle.schema, 'healthmd.migration_apple_v8_native_csv_overwrite_oracle');
assert.equal(oracle.version, 1);
assert.equal(oracle.formal_receipt_sha256, '93a833cf6512608b03d4f505d441278b5ce163197d965d8ecbe6b8d35d901244');
const expected = JSON.parse(oracle.expected_plan_utf8);
const [artifact] = expected.items;
const body = Buffer.from(artifact.content_base64, 'base64');
const request = Buffer.from(oracle.request_utf8, 'utf8');

function exactWire({ plan, artifactBytes }) {
  const [{ byte_count, sha256: digest, ...identity }] = plan.items;
  return JSON.stringify({ ...plan, items: [{
    ...identity, content_base64: Buffer.from(artifactBytes).toString('base64'), byte_count, sha256: digest,
  }] });
}

function reject(code) {
  return error => error instanceof AppleV8NativeCsvOverwriteFailure && error.message === code && error.code === code;
}

function changeFrame(owner, key, mutate) {
  const frame = JSON.parse(owner[key]);
  mutate(frame);
  owner[key] = JSON.stringify(frame);
}

test('Apple v8 native CSV preserves the exact captured five-cell Steps row and Rust plan', async () => {
  const hashes = [];
  const candidate = await planAppleV8NativeCsvOverwrite(request, async chunks => {
    const input = Buffer.concat(chunks);
    hashes.push(input);
    return sha(input);
  });
  assert.equal(request.length, 5616);
  assert.equal(exactWire(candidate), oracle.expected_plan_utf8);
  assert.equal(Buffer.byteLength(oracle.expected_plan_utf8), 999);
  assert.equal(artifact.relative_path, 'Health/2026-03-15.csv');
  assert.equal(artifact.media_type, 'text/csv; charset=utf-8');
  assert.equal(artifact.write_mode, 'overwrite');
  assert.deepEqual(Buffer.from(candidate.artifactBytes), body);
  assert.match(body.toString('utf8'), /2026-03-15,Activity,Steps,8500,count\n$/u);
  assert.deepEqual(hashes.map(bytes => bytes.length), [390, 237]);
  assert.deepEqual(hashes.map(sha), [
    '7ec2351306191099bfcd0691e79af1716c3d5985df413b70941bbdb8c61f8447',
    'e988d6d2d183bdf6b93cfc68734b88bd88dde851c7ab6ada84bf793193a8dcab',
  ]);
  assert.deepEqual(hashes[0], body);
});

test('Apple v8 native CSV keeps historical authority, ordered rows and native settings bound before hashing', async () => {
  let hashes = 0;
  const collect = async () => { hashes++; return '0'.repeat(64); };
  for (const mutate of [
    owner => { owner.pin.engine = 'rust'; },
    owner => { owner.pin.profile = 'apple_health_data_v11'; },
    owner => { owner.pin.core_source_revision += '-dirty'; },
    owner => { owner.pin.registry_sha256 = '0'.repeat(64); },
    owner => { owner.request_id = 'crossed'; },
    owner => { owner.session_id = 'crossed'; },
    owner => { owner.pin.calendar_time_zone = 'Asia/Kathmandu'; },
    owner => changeFrame(owner, 'semantic_batch', value => { value.records[0].start.nanoseconds = 1; }),
    owner => changeFrame(owner, 'semantic_result', value => { value.days[0].values[0].value.number.decimal = '9223372036854775808'; }),
    owner => changeFrame(owner, 'render_configuration', value => { value.write_mode = 'append'; }),
    owner => changeFrame(owner, 'render_configuration', value => { value.paths.format_folders.csv = 'CSV'; }),
    owner => changeFrame(owner, 'render_batch', value => { value.days[0].profile_documents.csv_rows[6].cells.push(''); }),
    owner => changeFrame(owner, 'render_batch', value => { value.days[0].profile_documents.csv_rows[5].cells[5] = '\r\n'; }),
    owner => changeFrame(owner, 'render_batch', value => { value.days[0].profile_documents.csv_rows.reverse(); }),
    owner => changeFrame(owner, 'render_batch', value => { value.days[0].profile_documents.csv_rows = null; }),
    owner => { owner.render_batch = owner.render_batch.replace('"public_value":8500', '"public_value":8500.0'); },
    owner => { owner.render_batch = owner.render_batch.replace('"batch_index":0', '"batch_index":0,"batch_index":0'); },
  ]) {
    const owner = JSON.parse(oracle.request_utf8);
    mutate(owner);
    await assert.rejects(planAppleV8NativeCsvOverwrite(Buffer.from(JSON.stringify(owner)), collect), reject('invalid_request'));
  }
  await assert.rejects(planAppleV8NativeCsvOverwrite(Buffer.alloc(8193), collect), reject('request_too_large'));
  const owner = { ...JSON.parse(oracle.request_utf8), render_batch: 'é'.repeat(1025) };
  await assert.rejects(planAppleV8NativeCsvOverwrite(Buffer.from(JSON.stringify(owner)), collect), reject('request_too_large'));
  assert.equal(hashes, 0);
});

test('Apple v8 native CSV takes byte custody and recovers after either hash fails', async () => {
  const input = Buffer.from(request);
  const captured = planAppleV8NativeCsvOverwrite(input, nativeSha);
  input.fill(0);
  assert.equal(exactWire(await captured), oracle.expected_plan_utf8);
  for (const failAt of [1, 2]) {
    let hashes = 0;
    await assert.rejects(planAppleV8NativeCsvOverwrite(request, async chunks => {
      hashes++;
      if (hashes === failAt) throw Error('private hash diagnostic');
      return nativeSha(chunks);
    }), reject('hash_unavailable'));
    assert.equal(hashes, failAt);
  }
  assert.equal(exactWire(await planAppleV8NativeCsvOverwrite(request, nativeSha)), oracle.expected_plan_utf8);
});
