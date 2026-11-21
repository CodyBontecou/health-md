import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AppleV8FallbackBasesPlanFailure, planAppleV8FallbackBases } from '../dist/operations/apple-v8-fallback-bases-plan.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeSha = async chunks => sha(Buffer.concat(chunks));
const bytes = value => Buffer.from(JSON.stringify(value), 'utf8');
function readFixture(name, digest, id) {
  const raw = readFileSync(new URL(`../../contracts/render-input/v1/fixtures/${name}`, import.meta.url));
  assert.equal(sha(raw), digest);
  const selected = JSON.parse(raw).cases.filter(row => row.id === id);
  assert.equal(selected.length, 1);
  return selected[0];
}

const archived = readFixture('differential-v1.json',
  '0938986585652b3df4734ed52b3e8b8be3e6122837fb947f83a764e8c56447a2', 'apple-health-data-v8');
const predecessor = readFixture('historical-pre-v8-c77024b.json',
  '59fee27e488f76da193d8013fba4ff82d76887fe12df45439ea7de286feb4bc3', 'apple-health-data-v7');
const relativePath = 'Health/Bases/2026-07-25.md';
const expected = archived.expected_plan.items.find(item => item.relative_path === relativePath);
const predecessorItem = predecessor.expected_plan.items.find(item => item.relative_path === relativePath);
const { content_base64, ...expectedItem } = expected;
const body = Buffer.from(content_base64, 'base64');
const request = {
  configuration: { ...archived.configuration, formats: ['obsidian_bases'] },
  semantic_result: archived.semantic_result,
  batch: archived.batches[0],
};

function reject(code) {
  return error => error instanceof AppleV8FallbackBasesPlanFailure && error.code === code && error.message === code;
}

test('the v8 native SwiftPM fallback keeps the exact Bases body, ordered plan and id', async () => {
  const inputs = [];
  const result = await planAppleV8FallbackBases(bytes(request), async chunks => {
    inputs.push(chunks.map(chunk => Buffer.from(chunk)));
    return nativeSha(chunks);
  });
  assert.deepEqual(result.plan, { ...archived.expected_plan, items: [expectedItem], total_byte_count: 488 });
  assert.deepEqual(Buffer.from(result.artifactBytes), body);
  assert.equal(body.length, 488);
  assert.equal(sha(body), '0294e8bee6157d6f5a0e430285765dc0c1a66d1e17947cf6aac02a23364d74b9');
  assert.equal(result.plan.items[0].artifact_id, '51c22ccbe7fd4793bf24df0ecc45c753e40c2dda2027e4340fd975f77c4e5b75');
  assert.equal(result.plan.items[0].write_mode, 'overwrite');
  const expectedIdentity = [Buffer.from('healthmd.artifact_id.v1\0')];
  for (const field of [request.configuration.request_id, request.configuration.session_id, 'apple_health_data_v8',
    relativePath, 'text/markdown; charset=utf-8', 'overwrite', expected.sha256]) {
    const wire = Buffer.from(field);
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(wire.length));
    expectedIdentity.push(length, wire);
  }
  assert.deepEqual(inputs, [[body], expectedIdentity]);
});

test('native-sealed structural alternate preserves a civil leap day and a precise integer beyond 2^53', async () => {
  const raw = readFileSync(new URL('./fixtures/apple-v8-fallback-bases-rust-oracle-v1.json', import.meta.url));
  assert.equal(sha(raw), '51b9a79039ee5e653ffff31b3a9c7745974954bc0454e42226285f37cabf99a0');
  const oracle = JSON.parse(raw);
  assert.equal(oracle.schema, 'healthmd.migration.apple_v8_fallback_bases_rust');
  assert.equal(oracle.schema_version, 1);
  assert.equal(oracle.source_fixture_sha256,
    '0938986585652b3df4734ed52b3e8b8be3e6122837fb947f83a764e8c56447a2');
  assert.deepEqual(oracle.cases.map(row => row.id), ['archived-control', 'leap-day-precise-steps']);
  for (const { observed } of oracle.cases) {
    // Keep exact nested numeric lexemes. In particular 9007199254740993 is
    // never converted through JavaScript Number.
    const wire = Buffer.from(
      `{"configuration":${observed.configuration_utf8},"semantic_result":${observed.semantic_result_utf8},"batch":${observed.batch_utf8}}`,
    );
    const actual = await planAppleV8FallbackBases(wire, nativeSha);
    const [expected] = observed.plan.items;
    const { content_base64, ...item } = expected;
    assert.deepEqual(actual.plan, { ...observed.plan, items: [item] });
    assert.deepEqual(Buffer.from(actual.artifactBytes), Buffer.from(content_base64, 'base64'));
    assert.equal(sha(actual.artifactBytes), item.sha256);
  }
  const leap = oracle.cases[1].observed;
  assert.match(leap.batch_utf8, /"public_value":9007199254740993[,}]/u);
  assert.equal(leap.plan.items[0].relative_path, 'Health/Bases/2028-02-29.md');
});

