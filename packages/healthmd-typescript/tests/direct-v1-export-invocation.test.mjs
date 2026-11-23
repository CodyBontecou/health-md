import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pathToFileURL } from "node:url";

const dist = process.env.HEALTHMD_V1_INVOCATION_TEST_DIST === undefined
  ? new URL("../dist/", import.meta.url)
  : pathToFileURL(process.env.HEALTHMD_V1_INVOCATION_TEST_DIST + "/");
const { serializeDesktopJson } = await import(new URL("desktop/json.js", dist));
const {
  buildDirectV1ExtractInvocation, buildDirectV1GeneratedInvocation, buildDirectV1RawInvocation,
} = await import(new URL("operations/direct-v1-export-invocation.js", dist));

const sha256 = input => createHash("sha256").update(input).digest("hex");
const raw = readFileSync(new URL("./fixtures/direct-v1-export-invocation-native-v1.json", import.meta.url));
assert.equal(sha256(raw), "05181c5b7b883cefbb545c38df87b7fa51810d89da8ee182ff224e362bb56679");
const { schema, context, cases } = JSON.parse(raw);
assert.equal(schema, "healthmd.direct_v1_export_invocation_native/v1");

const build = {
  generated: buildDirectV1GeneratedInvocation,
  raw: buildDirectV1RawInvocation,
  extract: buildDirectV1ExtractInvocation,
};

for (const row of cases) {
  test("matches native v1 invocation " + row.name, () => {
    const invoke = () => build[row.mode](row.input, context);
    if ("error" in row.expected) {
      assert.throws(invoke, error => error.code === row.expected.code && error.message === row.expected.error);
      return;
    }
    const result = invoke();
    assert.deepEqual(result, row.expected.invocation);
    const canonical = serializeDesktopJson(result.request);
    assert.equal(canonical, row.expected.canonical_utf8);
    assert.deepEqual({ version: 1, sha256: sha256(canonical) }, row.expected.fingerprint);
  });
}
