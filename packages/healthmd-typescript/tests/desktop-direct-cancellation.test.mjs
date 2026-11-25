import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const raw = readFileSync(new URL("./fixtures/desktop-direct-cancellation-native-v1.json", import.meta.url));
assert.equal(digest(raw), "5d4d9e825e146c2cec0efdafb6e949e9d44edd80097c7c8caee58bf168c6c343");
const { cases } = JSON.parse(raw);
const unavailable = { exit: 1, stdout: "", stderr: "healthmd: private native cancellation unavailable\n" };

function capability(argv, jobId, readBoundCancellation) {
  return Object.freeze({
    schema: "healthmd.native_direct_cancellation", schemaVersion: 1,
    argv: Object.freeze([...argv]), jobId, readBoundCancellation,
  });
}

async function capture(run, argv, native, presentation = {}) {
  let stdout = "";
  let stderr = "";
  const exit = await run(argv, {
    stdout: { isTTY: presentation.terminal ?? false, write(chunk) { stdout += chunk; } },
    stderr: { write(chunk) { stderr += chunk; } },
    presentation: { color: presentation.color ?? false, columns: presentation.columns ?? "80" },
  }, native);
  return { exit, stdout, stderr };
}

const formats = [
  ["json", {}, id => ["cancel", id]],
  ["json", { terminal: true, color: true }, id => ["--json", "cancel", id]],
  ...[40, 80, 160].flatMap(width => [false, true].map(color => [
    `${color ? "color" : "human"}-${width}`,
    { terminal: color, color, columns: String(width) },
    id => ["--human", "cancel", `urn:uuid:${id.toUpperCase()}`, "--wake-timeout", "0"],
  ])),
];
for (const run of [runDesktopCli, runClosedDesktopCli]) {
  for (const row of cases) {
    for (const [index, [key, presentation, argumentsFor]] of formats.entries()) {
      test(`${run.name} renders native cancellation ${row.name} ${index}`, async () => {
        const argv = argumentsFor(row.view.jobId);
        let calls = 0;
        const owner = capability(argv, row.view.jobId, async function (...args) {
          calls += 1;
          assert.equal(this, owner);
          assert.deepEqual(args, []);
          return row.view;
        });
        const result = await capture(run, argv, { directCancellation: owner }, presentation);
        assert.equal(result.exit, row.nativeExit);
        assert.equal(result.stderr, "");
        assert.equal(calls, 1);
        assert.equal(Buffer.byteLength(result.stdout), row[key].bytes);
        assert.equal(digest(result.stdout), row[key].sha256);
      });
    }
  }

  test(run.name + " preflights help, guidance, transport and timeout before reading cancellation", async () => {
    const native = new Proxy({}, {
      getOwnPropertyDescriptor(_target, name) {
        assert.notEqual(name, "directCancellation");
      },
    });
    const id = cases[0].view.jobId;
    for (const argv of [
      ["cancel"], ["cancel", "--help"], ["cancel", "wrong"], ["cancel", id, "--wake-timeout", "3601"],
      ["--transport", "nearby", "cancel", id], ["--json", "status", "--job", id],
    ]) assert.deepEqual(await capture(run, argv, native), await capture(run, argv, {}));
  });

  test(run.name + " fails closed on crossed native owners or malformed outcomes", async () => {
    const view = cases[0].view;
    const argv = ["cancel", view.jobId];
    let calls = 0;
    let getters = 0;
    const read = async () => { calls += 1; return view; };
    const owner = capability(argv, view.jobId, read);
    const wrongBindings = [
      capability(argv.toReversed(), view.jobId, read),
      capability(argv, cases[3].view.jobId, read),
      { ...owner },
      Object.freeze({ ...owner, schemaVersion: 2 }),
      Object.freeze({ ...owner, argv }),
    ];
    const hostileArgv = [...argv];
    Object.defineProperty(hostileArgv, 1, { get() { getters += 1; return view.jobId; } });
    wrongBindings.push(Object.freeze({ ...owner, argv: Object.freeze(hostileArgv) }));
    for (const binding of wrongBindings) {
      assert.deepEqual(await capture(run, argv, { directCancellation: binding }), unavailable);
    }
    const accessor = Object.defineProperty({}, "directCancellation", { get() { getters += 1; return owner; } });
    assert.deepEqual(await capture(run, argv, accessor), unavailable);
    assert.equal(calls, 0);
    assert.equal(getters, 0);
    for (const reply of [
      { ...view, jobId: cases[3].view.jobId },
      { ...view, protocol: 3 }, { ...view, outcome: "failure" },
      { ...view, outcome: "failure", protocol: null, error: "__proto__" },
      { ...view, outcome: "failure", protocol: 1, error: "job_not_found" },
      { ...view, error: "job_not_found" }, { ...view, extra: "native detail" },
      Object.defineProperty({ ...view }, "outcome", { get() { getters += 1; return view.outcome; } }),
    ]) {
      const binding = capability(argv, view.jobId, async () => reply);
      assert.deepEqual(await capture(run, argv, { directCancellation: binding }), unavailable);
    }
    const thenable = { then() { calls += 1; } };
    const binding = capability(argv, view.jobId, () => thenable);
    assert.deepEqual(await capture(run, argv, { directCancellation: binding }), unavailable);
    assert.equal(calls, 0);
    assert.equal(getters, 0);
  });
}

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
function replay(frame, close = { close: true }, runner = "private-agent-data-runner.mjs") {
  const child = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${dist}`,
    `${dist}/desktop/internal/${runner}`], {
    input: [{ probe: 1 }, frame, close].map(value => JSON.stringify(value) + "\n").join(""),
    encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(child.error);
  const [probe, ...frames] = child.stdout.trimEnd().split("\n").map(line => JSON.parse(line));
  assert.equal(probe.version, 1);
  return { exit: child.status, stderr: child.stderr, frames };
}

for (const row of cases) {
  test("sealed cancellation reports only the ordinary command receipt for " + row.name, () => {
    const frame = {
      version: 1, role: "direct_bound_cancellation_compare", argv: ["cancel", row.view.jobId],
      view: row.view, presentation: { terminal: true, color: true, columns: "40" },
    };
    const expected = row["color-40"];
    const receipt = { exit: 0, stderr: "", frames: [{
      exit: row.nativeExit, stdoutBytes: expected.bytes, stdoutSha256: expected.sha256, stderrBytes: 0, consumed: 1,
    }] };
    assert.deepEqual(replay(frame), receipt);
    assert.deepEqual(replay(frame, { close: true }, "private-export-result-runner.mjs"), receipt);
  });
}

test("sealed cancellation requires close and refuses an outsize view", () => {
  const view = cases[0].view;
  const frame = {
    version: 1, role: "direct_bound_cancellation_compare", argv: ["cancel", view.jobId],
    view, presentation: { terminal: false, color: false, columns: null },
  };
  const missingClose = replay(frame, { close: false });
  assert.equal(missingClose.exit, 2);
  assert.equal(missingClose.frames.length, 1);
  assert.deepEqual(replay({ ...frame, view: { ...view, unexpected: "x".repeat(8192) } }), {
    exit: 2, stderr: "Private Agent Data runner unavailable.\n", frames: [],
  });
});

test("offline Windows cancellation restricts the exchange to one matching native outcome", () => {
  const runner = "private-export-result-runner.mjs";
  const view = cases[0].view;
  const frame = {
    version: 1, role: "direct_bound_cancellation_compare", argv: ["cancel", view.jobId],
    view, presentation: { terminal: false, color: false, columns: null },
  };
  for (const invalid of [
    { ...frame, argv: ["status", "--job", view.jobId] },
    { ...frame, argv: ["cancel", "beef0000-0000-4000-8000-000000000001"] },
    { ...frame, view: { ...view, outcome: "fabricated" } },
    { ...frame, view: { ...view, path: "synthetic" } },
    { ...frame, presentation: { ...frame.presentation, columns: "x".repeat(8192) } },
  ]) assert.deepEqual(replay(invalid, { close: true }, runner), { exit: 1, stderr: "", frames: [] });
  const second = replay(frame, frame, runner);
  assert.equal(second.exit, 1);
  assert.equal(second.stderr, "");
  assert.equal(second.frames.length, 1);
});