test('the independently frozen v7/v8 bodies differ only in schema version for this exact shape', () => {
  const previous = Buffer.from(predecessorItem.content_base64, 'base64');
  assert.equal(sha(previous), '1a76bcf122cae3b92d65e5af759db1ac67d14b8ac9b6f6c3c20f53b7199310e4');
  const previousText = previous.toString('utf8');
  assert.equal(previousText.split('schema_version: 7\n').length, 2);
  assert.deepEqual(Buffer.from(previousText.replace('schema_version: 7\n', 'schema_version: 8\n')), body);
  assert.notEqual(expected.artifact_id, predecessorItem.artifact_id);
});

test('foreign profiles, changed paths or write mode, and non-fallback frames fail before hashing', async () => {
  let hashes = 0;
  const never = async () => { hashes++; return 'a'.repeat(64); };
  const mutations = [
    wire => { wire.configuration.profile = 'apple_health_data_v7'; },
    wire => { wire.configuration.render_profile_revision = 1; },
    wire => { wire.configuration.formats = ['markdown', 'obsidian_bases']; },
    wire => { wire.configuration.write_mode = 'overwrite'; },
    wire => { wire.configuration.paths.base_directory = '../Health'; },
    wire => { wire.configuration.paths.format_folders.obsidian_bases = 'Markdown'; },
    wire => { wire.semantic_result.session_id = 'crossed-session'; },
    wire => { wire.semantic_result.days[0].values[1].value.number.bits = '4034800000000001'; },
    wire => { wire.semantic_result.days[0].owner_date = '2027-02-29'; },
    wire => { wire.semantic_result.days[0].values[0].value.number.decimal = '01234'; },
    wire => { wire.batch.days[0].owner_date = '2026-07-26'; },
    wire => { wire.batch.days[0].metrics[0].display_value = '1235'; },
    wire => { wire.batch.days[0].profile_documents = { semantic_output_keys: ['steps'] }; },
    wire => { wire.batch.days[0].extensions = [{ key: 'provider' }]; },
  ];
  for (const mutate of mutations) {
    const copy = structuredClone(request);
    mutate(copy);
    await assert.rejects(planAppleV8FallbackBases(bytes(copy), never), reject('invalid_request'));
  }
  const duplicate = JSON.stringify(request).replace('"registry_version":1', '"registry_version":1,"registry_version":1');
  for (const invalid of [Buffer.alloc(0), Buffer.from('{"batch":'), Buffer.from(duplicate),
    Buffer.from([0x22, 0xed, 0xa0, 0x80, 0x22])]) {
    await assert.rejects(planAppleV8FallbackBases(invalid, never), reject('invalid_request'));
  }
  await assert.rejects(planAppleV8FallbackBases(Buffer.alloc(8193), never), reject('request_too_large'));
  assert.equal(hashes, 0);
});

test('input ownership and sanitized hash failures preserve later use', async () => {
  const raw = bytes(request);
  const pending = planAppleV8FallbackBases(raw, nativeSha);
  raw.fill(0);
  assert.deepEqual(Buffer.from((await pending).artifactBytes), body);
  await assert.rejects(planAppleV8FallbackBases(bytes(request), async () => { throw Error('host detail'); }),
    reject('hash_unavailable'));
  await assert.rejects(planAppleV8FallbackBases(bytes(request), async chunks =>
    chunks.length === 1 ? nativeSha(chunks) : 'a'.repeat(65)), reject('hash_unavailable'));
  assert.deepEqual(Buffer.from((await planAppleV8FallbackBases(bytes(request), nativeSha)).artifactBytes), body);
});
