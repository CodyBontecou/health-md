import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = value => createHash("sha256").update(value).digest("hex");
function load(version, expected) {
  const bytes = readFileSync(new URL(`./fixtures/desktop-direct-v${version}-job-status-native-v1.json`, import.meta.url));
  assert.equal(digest(bytes), expected);
  return JSON.parse(bytes).cases.map(row => ({ ...row, version }));
}
const cases = [
  ...load(1, "c0eacdc4ec286cc61e7841f550216633b301a552fb6629f8aba96bc408889dbd"),
  ...load(2, "8a7d4a13770363e516cf3144ac6475a239adbdde44d4b58939ac4d65dede494e"),
];
const refusal = { exit: 1, stdout: "", stderr: "healthmd: private native job status unavailable\n" };

async function execute(run, argv, capabilities, columns = "52") {
  let stdout = "", stderr = "";
  const exit = await run(argv, {
    stdout: { write(value) { stdout += value; } },
    stderr: { write(value) { stderr += value; } },
    presentation: { columns, color: false },
  }, capabilities);
  return { exit, stdout, stderr };
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  for (const row of cases) {
    test(run.name + ` projects native v${row.version} job ` + row.name, async () => {
      for (const { argv, columns, stdoutBytes, stdoutSha } of row.outputs) {
        let reads = 0;
        const binding = Object.freeze({
          schema: `healthmd.native_direct_v${row.version}_job_status`, schemaVersion: 1,
          jobId: row.nativeView.jobId, argv: Object.freeze([...argv]),
          async readBoundJobStatus(...values) {
            assert.deepEqual(values, []);
            assert.equal(++reads, 1);
            return row.nativeView;
          },
        });
        const result = await execute(run, argv, { [`directV${row.version}JobStatus`]: binding }, columns);
        assert.equal(result.exit, 0);
        assert.equal(reads, 1);
        assert.equal(result.stderr, "");
        assert.equal(Buffer.byteLength(result.stdout), stdoutBytes);
        assert.equal(digest(result.stdout), stdoutSha);
      }
    });
  }

  test(run.name + " rejects crossed or accessor status capabilities before read", async () => {
    const { nativeView, outputs: [{ argv }] } = cases[0];
    const trusted = {
      schema: "healthmd.native_direct_v1_job_status", schemaVersion: 1,
      jobId: nativeView.jobId, argv: Object.freeze([...argv]),
      readBoundJobStatus() { assert.fail("crossed binding ran"); },
    };
    const accessor = Object.freeze(Object.defineProperty({ ...trusted }, "jobId", {
      get() { assert.fail("accessor was invoked"); },
    }));
    for (const directV1JobStatus of [
      trusted,
      accessor,
      Object.freeze({ ...trusted, jobId: cases[1].nativeView.jobId }),
      Object.freeze({ ...trusted, argv: Object.freeze([...argv, "--port=0"]) }),
      Object.freeze({ ...trusted, extra: true }),
    ]) {
      assert.deepEqual(await execute(run, argv, { directV1JobStatus }), refusal);
    }
  });

  test(run.name + " refuses a crossed or invalid native job view after one read", async () => {
    const { nativeView, outputs: [{ argv }] } = cases[0];
    for (const view of [
      { ...nativeView, jobId: cases[1].nativeView.jobId },
      { ...nativeView, state: "__proto__" },
      { ...nativeView, committedBytes: "68719476737" },
      { ...nativeView, totalDays: "0", processedDays: "1" },
      { ...nativeView, expiresAt: nativeView.createdAt },
      { ...nativeView, failureReason: "private input" },
    ]) {
      let calls = 0;
      const directV1JobStatus = Object.freeze({
        schema: "healthmd.native_direct_v1_job_status", schemaVersion: 1,
        jobId: nativeView.jobId, argv: Object.freeze([...argv]),
        readBoundJobStatus() { assert.equal(++calls, 1); return view; },
      });
      assert.deepEqual(await execute(run, argv, { directV1JobStatus }), refusal);
      assert.equal(calls, 1);
    }
  });
  test(run.name + " rejects crossed v2 products, failure state or ambiguous native status authorities", async () => {
    const row = cases.find(item => item.version === 2 && item.nativeView.failure !== null);
    const argv = row.outputs[0].argv;
    const good = row.nativeView;
    const valid = makeV2(() => good);
    function makeV2(readBoundJobStatus) {
      return Object.freeze({ schema: "healthmd.native_direct_v2_job_status", schemaVersion: 1,
        jobId: good.jobId, argv: Object.freeze([...argv]), readBoundJobStatus });
    }
    for (const view of [
      { ...good, productId: "android_unknown_product" },
      { ...good, destinationPath: "/foreign" },
      { ...good, failure: { ...good.failure, jobId: cases[0].nativeView.jobId } },
      { ...good, failure: { ...good.failure, code: "unknown" } },
      { ...good, failure: { ...good.failure, phase: "unknown" } },
      { ...good, failure: { ...good.failure, retryable: "true" } },
    ]) {
      assert.deepEqual(await execute(run, argv, {
        directV2JobStatus: makeV2(() => view),
      }), refusal);
    }
    const unavailable = makeV2(() => assert.fail("ambiguous binding ran"));
    assert.deepEqual(await execute(run, argv, {
      directV1JobStatus: unavailable, directV2JobStatus: unavailable,
    }), refusal);
    assert.equal((await execute(run, argv, { directV2JobStatus: valid })).exit, 0);
  });
}
