import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { mergeAppleScopedNote } from '../dist/render/internal/apple-scoped-note-merge.js';

const witnesses = JSON.parse(readFileSync(new URL('./fixtures/apple-scoped-note-merge-native-v1.json', import.meta.url)));

test('Apple scoped note merge matches native frontmatter, headings, and preserved personal bytes', () => {
  assert.equal(witnesses.length, 32);
  assert.deepEqual([...new Set(witnesses.map(row => row.input.profile))], ['apple-v8', 'apple-v11']);
  for (const { name, input, expected } of witnesses) {
    assert.equal(mergeAppleScopedNote(input), expected, name);
  }
});

test('Apple scoped note merge withholds an invalid projection or unbounded output', () => {
  const { input, expected } = witnesses[0];
  for (const invalid of [
    { profile: 'apple-v7' }, { patch: 'without an envelope' }, { existing: '\0' }, { existing: '\ud800' },
    { existing: '---\nsteps: &held old\nkeep: *held\n---\n' },
  ]) {
    assert.throws(() => mergeAppleScopedNote({ ...input, ...invalid }), /invalid_apple_scoped_note/);
  }
  const remaining = 8 * 1024 * 1024 - Buffer.byteLength(expected) - 1;
  const existing = '🌊'.repeat(Math.floor(remaining / 4)) + 'x'.repeat(remaining % 4);
  assert.equal(Buffer.byteLength(mergeAppleScopedNote({ ...input, existing })), 8 * 1024 * 1024);
  assert.throws(() => mergeAppleScopedNote({ ...input, existing: existing + 'x' }), /exceeds merge limit/);
});
