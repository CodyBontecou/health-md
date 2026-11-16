import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const moduleURL = process.env.HEALTHMD_UNICODE_MODULE ?? new URL('../dist/render/unicode.js', import.meta.url).href;
const { renderPathCollisionKey } = await import(moduleURL);
const { unicodeRenderPolicy } = await import(new URL('../generated/unicode-render-policy.js', moduleURL));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function frozenFixture(name, digest) {
  const bytes = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  assert.equal(sha256(bytes), digest, 'immutable Rust oracle fixture changed');
  return JSON.parse(bytes.toString('utf8'));
}
const controls = frozenFixture('render-unicode-v1.json',
  '11cc4b261fbf54b9de6771e8b4f213ff89107d5003e78e0f9ae435eef82e73a0');
const scalarDigest = frozenFixture('render-unicode-scalar-digest-v1.json',
  '8455f46306bd0535bbe6722a9c39dc1bfbbad08a3f60f76aa7d55054df013f69');

test('all frozen cross-string controls preserve exact Rust key bytes, lengths and hashes', () => {
  assert.equal(controls.cases.length, 30);
  for (const vector of controls.cases) {
    const key = renderPathCollisionKey(vector.input_utf8);
    assert.equal(key, vector.expected_key_utf8, vector.id);
    const bytes = Buffer.from(key, 'utf8');
    assert.equal(bytes.length, vector.expected_utf8_byte_count, vector.id);
    assert.equal(sha256(bytes), vector.expected_key_sha256, vector.id);
  }
  assert.deepEqual(unicodeRenderPolicy.normalization_unicode_version, [17, 0, 0]);
  assert.deepEqual(unicodeRenderPolicy.casefold_unicode_version, [9, 0, 0]);
});

test('malformed native UTF16 fails closed instead of becoming a replacement scalar', () => {
  for (const invalid of ['\ud800', '\udfff', 'a\ud800b', '\ud800\ud800', '\udc00\ud800',
    '😀\ud800', '\udc00😀', 'valid\ud800', '\ud800\0']) {
    assert.equal(renderPathCollisionKey(invalid), undefined);
  }
  assert.equal(renderPathCollisionKey('\ud83d\ude00'), '😀');
});

test('codec remains independent of the host Unicode algorithms', () => {
  const names = ['normalize', 'toLowerCase', 'toLocaleLowerCase', 'toUpperCase', 'toLocaleUpperCase', 'localeCompare'];
  const originals = names.map(name => [name, String.prototype[name]]);
  try {
    for (const name of names) String.prototype[name] = () => { throw new Error('ambient Unicode forbidden'); };
    for (const vector of controls.cases) assert.equal(renderPathCollisionKey(vector.input_utf8), vector.expected_key_utf8);
  } finally {
    for (const [name, original] of originals) String.prototype[name] = original;
  }
  const source = readFileSync(new URL('../src/render/unicode.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\.(?:normalize|toLowerCase|toLocaleLowerCase|toUpperCase|toLocaleUpperCase|localeCompare)\s*\(/);
  assert.doesNotMatch(source, /from\s+['"](?:node:|react|react-native)|\b(?:TextEncoder|Intl|Date|require|fetch)\s*\(/);
});

test('large valid inputs have no variadic-call limit and path admission stays separate', () => {
  const vector = controls.cases.find(vector => vector.id === 'composition-chain');
  assert.ok(vector);
  assert.equal(renderPathCollisionKey(vector.input_utf8.repeat(50_000)), vector.expected_key_utf8.repeat(50_000));
  assert.equal(renderPathCollisionKey('x'.repeat(250_000)), 'x'.repeat(250_000));
});

// These broader evidence checks are explicit host qualification commands, not
// automatic additions to the portable regression timing budget.
if (process.env.HEALTHMD_FULL_UNICODE_DIGEST === '1') {
  test('all Unicode scalars match the immutable framed Rust digest', t => {
    const started = performance.now();
    const digest = createHash('sha256');
    const header = Buffer.alloc(12);
    let count = 0;
    for (let scalar = 0; scalar <= 0x10ffff; scalar++) {
      if (scalar >= 0xd800 && scalar <= 0xdfff) continue;
      const key = renderPathCollisionKey(String.fromCodePoint(scalar));
      assert.notEqual(key, undefined, `valid scalar ${scalar}`);
      const bytes = Buffer.from(key, 'utf8');
      header.writeUInt32BE(scalar, 0);
      header.writeBigUInt64BE(BigInt(bytes.length), 4);
      digest.update(header).update(bytes);
      count++;
    }
    const actual = digest.digest('hex');
    assert.equal(count, scalarDigest.scalar_count);
    assert.equal(actual, scalarDigest.sha256);
    t.diagnostic(JSON.stringify({ scalar_count: count, sha256: actual, duration_ms: performance.now() - started }));
  });
}

if (process.env.HEALTHMD_UNICODE_ORACLE) {
  test('additional combining, composition and fold strings match the public Rust oracle', () => {
    const strings = controls.cases.map(vector => vector.input_utf8);
    const parts = [0x41, 0x42, 0x61, 0x00df, 0x0130, 0x03a3, 0x03c2, 0x0345, 0x0301,
      0x0323, 0x030a, 0x0315, 0x034f, 0x035c, 0x0f73, 0x1100, 0x1161, 0x11a8,
      0x212b, 0xfb03, 0xff21, 0x1d400, 0x1f600, 0xa7ce, 0x16ea0, 0x1add];
    // Deterministic sequences emphasize cross-scalar reordering/blocking and
    // newly normalized Unicode17 characters retained by the older fold revision.
    let seed = 0x571ca11;
    const next = maximum => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % maximum;
    };
    for (let index = 0; index < 600; index++) {
      let value = '';
      for (let count = 1 + next(35); count > 0; count--) value += String.fromCodePoint(parts[next(parts.length)]);
      strings.push(value);
    }
    const decompositions = unicodeRenderPolicy.compatibility_decompositions;
    for (let index = 0; index < 250; index++) {
      const [scalar] = decompositions[next(decompositions.length)];
      strings.push('A\u0323' + String.fromCodePoint(scalar) + '\u0301\u030a');
    }
    const result = spawnSync(process.env.HEALTHMD_UNICODE_ORACLE, ['--keys'], {
      input: JSON.stringify({ strings }), encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, 'Rust Unicode oracle failed');
    const oracle = JSON.parse(result.stdout);
    assert.ok(Array.isArray(oracle.keys), 'Rust Unicode oracle rejected the bounded request');
    assert.equal(oracle.keys.length, strings.length);
    for (let index = 0; index < strings.length; index++) {
      assert.equal(renderPathCollisionKey(strings[index]), oracle.keys[index], `differential case ${index}`);
    }
  });
}
