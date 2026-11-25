import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const runner = new URL("desktop/internal/private-agent-data-runner.mjs", new URL("../dist/", import.meta.url));
const { cases } = JSON.parse(readFileSync(new URL("./fixtures/desktop-direct-source-status-native-v1.json", import.meta.url)));
const emptyDigest = createHash("sha256").digest("hex");
const base = {
  version: 1, role: "direct_source_status_compare", argv: ["--json", "status"], view: cases[0].view,
  presentation: { terminal: false, color: false, columns: null },
};

function run(frame, close = { close: true }, permission = true) {
  const child = spawnSync(process.execPath, [
    ...(permission ? ["--permission", `--allow-fs-read=${dist}`] : []), fileURLToPath(runner),
  ], {
    input: [{ probe: 1 }, frame, close].map(value => JSON.stringify(value) + "\n").join(""),
    encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(child.error);
  const frames = child.stdout.trimEnd() ? child.stdout.trimEnd().split("\n").map(line => JSON.parse(line)) : [];
  if (permission) assert.equal(frames.shift()?.version, 1);
  return { exit: child.status, stderr: child.stderr, frames };
}

for (const row of cases) {
  test("Sealed status comparison returns only an output receipt for " + row.name, () => {
    const result = run({ ...base, view: row.view });
    assert.deepEqual(result, {
      exit: 0, stderr: "", frames: [{
        exit: 0, stdoutBytes: row.json.bytes, stdoutSha256: row.json.sha256,
        stderrBytes: 0, consumed: 1,
      }],
    });
  });
}

test("Sealed source readiness rejects the wrong job and malformed views", () => {
  const job = run({ ...base, argv: ["status", "--job", cases[3].view.source.activeJobId] });
  assert.equal(job.frames[0].consumed, 0);
  assert.notEqual(job.frames[0].exit, 0);

  const invalid = run({ ...base, view: { ...base.view, port: -1 } });
  assert.deepEqual(invalid, {
    exit: 0, stderr: "", frames: [{
      exit: 1, stdoutBytes: 0, stdoutSha256: emptyDigest,
      stderrBytes: Buffer.byteLength("healthmd: private native source status unavailable\n"), consumed: 1,
    }],
  });
});

test("Sealed readiness comparison requires permission, bounded inputs and close", () => {
  const message = "Private Agent Data runner unavailable.\n";
  assert.deepEqual(run(base, { close: true }, false), { exit: 2, stderr: message, frames: [] });
  for (const frame of [
    { ...base, version: 2 },
    { ...base, view: { ...base.view, unexpected: "x".repeat(8192) } },
    { ...base, extra: "synthetic" },
  ]) assert.deepEqual(run(frame), { exit: 2, stderr: message, frames: [] });
  const missingClose = run(base, { close: false });
  assert.equal(missingClose.frames.length, 1);
  assert.equal(missingClose.exit, 2);
  assert.equal(missingClose.stderr, message);
});
