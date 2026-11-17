import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { rust188Lowercase, stableRust188NameOrder } from '../dist/domain/device-name-order.js';
import { deviceNameOrderPolicy } from '../dist/generated/device-name-order-policy.js';

function fixture(name, expectedHash) {
  const bytes = readFileSync(new URL('./fixtures/' + name, import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expectedHash);
  return JSON.parse(bytes);
}
const tables = fixture('rust188-lowercase-tables-v1.json', '0e6102bb7ee822db29c48bfd7bb640558981b1dba75a671dfad9b561ac4debb0');
const order = fixture('rust188-name-order-v1.json', 'c8cbe3b20f870bd00bcb2e61e39f5ab0c9982e6bad708b2f69dec773fd37ed06');

test('pinned generated policy and all changed scalar lowercase mappings match actual Rust 1.88 Unicode 16 evidence', () => {
  assert.equal(deviceNameOrderPolicy.rust_version, '1.88.0');
  assert.equal(deviceNameOrderPolicy.unicode_version, tables.unicode_version);
  assert.equal(tables.unicode_version, '16.0.0');
  assert.equal(tables.changed_scalar_lowercase.length, 1460);
  assert.deepEqual(deviceNameOrderPolicy.changed_scalar_lowercase.map(([codepoint, mapped]) => ({
    codepoint, lowercase: mapped.map(point => String.fromCodePoint(point)).join(''),
  })), tables.changed_scalar_lowercase);
  assert.deepEqual(deviceNameOrderPolicy.effective_cased, tables.effective_cased);
  assert.deepEqual(deviceNameOrderPolicy.effective_case_ignorable, tables.effective_case_ignorable);
  for (const { codepoint, lowercase } of tables.changed_scalar_lowercase) {
    const scalar = String.fromCodePoint(codepoint);
    assert.equal(rust188Lowercase(scalar), lowercase, 'native scalar ' + codepoint);
    assert.equal(rust188Lowercase('A' + scalar + 'A'), 'a' + lowercase + 'a');
  }
});

test('all captured effective context roles reproduce both native forward and backward final-sigma probes', () => {
  const cased = new Set(tables.effective_cased), ignorable = new Set(tables.effective_case_ignorable);
  const points = new Set([...cased, ...ignorable, 0, 9, 10, 0x7f, 0x20, 0x30, 0x378, 0xe000, 0x10000, 0x10ffff]);
  assert.equal(tables.inference_crosscheck_errors, 0);
  for (const point of points) {
    const scalar = String.fromCodePoint(point);
    assert.equal(cased.has(point) && ignorable.has(point), false, 'effective roles are disjoint');
    // These are the native producer's actual exhaustive inference/crosscheck
    // observables, rather than a second lowercase implementation in tests.
    assert.equal([...rust188Lowercase('AΣ' + scalar)][1], cased.has(point) ? 'σ' : 'ς');
    assert.equal([...rust188Lowercase('AΣ' + scalar + 'A')][1], cased.has(point) || ignorable.has(point) ? 'σ' : 'ς');
    assert.equal([...rust188Lowercase(scalar + 'Σ')].at(-1), cased.has(point) ? 'ς' : 'σ');
    assert.equal([...rust188Lowercase('A' + scalar + 'Σ')].at(-1), cased.has(point) || ignorable.has(point) ? 'ς' : 'σ');
  }
});

test('all eight actual native sort corpora preserve complete lowercase keys, UTF-8 order and stable source ordinals', () => {
  assert.equal(order.corpora.length, 8);
  for (const corpus of order.corpora) {
    const records = Object.freeze(corpus.input.map((name, ordinal) => Object.freeze({ name, ordinal })));
    const actual = stableRust188NameOrder(records);
    assert.notEqual(actual, records);
    assert.deepEqual(actual.map(record => record.ordinal), corpus.sorted.map(record => record.input_ordinal), corpus.case_id);
    for (const [index, expected] of corpus.sorted.entries()) {
      assert.equal(actual[index], records[expected.input_ordinal]);
      assert.equal(actual[index].name, expected.name);
      assert.equal(rust188Lowercase(actual[index].name), expected.lowercase_key);
    }
  }
});

test('native casing preserves scalar distinctions, original context, controls and long names without ambient locale methods', () => {
  const corpus = order.corpora.find(item => item.case_id === 'closed-context-order');
  const targets = ['İ', 'ß', 'ẞ', 'AΣ\u0345', 'AΣ\u0345A', '\0', '\n', '\t', '\x7f', '\ue000', '\u{10000}'];
  const methods = ['toLowerCase', 'toLocaleLowerCase', 'normalize', 'localeCompare'];
  const descriptors = methods.map(name => [name, Object.getOwnPropertyDescriptor(String.prototype, name)]);
  try {
    for (const name of methods) Object.defineProperty(String.prototype, name, { configurable: true, value() { throw Error('ambient locale authority is unavailable'); } });
    for (const name of targets) {
      const native = corpus.sorted.find(item => item.name === name);
      assert.ok(native);
      assert.equal(rust188Lowercase(name), native.lowercase_key);
    }
    const long = corpus.sorted.find(item => item.name.length > 70000);
    assert.ok(long);
    assert.equal(rust188Lowercase(long.name), long.lowercase_key);
    assert.equal(rust188Lowercase(''), '');
  } finally {
    for (const [name, descriptor] of descriptors) Object.defineProperty(String.prototype, name, descriptor);
  }
  for (const invalid of ['\ud800', '\udfff', 'a\ud800b']) {
    assert.throws(() => rust188Lowercase(invalid), { message: 'device name contains an invalid Unicode scalar' });
  }
});
