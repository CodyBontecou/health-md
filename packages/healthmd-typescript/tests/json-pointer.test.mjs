import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { losslessJson } from '../dist/encoding/json.js';
const pointerURL = process.env.HEALTHMD_POINTER_TEST_MODULE
  ? pathToFileURL(process.env.HEALTHMD_POINTER_TEST_MODULE)
  : new URL('../dist/encoding/json-pointer.js', import.meta.url);
const { lookupJsonPointer } = await import(pointerURL);
const corpusBytes = readFileSync(new URL('./fixtures/serde-json-pointer-rust-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(corpusBytes).digest('hex'), '9e52e6ec601f943d3032f585be08fc61a64f476a968f7a93ea1f9fc3732a26e4');
// JSON.parse decodes only oracle metadata and strings. Domain documents and their
// exact numeric values always pass through the actual lossless parser/writer.
const corpus = JSON.parse(corpusBytes);
async function parse(text) {
  const bytes = new TextEncoder().encode(text);
  const result = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} });
  assert.ok(result.ok);
  return result.value;
}
async function write(value) {
  const chunks = [];
  await losslessJson.writeCanonical(value, { async write(bytes) { chunks.push(Buffer.from(bytes)); } }, async () => {});
  return Buffer.concat(chunks).toString('utf8');
}
const value = await parse(corpus.document_utf8);
for (const item of corpus.cases) test(`source-owned Rust JSON pointer ${item.case_id}`, async () => {
  const before = await write(value);
  const result = lookupJsonPointer(value, item.pointer);
  assert.equal(result !== undefined, item.found);
  if (item.found) assert.equal(await write(result), item.expected_canonical_value_utf8);
  assert.equal(await write(value), before);
});
test('lookup preserves root, duplicate-last-wins and null object identities', () => {
  assert.equal(lookupJsonPointer(value, ''), value);
  const duplicate = value.entries.filter(e => e.key === 'duplicate').at(-1).value;
  assert.equal(lookupJsonPointer(value, '/duplicate'), duplicate);
  const array = value.entries.find(e => e.key === 'arr').value;
  assert.equal(lookupJsonPointer(value, '/arr/2'), array.items[2]);
});
