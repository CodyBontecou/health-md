import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  DirectV2SourceHelloUnsupported,
  encodeDirectV2SourceHello,
} from '../dist/protocol/direct-v2-source-hello.js';

const raw = readFileSync(new URL('./fixtures/direct-v2-source-hello-native-v1.json', import.meta.url));
const provenance = JSON.parse(readFileSync(new URL('./fixtures/direct-v2-source-hello-native-v1.provenance.json', import.meta.url)));
assert.equal(raw.length, 775);
assert.equal(createHash('sha256').update(raw).digest('hex'),
  '038237787341353ee13ca696cc92bf9aa9b436c40d7efb9e5fb347b2340c51ea');
assert.equal(provenance.expected_sha256, createHash('sha256').update(raw).digest('hex'));

function input() {
  const value = JSON.parse(raw).payload;
  for (const product of value.products) product.artifact_schema.major = String(product.artifact_schema.major);
  for (const key of Object.keys(value.limits)) value.limits[key] = String(value.limits[key]);
  return value;
}

const unavailable = {
  name: 'DirectV2SourceHelloUnsupported',
  message: 'Private Direct v2 source hello is unavailable.',
};

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

test('encodes complete actual native Kotlin and Rust production SourceHello bytes twice', async () => {
  const dto = deepFreeze(input());
  const first = await encodeDirectV2SourceHello(dto);
  const second = await encodeDirectV2SourceHello(dto);
  assert.deepEqual(Buffer.from(first), raw);
  assert.deepEqual(Buffer.from(second), raw);
  assert.notEqual(first.buffer, second.buffer);
});

test('snapshots native input before yielding and accepts plain null-prototype records', async () => {
  const dto = input();
  const pending = encodeDirectV2SourceHello(dto);
  dto.source.display_name = 'Changed after admission';
  dto.products.reverse();
  assert.deepEqual(Buffer.from(await pending), raw);
  const convert = value => Array.isArray(value) ? value.map(convert) :
    value && typeof value === 'object' ? Object.assign(Object.create(null),
      Object.fromEntries(Object.entries(value).map(([key, child]) => [key, convert(child)]))) : value;
  assert.deepEqual(Buffer.from(await encodeDirectV2SourceHello(convert(input()))), raw);
});

test('refuses capabilities, ordering and numeric DTOs outside the closed native shapes', async () => {
  const mutations = [
    dto => dto.products.reverse(),
    dto => dto.products.pop(),
    dto => dto.products.push(dto.products[0]),
    dto => dto.products[0].formats.reverse(),
    dto => dto.products[1].formats.reverse(),
    dto => dto.products[1].settings_policies.reverse(),
    dto => dto.products[0].providers.push('other'),
    dto => dto.products[1].providers.push('health_connect'),
    dto => dto.products[1].supports_resume = false,
    dto => dto.products[0].artifact_schema.major = 1,
    dto => dto.products[0].artifact_schema.major = '01',
    dto => dto.products[1].artifact_schema.id = 'other',
    dto => dto.limits.maximum_control_bytes = 262144,
    dto => dto.limits.maximum_chunk_bytes = '524289',
    dto => dto.limits.preferred_partition_bytes = '9007199254740993',
    dto => dto.source.platform = 'ios',
    dto => dto.source.installation_id = '00000000-0000-0000-0000-000000000000',
    dto => dto.source.installation_id = 'ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF',
  ];
  for (const mutate of mutations) {
    const dto = input();
    mutate(dto);
    await assert.rejects(encodeDirectV2SourceHello(dto), unavailable);
  }
});

test('refuses unknown fields, inherited fields, sparse arrays and accessors without evaluating them', async () => {
  const paths = [dto => dto, dto => dto.source, dto => dto.limits,
    dto => dto.products[0], dto => dto.products[1].artifact_schema];
  for (const select of paths) {
    for (const key of ['unknown', 'constructor', 'toString', '__proto__']) {
      const dto = input();
      Object.defineProperty(select(dto), key, { value: 'private diagnostic', enumerable: true });
      await assert.rejects(encodeDirectV2SourceHello(dto), unavailable);
    }
  }
  let calls = 0;
  for (const [select, key] of [[dto => dto, 'source'], [dto => dto.source, 'display_name'],
    [dto => dto.products, '0'], [dto => dto.products[0].artifact_schema, 'major']]) {
    const dto = input();
    Object.defineProperty(select(dto), key, { get() { calls++; throw Error('must not run'); } });
    await assert.rejects(encodeDirectV2SourceHello(dto), unavailable);
  }
  assert.equal(calls, 0);
  for (const mutate of [dto => delete dto.source.platform, dto => delete dto.products[0],
    dto => dto.products.extra = true, dto => dto.source[Symbol('private')] = true,
    dto => Object.setPrototypeOf(dto.source, { inherited: true })]) {
    const dto = input();
    mutate(dto);
    await assert.rejects(encodeDirectV2SourceHello(dto), unavailable);
  }
  const hostile = new Proxy({}, { ownKeys() { throw Error('private source text'); } });
  await assert.rejects(encodeDirectV2SourceHello(hostile), error => {
    assert.ok(error instanceof DirectV2SourceHelloUnsupported);
    assert.equal(error.message, unavailable.message);
    assert.equal(Object.hasOwn(error, 'cause'), false);
    return true;
  });
});

test('bounds only the private ASCII metadata subset and preserves native no-trim values', async () => {
  for (const [field, maximum] of [['display_name', 128], ['app_version', 64]]) {
    for (const value of ['', '   ', 'x'.repeat(maximum + 1), 'café', '\n', '\x7f', '\ud800']) {
      const dto = input();
      dto.source[field] = value;
      await assert.rejects(encodeDirectV2SourceHello(dto), unavailable);
    }
    const dto = input();
    dto.source[field] = 'x'.repeat(maximum);
    const result = JSON.parse(Buffer.from(await encodeDirectV2SourceHello(dto)));
    assert.equal(result.payload.source[field], dto.source[field]);
  }
  const dto = input();
  dto.source.display_name = '  Android "native" \\  ';
  const result = JSON.parse(Buffer.from(await encodeDirectV2SourceHello(dto)));
  assert.equal(result.payload.source.display_name, dto.source.display_name);
  for (const value of [undefined, null, [], 'source', 2, new String('source')]) {
    await assert.rejects(encodeDirectV2SourceHello(value), unavailable);
  }
});
