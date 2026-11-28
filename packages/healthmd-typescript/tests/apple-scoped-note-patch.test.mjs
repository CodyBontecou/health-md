import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { prepareAppleScopedNotePatch } from '../dist/render/internal/apple-scoped-note-patch.js';

const witnesses = JSON.parse(readFileSync(new URL('./fixtures/apple-scoped-note-patch-native-v1.json', import.meta.url)));

test('Apple scoped patch assembly preserves physical rows, record lexemes, and optional sections', () => {
  assert.equal(witnesses.length, 20);
  assert.deepEqual([...new Set(witnesses.map(row => row.input.profile))], ['apple-v8', 'apple-v11']);
  for (const { name, input, expected } of witnesses) {
    assert.equal(prepareAppleScopedNotePatch(input), expected, name);
  }
});

test('Apple scoped patch assembly refuses duplicate and reserved selections', () => {
  const { input } = witnesses[0];
  for (const selectedProperties of [['steps', 'steps'], ['healthmd_daily_injection_v2'], [''], ['é'.repeat(65)]]) {
    assert.throws(() => prepareAppleScopedNotePatch({ ...input, selectedProperties }), /scoped_note_patch/);
  }
  const row = input.properties.find(property => property.key === 'steps');
  assert.throws(() => prepareAppleScopedNotePatch({ ...input, properties: [...input.properties, row] }),
    /invalid_scoped_note_patch/);
});

test('Apple scoped patch assembly enforces the UTF-8 output limit', () => {
  const { input } = witnesses[0];
  const withBody = markdownBody => ({ ...input, markdownBody });
  const limit = 8 * 1024 * 1024;
  const available = limit - Buffer.byteLength(prepareAppleScopedNotePatch(withBody('')));
  const body = '🌊'.repeat(Math.floor(available / 4)) + 'x'.repeat(available % 4);
  assert.equal(Buffer.byteLength(prepareAppleScopedNotePatch(withBody(body))), limit);
  assert.throws(() => prepareAppleScopedNotePatch(withBody(body + 'x')), /scoped_note_patch_too_large/);
  assert.throws(() => prepareAppleScopedNotePatch(withBody('\ud800')), /invalid_scoped_note_patch/);
});
