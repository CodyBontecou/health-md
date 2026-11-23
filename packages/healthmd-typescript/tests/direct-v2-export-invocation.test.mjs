import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pathToFileURL } from "node:url";

const dist = process.env.HEALTHMD_V2_INVOCATION_TEST_DIST === undefined
  ? new URL("../dist/", import.meta.url)
  : pathToFileURL(process.env.HEALTHMD_V2_INVOCATION_TEST_DIST + "/");
const { prepareDirectV2ExportInvocation } = await import(new URL("desktop/internal/direct-v2-export-invocation.js", dist));
const sha256 = value => createHash("sha256").update(value).digest("hex");
const bytes = readFileSync(new URL("./fixtures/direct-v2-export-invocation-native-v1.json", import.meta.url));
assert.equal(sha256(bytes), "6f3e51682a9616be5a0d134686b62c237380fe071ac0fd21bfc83ba68df97452");
const { cases, context, schema } = JSON.parse(bytes);
assert.equal(schema, "healthmd.direct_v2_export_invocation_native/v1");

for (const row of cases) {
  test("matches native v2 invocation " + row.name, async () => {
    let hashCalls = 0;
    const run = () => prepareDirectV2ExportInvocation(row.input, context, async payload => {
      hashCalls++;
      assert.deepEqual(JSON.parse(Buffer.from(payload).toString("utf8")), row.expected.request);
      return sha256(payload);
    }, async () => {});
    if ("error" in row.expected) {
      await assert.rejects(run, error => error.code === row.expected.code && error.message === row.expected.error);
      assert.equal(hashCalls, 0);
      return;
    }
    const { request, fingerprint, envelope, timeoutSeconds } = await run();
    assert.deepEqual(request, row.expected.request);
    assert.equal(fingerprint, row.expected.fingerprint);
    assert.equal(timeoutSeconds, row.expected.timeoutSeconds);
    assert.deepEqual(Buffer.from(envelope), Buffer.from(row.expected.envelope_utf8));
    assert.equal(hashCalls, 1);
  });
}

test("rejects a native clock value that is not a canonical whole UTC second", async () => {
  await assert.rejects(() => prepareDirectV2ExportInvocation(cases[0].input, {
    ...context, createdAt: "2026-12-28T19:06:11.001Z",
  }, async () => assert.fail("invalid clock reached the hash owner"), async () => {}), {
    message: "invalid native export creation time",
  });
});
