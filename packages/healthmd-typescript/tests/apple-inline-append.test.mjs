import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planAppleInlineAppend } from '../dist/operations/internal/apple-inline-append.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fixture = readFileSync(new URL('fixtures/apple-inline-append-native-v1.json', import.meta.url));
assert.equal(sha256(fixture), '3772bc91ac89dcca74cb5c53e0c14d622675a66212a8811cb9eda6f0cec7c69f');
const oracle = JSON.parse(fixture);

test('inline Apple Append matches each native action and preserves exact UTF-8 output', () => {
  assert.equal(oracle.cases.length, 24);
  for (const row of oracle.cases) {
    const plan = planAppleInlineAppend({ existing: row.existing, incoming: row.incoming });
    const bytes = Buffer.from(plan.content, 'utf8');
    assert.equal(plan.action, row.action, row.name);
    assert.equal(plan.content, row.output, row.name);
    assert.equal(bytes.length, row.output_bytes, row.name);
    assert.equal(sha256(bytes), row.output_sha256, row.name);
  }
});

test('inline Apple Append matches the Swift Unicode matrix', () => {
  const atoms = oracle.matrix_atoms;
  const samples = ['', ...atoms, ...atoms.flatMap(first => atoms.map(second => first + second))];
  let fingerprint = 2_166_136_261;
  let count = 0;
  for (const previous of samples) {
    for (const incoming of samples) {
      for (const existing of [previous, previous + '\n\n' + incoming]) {
        const plan = planAppleInlineAppend({ existing, incoming });
        const row = plan.action + ':' + plan.content;
        for (let index = 0; index < row.length; index++) {
          fingerprint = Math.imul(fingerprint ^ row.charCodeAt(index), 16_777_619);
        }
        fingerprint = Math.imul(fingerprint ^ 65_536, 16_777_619);
        count++;
      }
    }
  }
  assert.equal(count, 89_042);
  assert.equal(count, oracle.matrix_cases);
  assert.equal(fingerprint >>> 0, oracle.matrix_fingerprint);
});

test('inline Apple Append rejects text outside the native Unicode scalar domain', () => {
  for (const request of [
    { existing: null, incoming: '\ud800' },
    { existing: '\udc00', incoming: 'sample' },
    { existing: undefined, incoming: 'sample' },
    { existing: null, incoming: 5 },
  ]) {
    assert.throws(() => planAppleInlineAppend(request), { message: 'invalid_inline_append_text' });
  }
});
