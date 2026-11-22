import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { preflightSharedSetupEnvelope } from "@healthmd/typescript-preview/operations/shared-setup-envelope";

const schema = "healthmd.shared_setup";
const accepted = { ok: true, schema, schemaVersion: 2 };
const invalidJson = { ok: false, reason: "invalid_json" };
const invalidEnvelope = { ok: false, reason: "invalid_envelope" };
const unsupportedVersion = { ok: false, reason: "unsupported_version" };
const inspect = (text) => preflightSharedSetupEnvelope(Buffer.from(text), async () => {});
const bundle = (extension) => JSON.stringify({ schema, schema_version: 2, extension });

test("accepts both canonical native Shared Setup v2 envelopes with no profile data in the result", async () => {
  for (const platform of ["apple", "android"]) {
    const bytes = await readFile(new URL(`../../contracts/shared-setup/v2/fixtures/${platform}-shared-setup-v2.json`, import.meta.url));
    assert.deepEqual(await inspect(bytes), accepted);
  }
});

test("dispatches only the actual v2 integer token", async () => {
  for (const token of ["2.0", "2e0", "true", "\"2\"", "null", "[2]", "{}"]) {
    assert.deepEqual(await inspect(`{"schema":"${schema}","schema_version":${token}}`), invalidEnvelope);
  }
  for (const token of ["1", "0", "-2", "3", "9223372036854775808"]) {
    assert.deepEqual(await inspect(`{"schema":"${schema}","schema_version":${token}}`), unsupportedVersion);
  }
  assert.deepEqual(await inspect("[]"), invalidEnvelope);
  assert.deepEqual(await inspect('{"schema":"unknown","schema_version":2}'), invalidEnvelope);
  assert.deepEqual(await inspect(`{"schema":"${schema}"}`), invalidEnvelope);
  assert.deepEqual(await inspect(`{"schema":"${schema}","schema_version":1,"schema_version":2}`), invalidEnvelope);
  assert.deepEqual(await inspect(`{"schema":"${schema}","schema_version":2,"schema_version":1}`), invalidEnvelope);
  assert.deepEqual(await inspect(`{"schema":"${schema}","schema":"${schema}","schema_version":2}`), invalidEnvelope);
});

test("rejects unsafe scalar encodings, malformed JSON, and nonfinite values in unknown fields", async () => {
  for (const text of [
    '{"schema":', bundle("\ud800"), bundle("\udc00"),
    `{"schema":"${schema}","schema_version":2,"extension":{"history":1e400}}`,
    Buffer.concat([Buffer.from('{"extension":"'), Buffer.from([0xc0, 0xaf]), Buffer.from('"}')]),
  ]) {
    assert.deepEqual(await inspect(text), invalidJson);
  }
});

test("enforces depth, width, and Unicode scalar limits throughout ignored extension trees", async () => {
  const nested = (count) => `{"schema":"${schema}","schema_version":2,"extension":${"[".repeat(count)}null${"]".repeat(count)}}`;
  assert.deepEqual(await inspect(nested(19)), accepted);
  assert.deepEqual(await inspect(nested(20)), invalidJson);
  const object = (size) => Object.fromEntries(Array.from({ length: size }, (_, index) => [`k${index}`, null]));
  for (const value of [object(512), Array(512).fill(null)]) assert.deepEqual(await inspect(bundle(value)), accepted);
  for (const value of [object(513), Array(513).fill(null)]) assert.deepEqual(await inspect(bundle(value)), invalidJson);

  const astral = "🌙".repeat(65_536);
  assert.deepEqual(await inspect(bundle(astral)), accepted);
  assert.deepEqual(await inspect(bundle({ [astral]: null })), accepted);
  assert.deepEqual(await inspect(bundle(astral + "x")), invalidJson);
  assert.deepEqual(await inspect(bundle({ [astral + "x"]: null })), invalidJson);
});

test("bounds the total values and encoded bytes and permits cooperative cancellation", async () => {
  const arrays = Array.from({ length: 512 }, () => Array(511).fill(0));
  arrays[0].length -= 4;
  // Root and three fields, 512 child arrays, and exactly 261,628 leaves.
  assert.deepEqual(await inspect(bundle(arrays)), accepted);
  arrays[0].push(0);
  assert.deepEqual(await inspect(bundle(arrays)), invalidJson);

  let yields = 0;
  const oversized = await preflightSharedSetupEnvelope(Buffer.alloc(4_194_305), async () => { yields++; });
  assert.deepEqual(oversized, { ok: false, reason: "too_large" });
  assert.equal(yields, 0);
  const cancelled = new Error("stopped");
  await assert.rejects(preflightSharedSetupEnvelope(Buffer.from(bundle("x".repeat(65_536))), async () => {
    throw cancelled;
  }), (error) => error === cancelled);
});
