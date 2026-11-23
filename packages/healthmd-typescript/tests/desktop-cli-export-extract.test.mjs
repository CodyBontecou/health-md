import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";
import { runExportExtractPreflight } from "../dist/desktop/internal/export-extract-preflight.js";

const digest = value => createHash("sha256").update(value).digest("hex");
const raw = readFileSync(new URL("./fixtures/desktop-cli-export-extract-native-rust-v1.json", import.meta.url));
assert.equal(digest(raw), "85434f8451103374670977d2f25103ff66c23ef4d08a0241f144e007991d56bb");
const { cases } = JSON.parse(raw);
const capabilities = new Proxy({}, {
  get() { assert.fail("Offline guidance accessed a native capability"); },
  getOwnPropertyDescriptor() { assert.fail("Offline guidance looked up a native capability"); },
});

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  for (const row of cases) {
    test(run.name + " matches native export/extract " + row.name, async () => {
      let stdout = "";
      let stderr = "";
      const output = {
        stdout: { isTTY: row.terminal, write(value) { stdout += value; } },
        stderr: { write(value) { stderr += value; } },
        presentation: { color: row.color, ...(row.columns === null ? {} : { columns: row.columns }) },
      };
      assert.equal(await run(row.argv, output, capabilities), row.exit);
      assert.equal(Buffer.byteLength(stdout), row.stdout_bytes);
      assert.equal(digest(stdout), row.stdout_sha256);
      assert.equal(Buffer.byteLength(stderr), row.stderr_bytes);
    });
  }
}

test("complete requests reach the incumbent boundary without an offline result", () => {
  const write = () => assert.fail("Offline preflight produced an execution result");
  const output = { stdout: { write }, stderr: { write } };
  for (const argv of [
    ["export", "--yesterday", "--raw", "--full-corpus"],
    ["export", "--yesterday", "--destination", "/synthetic-only", "--use-iphone-settings"],
    ["extract", "--all", "--all-metrics", "--object", "archive", "--timeout=5", "--wake-timeout=3600"],
    ["extract", "--metric", "sleep_total", "--metric", "steps", "--last=2"],
    ["query", "--arguments", "export"],
  ]) assert.equal(runExportExtractPreflight(argv, output, false), undefined, argv.join(" "));
});
