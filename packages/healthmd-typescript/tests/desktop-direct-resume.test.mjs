import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const raw = readFileSync(new URL("./fixtures/desktop-direct-resume-native-v1.json", import.meta.url));
assert.equal(digest(raw), "618edc95653dcc4854fe827ccc547996c25165dc155d64eaebd89c2cccc80910");
const { cases } = JSON.parse(raw);
const id = cases[0].jobId;
const unavailable = { exit: 1, stdout: "", stderr: "healthmd: private native resume unavailable\n" };

function capability(argv, jobId, readBoundResume) {
  return Object.freeze({
    schema: "healthmd.native_direct_resume", schemaVersion: 1,
    argv: Object.freeze([...argv]), jobId, readBoundResume,
  });
}

async function capture(run, argv, capabilities, presentation = {}, delivered = {}) {
  // Delivery belongs to a separate native sink, including the JSONL receipt.
  let stdout = delivered.stdout ?? "";
  let stderr = delivered.stderr ?? "";
  const exit = await run(argv, {
    stdout: { isTTY: presentation.terminal ?? false, write(chunk) { stdout += chunk; } },
    stderr: { write(chunk) { stderr += chunk; } },
    presentation: { color: presentation.color ?? false, columns: presentation.columns ?? "80" },
  }, capabilities);
  return { exit, stdout, stderr };
}

