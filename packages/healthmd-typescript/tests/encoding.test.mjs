import assert from 'node:assert/strict';
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const built = process.env.HEALTHMD_ENCODING_OUT_DIR
  ? pathToFileURL(process.env.HEALTHMD_ENCODING_OUT_DIR.replace(/\/$/, '') + '/') : new URL('../dist/', import.meta.url);
const { exactScalars } = await import(new URL('encoding/numbers.js', built));
const { losslessJson } = await import(new URL('encoding/json.js', built));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const liveSkip = process.env.HEALTHMD_ENCODING_FROZEN_ONLY === '1'
  ? 'Explicit frozen-only CI mode: live locked Rust subprocess equivalence runs in the full local gate' : false;
const vectors = [];
for (const [name, hash] of [
  ['serde-json-value-v1.json', '91ad46dcf3f8d6378e4760541f9e4826ddeb9f91fce243045226f086b0b2ef11'],
  ['serde-default-number-v1.json', '1f6a30c5ae35dc80694a1e787a129eb1a380ff89c8e0c584c4a39fd347dbb36b'],
]) {
  const bytes = readFileSync(new URL('./fixtures/' + name, import.meta.url));
  assert.equal(sha256(bytes), hash, 'Independent Rust fixtures must not change');
  vectors.push(...JSON.parse(bytes).cases);
}
async function roundtrip(input, maximumBytes = 2 * 1024 * 1024) {
  const parsed = await losslessJson.parse(input, { maximumBytes, yieldToHost: async () => {} });
  if (!parsed.ok) return undefined;
  const chunks = [];
  await losslessJson.writeCanonical(parsed.value, { async write(bytes) { chunks.push(bytes); } }, async () => {});
  return Buffer.concat(chunks);
}
function rust(inputs) {
  const source = new URL('../../healthmd-core-rust/crates/healthmd-core/examples/migration_daily_shadow_oracle.rs', import.meta.url);
  assert.equal(sha256(readFileSync(source)), '67c249c3dea41c73ec685b942e716bd4a16a40c760fdf0b5ab2feec59dbd5812', 'Oracle source must match its characterization receipt (optional probe schedule; legacy vectors unchanged)');
  const binary = fileURLToPath(new URL('../../healthmd-core-rust/target/debug/examples/migration_daily_shadow_oracle', import.meta.url));
  const run = spawnSync(binary, [], { input: JSON.stringify({ steps: inputs.map(json => ({ op: 'json_roundtrip', json })) }),
    encoding: 'utf8', timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
  assert.ifError(run.error); assert.equal(run.status, 0); assert.equal(run.stderr, '');
  const results = JSON.parse(run.stdout).results;
  assert.equal(results.length, inputs.length);
  return results;
}

test('all46 immutable Serde Value/default-number controls match exact bytes and binary64 bits', async () => {
  assert.equal(vectors.length, 46);
  for (const [index, fixture] of vectors.entries()) {
    const bytes = await roundtrip(Buffer.from(fixture.input_utf8));
    if (fixture.result.ok) {
      assert.ok(bytes, `case ${index}`);
      assert.equal(bytes.length, fixture.result.byte_count, `length case ${index}`);
      assert.equal(sha256(bytes), fixture.result.sha256, `digest case ${index}`);
      assert.deepEqual(bytes, Buffer.from(fixture.result.bytes_base64, 'base64'), `bytes case ${index}`);
    } else assert.equal(bytes, undefined, `malformed case ${index}`);
    if (fixture.serde_value_binary64_bits) {
      const number = exactScalars.parseSerdeNumber(fixture.input_utf8);
      assert.equal(number?.representation, 'binary64');
      assert.equal(number.bits, fixture.serde_value_binary64_bits, `bits case ${index}`);
      assert.notEqual(number.bits, fixture.node_value_binary64_bits, 'Retained controls must exercise default-Serde parser divergence');
    }
  }
});

test('strict scalar UTF8 rejects noncanonical encodings and preserves every scalar boundary', () => {
  const points = [0, 0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xe000, 0xffff, 0x10000, 0x10ffff];
  let seed = 0x35ab91;
  for (let i = 0; i < 2048; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const point = seed % 0x110000;
    if (point < 0xd800 || point > 0xdfff) points.push(point);
  }
  const text = String.fromCodePoint(...points);
  assert.deepEqual(exactScalars.encodeUtf8(text), new Uint8Array(Buffer.from(text)));
  assert.equal(exactScalars.decodeUtf8(Buffer.from(text)), text);
  for (const invalid of ['\ud800', '\udfff', 'prefix\ud800suffix', '\udc00\ud800']) {
    assert.equal(exactScalars.encodeUtf8(invalid), undefined);
    assert.throws(() => exactScalars.compareStrings('a', invalid), /invalid_unicode_scalar/);
  }
  const bad = [[0x80], [0xc0, 0x80], [0xc1, 0xbf], [0xe0, 0x80, 0x80], [0xed, 0xa0, 0x80],
    [0xed, 0xbf, 0xbf], [0xf0, 0x80, 0x80, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80],
    [0xe2, 0x82], [0xf0, 0x90, 0x80], [0xc2, 0x7f]];
  for (const bytes of bad) { assert.equal(isUtf8(Uint8Array.from(bytes)), false); assert.equal(exactScalars.decodeUtf8(Uint8Array.from(bytes)), undefined); }
  assert.equal(exactScalars.decodeUtf8(Uint8Array.from([0xef, 0xbb, 0xbf])), '\ufeff');
  assert.equal(exactScalars.compareStrings('\ue000', '\u{10000}'), -1);
  assert.equal(exactScalars.compareStrings('é', 'e\u0301'), 1);
  assert.equal(exactScalars.compareStrings('same', 'same'), 0);
});

test('canonical integer bounds and finite binary64 bits preserve exact identity', () => {
  assert.equal(exactScalars.parseI64('-9223372036854775808'), -(1n << 63n));
  assert.equal(exactScalars.parseI64('9223372036854775807'), (1n << 63n) - 1n);
  assert.equal(exactScalars.parseU64('18446744073709551615'), (1n << 64n) - 1n);
  assert.equal(exactScalars.parseI128('-170141183460469231731687303715884105728'), -(1n << 127n));
  assert.equal(exactScalars.parseI128('170141183460469231731687303715884105727'), (1n << 127n) - 1n);
  assert.equal(exactScalars.parseU128('340282366920938463463374607431768211455'), (1n << 128n) - 1n);
  for (const raw of ['-170141183460469231731687303715884105729', '170141183460469231731687303715884105728', '-0', '+1', '01', '1.0', '1e0']) assert.equal(exactScalars.parseI128(raw), undefined);
  for (const raw of ['340282366920938463463374607431768211456', '-1', '-0', '+1', '01']) assert.equal(exactScalars.parseU128(raw), undefined);
  for (const raw of ['-0', '+0', '00', '01', '1.0', '1e0', ' 1', '1\n', '9223372036854775808', '-9223372036854775809']) assert.equal(exactScalars.parseI64(raw), undefined);
  for (const raw of ['-1', '-0', '+1', '01', '18446744073709551616']) assert.equal(exactScalars.parseU64(raw), undefined);
  for (const bits of ['0000000000000000', '8000000000000000', '0000000000000001', '0010000000000000', '7fefffffffffffff', 'ffefffffffffffff']) {
    const value = exactScalars.binary64FromBits(bits); assert.notEqual(value, undefined); assert.equal(exactScalars.binary64Bits(value), bits);
  }
  assert.ok(Object.is(exactScalars.binary64FromBits('8000000000000000'), -0));
  for (const bits of ['7ff0000000000000', 'fff0000000000000', '7ff8000000000000', '7FEFFFFFFFFFFFFF', '0']) assert.equal(exactScalars.binary64FromBits(bits), undefined);
  for (const value of [Infinity, -Infinity, NaN]) assert.equal(exactScalars.binary64Bits(value), undefined);
  assert.equal(exactScalars.formatSerdeNumber({ representation: 'binary64', bits: '8000000000000000' }), '-0.0');
});

test('lossless AST preserves duplicates and lexemes while canonical bytes use last value and scalar key order', async () => {
  const raw = '{"z":1.00e+0,"\\uD800\\uDC00":2,"z":-0,"\\uE000":3,"__proto__":4}';
  const parsed = await losslessJson.parse(Buffer.from(raw), { maximumBytes: 1000, yieldToHost: async () => {} });
  assert.ok(parsed.ok); assert.equal(parsed.value.kind, 'object');
  assert.deepEqual(parsed.value.entries.map(entry => entry.key), ['z', '\u{10000}', 'z', '\ue000', '__proto__']);
  assert.equal(parsed.value.entries[0].value.lexeme, '1.00e+0');
  assert.equal(parsed.value.entries[2].value.lexeme, '-0');
  assert.equal((await roundtrip(Buffer.from(raw))).toString(), '{"__proto__":4,"z":-0.0,"\ue000":3,"\u{10000}":2}');
});

function grammarInputs() {
  const inputs = ['[]', '{}', ' null\r\n\t', 'true false', '[1,]', '{"a":1,}', '"\\uD800x"', '"\\uDC00"', '"\\uD800\\u0041"',
    '\ufeffnull', '\u00a0null', '"literal\nnewline"', '"\\v"', '1.', '1e', '1e+', '+1', '-01', '1e400', '0e99999999999999999999999', '-0e-99999999999999999999999'];
  for (const depth of [1, 126, 127, 128, 129]) inputs.push('['.repeat(depth) + '0' + ']'.repeat(depth), '{"x":'.repeat(depth) + '0' + '}'.repeat(depth));
  return inputs;
}

test('strict grammar and exact default depth boundary reject invalid bytes without Rust dependency', async () => {
  const inputs = grammarInputs();
  const valid = new Set([0, 1, 2, 19, 20, 21, 22, 23, 24, 25, 26]);
  for (const [index, input] of inputs.entries()) assert.equal((await roundtrip(Buffer.from(input))) !== undefined, valid.has(index), `grammar/depth ${index}`);
  assert.deepEqual(await losslessJson.parse(Buffer.from('null'), { maximumBytes: 3, yieldToHost: async () => { throw Error('must not yield'); } }), { ok: false, reason: 'too_large' });
  for (const bytes of [[34, 0xc0, 0x80, 34], [34, 0xed, 0xa0, 0x80, 34], [34, 0xf4, 0x90, 0x80, 0x80, 34]]) {
    assert.deepEqual(await losslessJson.parse(Uint8Array.from(bytes), { maximumBytes: 100, yieldToHost: async () => {} }), { ok: false, reason: 'malformed' });
  }
});

test('live locked Rust grammar/binary64/long-decimal equivalence matrix', { skip: liveSkip }, async () => {
  const grammar = grammarInputs();
  const grammarReference = rust(grammar);
  for (const [index, input] of grammar.entries()) {
    const output = await roundtrip(Buffer.from(input));
    assert.equal(output === undefined, !grammarReference[index].ok, `live grammar/depth ${index}`);
    if (output) assert.equal(sha256(output), grammarReference[index].sha256, `live grammar digest ${index}`);
  }
  const inputs = [];
  let state = 0x4d595df4d0f33173n;
  for (let index = 0; index < 4096; index++) {
    state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n);
    const bits = state.toString(16).padStart(16, '0');
    const number = exactScalars.binary64FromBits(bits);
    if (number !== undefined) inputs.push(Object.is(number, -0) ? '-0.0' : number.toString());
    if (index < 1024) inputs.push((index % 2 ? '-' : '') + (state % 9n + 1n).toString() + '.' + (state * state).toString() + 'e' + (index % 701 - 350));
  }
  // All70 source-characterization candidates, including all17 default-parser divergences.
  for (const base of ['0.123456789012345678901234567890', '1.23456789012345678901234567890',
    '9.99999999999999999999999999999', '1.00000000000000011102230246252',
    '2.22507385850720113605740979670', '4.94065645841246544176568792868',
    '1.79769313486231570814527423732', '0.84551240822557006',
    '8.76543210987654321098765432109', '123456789012345678901234567890.5']) {
    for (const exponent of [-323, -308, -20, -7, 0, 20, 100]) inputs.push(base + 'e' + exponent);
  }
  inputs.push('184467440737095516160.01', '184467440737095516160.10', '-18446744073709551615', '1e2147483647', '1e-2147483648', '1e2147483648', '0e2147483648');
  const reference = rust(inputs);
  for (const [index, input] of inputs.entries()) {
    const result = exactScalars.parseSerdeNumber(input);
    const text = result === undefined ? undefined : exactScalars.formatSerdeNumber(result);
    assert.equal(text === undefined, !reference[index].ok, `numeric acceptance ${index}`);
    if (text !== undefined) assert.equal(sha256(Buffer.from(text)), reference[index].sha256, `numeric bytes ${index}`);
  }
});

test('large strings/numeric tokens and escaped output yield cooperatively with owned <=64KiB chunks', async () => {
  let parseYields = 0;
  const text = 'a'.repeat(65535) + '😀' + '\u0000'.repeat(70000);
  const encoded = Buffer.from(JSON.stringify(text));
  const parsed = await losslessJson.parse(encoded, { maximumBytes: encoded.length, yieldToHost: async () => { parseYields++; await new Promise(resolve => setImmediate(resolve)); } });
  assert.ok(parsed.ok); assert.equal(parsed.value.value, text);
  assert.ok(parseYields >= Math.floor(encoded.length / 65536));
  const chunks = []; let outputYields = 0;
  await losslessJson.writeCanonical(parsed.value, { async write(bytes) { assert.ok(bytes.length > 0 && bytes.length <= 65536); chunks.push(bytes); } }, async () => { outputYields++; });
  assert.deepEqual(Buffer.concat(chunks), encoded);
  assert.ok(outputYields >= Math.floor(encoded.length / 65536));
  assert.equal(new Set(chunks.map(bytes => bytes.buffer)).size, chunks.length, 'Each sink chunk owns its bytes');
  let numericYields = 0;
  const long = Buffer.from('0.' + '0'.repeat(150000) + '1');
  const number = await losslessJson.parse(long, { maximumBytes: long.length, yieldToHost: async () => { numericYields++; } });
  assert.ok(number.ok); assert.equal(number.value.lexeme.length, long.length); assert.ok(numericYields >= 4);
  assert.equal((await roundtrip(long)).toString(), '0.0');
  const failure = new Error('test host scheduler failure');
  await assert.rejects(losslessJson.parse(encoded, { maximumBytes: encoded.length, yieldToHost: async () => { throw failure; } }), error => error === failure);
  await assert.rejects(losslessJson.writeCanonical(parsed.value, { async write() {} }, async () => { throw failure; }), error => error === failure);
  await assert.rejects(losslessJson.writeCanonical({ kind: 'string', value: '\ud800' }, { async write() {} }, async () => {}), /invalid_json/);
});


test('parser yields before crossing each64KiB unread input frontier', async () => {
  const bytes = Buffer.from('"' + 'a'.repeat(4 * 65536 + 100) + '"');
  let yields = 0;
  const parsed = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {
    const frontier = ++yields * 65536;
    if (frontier < bytes.length - 1) bytes[frontier] = 98;
  } });
  assert.ok(parsed.ok);
  assert.equal(yields, Math.floor(bytes.length / 65536));
  // A decoder that scanned beyond a frontier before yielding would retain 'a' there, failing
  // this comparison. The caller owns these test-only mutations; production captures stay owned.
  assert.equal(parsed.value.value, bytes.subarray(1, -1).toString('utf8'));
});