const successful = {
  jobId: id, outcome: "delivered", product: "v1_raw", status: "success",
  format: "json", destination: "stdout", receipt: null,
};
const formats = [
  ["json", { terminal: true }, ["--json"]],
  ["human-40", { columns: "40" }, ["--human"]],
  ["color-80", { terminal: true, color: true }, []],
];
const products = ["v1_raw", "v1_extract", "v1_generated", "v2_raw", "v2_generated", "v2_daily_records"];
for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(run.name + " matches the native pause before Android confirmation", async () => {
    const jobId = "aabb1234-5678-4abc-8def-012345678901";
    const argv = ["--json", "--port", "0", "resume", jobId, "--no-wake", "--wake-timeout", "0",
      "--timeout", "8", "--format", "json"];
    const owner = capability(argv, jobId, async () => ({ jobId, outcome: "failure", reason: "direct_export_paused" }));
    const result = await capture(run, argv, { directResume: owner });
    assert.equal(result.exit, 1);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.byteLength(result.stdout), 554);
    assert.equal(digest(result.stdout), "187d5189c83f2fb51ee7f4cd930ee3d41803a52a871e531050445bf025d4a9aa");
  });

  for (const row of cases) {
    for (const [key, presentation, globalFlags] of formats) {
      test(`${run.name} matches native resume ${row.name} in ${key}`, async () => {
        const argv = [...globalFlags, "resume", `urn:uuid:${row.jobId.toUpperCase()}`, ...row.flags];
        let reads = 0;
        const owner = capability(argv, row.jobId, async function (...args) {
          assert.equal(this, owner);
          assert.deepEqual(args, []);
          reads += 1;
          return { jobId: row.jobId, outcome: "failure", reason: row.reason };
        });
        const result = await capture(run, argv, { directResume: owner }, presentation);
        assert.equal(result.exit, 1);
        assert.equal(result.stderr, "");
        assert.equal(reads, 1);
        assert.equal(Buffer.byteLength(result.stdout), row[key].bytes);
        assert.equal(digest(result.stdout), row[key].sha256);
      });
    }
  }

  for (const product of products) {
    test(run.name + " keeps native delivery and exit semantics for " + product, async () => {
      const formats = product === "v1_extract" || product === "v2_raw" ? ["json", "jsonl"] : ["json"];
      for (const format of formats) for (const toDestination of [true, false]) {
        for (const status of ["success", "partial_success"]) for (const allow of [false, true]) {
          const derivedFormat = product === "v2_raw" && format === "jsonl";
          const argv = ["--human", "resume", id,
            ...(derivedFormat ? [] : ["--format", format]),
            ...(allow ? ["--allow-partial"] : []),
            ...(toDestination ? ["--output", "/synthetic/resume"] : []),
          ];
          const receipt = product === "v1_extract" && format === "jsonl"
            ? toDestination ? "sidecar" : "stderr" : null;
          const view = {
            ...successful, product, status, format, destination: toDestination ? "file" : "stdout", receipt,
          };
          const native = { directResume: capability(argv, id, async () => view) };
          if (product === "v1_extract" && status === "partial_success" && !allow) {
            assert.deepEqual(await capture(run, argv, native), unavailable);
          } else {
            const stdout = toDestination ? "" : '{"synthetic":"Ω"}\n';
            const stderr = receipt === "stderr" ? '{"synthetic_receipt":true}\n' : "";
            const exit = status === "success" || product === "v1_generated" || allow ? 0 : 1;
            assert.deepEqual(await capture(run, argv, native, {}, { stdout, stderr }), { exit, stdout, stderr });
          }
        }
      }
    });
  }

  test(run.name + " preflights resume before reading native recovery", async () => {
    const spy = new Proxy({}, { getOwnPropertyDescriptor(_target, key) { assert.notEqual(key, "directResume"); } });
    for (const argv of [
      ["resume"], ["resume", "--help"], ["resume", "bad"], ["resume", id, "--timeout", "4"],
      ["resume", id, "--format", "csv"], ["--transport", "nearby", "resume", id],
    ]) assert.deepEqual(await capture(run, argv, spy), await capture(run, argv, {}));
  });

  test(run.name + " refuses crossed resume views and unbound delivery", async () => {
    const argv = ["resume", id];
    let reads = 0;
    const read = async () => { reads += 1; return successful; };
    const wrong = capability(["resume", id, "--allow-partial"], id, read);
    assert.deepEqual(await capture(run, argv, { directResume: wrong }), unavailable);
    const accessor = Object.defineProperty({}, "directResume", { get() { assert.fail("accessor evaluated"); } });
    assert.deepEqual(await capture(run, argv, accessor), unavailable);
    assert.equal(reads, 0);
    for (const view of [
      { ...successful, jobId: cases[1].jobId },
      { ...successful, product: "unsupported" },
      { ...successful, format: "jsonl" },
      { ...successful, product: "v1_extract", format: "jsonl", receipt: "stderr" },
      { ...successful, destination: "file" },
      { ...successful, receipt: "stderr" },
      { ...successful, outputPath: "/synthetic/sidecar" },
      { jobId: id, outcome: "failure", reason: "iphone_jsonl_requires_extract" },
      { jobId: id, outcome: "failure", reason: "__proto__" },
      Object.defineProperty({ ...successful }, "outcome", { get() { assert.fail("getter evaluated"); } }),
    ]) {
      assert.deepEqual(await capture(run, argv, { directResume: capability(argv, id, async () => view) }), unavailable);
    }
  });
}

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
function replay(frame, runner = "private-agent-data-runner.mjs", suffix = [{ close: true }]) {
  const child = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${dist}`,
    `${dist}/desktop/internal/${runner}`], {
    input: [{ probe: 1 }, frame, ...suffix].map(value => JSON.stringify(value) + "\n").join(""),
    encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(child.error);
  const [probe, ...frames] = child.stdout.trimEnd().split("\n").map(line => JSON.parse(line));
  assert.equal(probe.version, 1);
  return { exit: child.status, stderr: child.stderr, frames };
}

test("sealed resume only returns a projection receipt", () => {
  const frame = {
    version: 1, role: "direct_bound_resume_compare", argv: ["resume", id],
    view: successful, presentation: { terminal: false, color: false, columns: null },
  };
  assert.deepEqual(replay(frame), { exit: 0, stderr: "", frames: [{
    exit: 0, stdoutBytes: 0, stdoutSha256: digest(""), stderrBytes: 0, consumed: 1,
  }] });
  const row = cases[0];
  const failure = { ...frame, view: { outcome: "failure", jobId: id, reason: row.reason } };
  assert.deepEqual(replay(failure), { exit: 0, stderr: "", frames: [{
    exit: 1, stdoutBytes: row.json.bytes, stdoutSha256: row.json.sha256, stderrBytes: 0, consumed: 1,
  }] });
  assert.deepEqual(replay({ ...frame, view: { ...successful, artifact: "x".repeat(8192) } }), {
    exit: 2, stderr: "Private Agent Data runner unavailable.\n", frames: [],
  });
});

test("the offline Windows preview runner replays settled resume with the same digest receipt", () => {
  const runner = "private-export-result-runner.mjs";
  const frame = {
    version: 1, role: "direct_bound_resume_compare", argv: ["resume", id],
    view: successful, presentation: { terminal: false, color: false, columns: null },
  };
  assert.deepEqual(replay(frame, runner), { exit: 0, stderr: "", frames: [{
    exit: 0, stdoutBytes: 0, stdoutSha256: digest(""), stderrBytes: 0, consumed: 1,
  }] });
  for (const [key, presentation, globalFlags] of formats) {
    const row = cases.find(row => row.reason === "direct_export_paused") ?? cases[0];
    const input = { ...frame,
      argv: [...globalFlags, "resume", `urn:uuid:${row.jobId.toUpperCase()}`, ...row.flags],
      view: { jobId: row.jobId, outcome: "failure", reason: row.reason },
      presentation: { terminal: false, color: false, columns: "80", ...presentation },
    };
    assert.deepEqual(replay(input, runner), { exit: 0, stderr: "", frames: [{
      exit: 1, stdoutBytes: row[key].bytes, stdoutSha256: row[key].sha256, stderrBytes: 0, consumed: 1,
    }] });
  }
  for (const input of [
    { ...frame, argv: ["direct", "status", id] },
    { ...frame, view: { ...successful, jobId: cases[1].jobId } },
    { ...frame, view: { ...successful, artifact: "synthetic" } },
    { ...frame, presentation: { ...frame.presentation, columns: "x".repeat(8192) } },
    { ...frame, role: "direct_bound_cancellation_compare" },
  ]) assert.deepEqual(replay(input, runner), { exit: 1, stderr: "", frames: [] });
  const extra = replay(frame, runner, [frame, { close: true }]);
  assert.equal(extra.exit, 1);
  assert.equal(extra.stderr, "");
  assert.equal(extra.frames.length, 1);
});
