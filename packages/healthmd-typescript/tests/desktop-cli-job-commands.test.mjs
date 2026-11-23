import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = data => createHash("sha256").update(data).digest("hex");
const raw = readFileSync(new URL("./fixtures/desktop-cli-job-commands-native-rust-v1.json", import.meta.url));
assert.equal(digest(raw), "eff1eb430578e047ac692300f66442706664d559c944a4df48ddbbd50892af6b");
const { cases } = JSON.parse(raw);
const capabilities = new Proxy({}, {
  get() { assert.fail("offline job accessed a native capability"); },
  getOwnPropertyDescriptor() { assert.fail("offline job looked up a native capability"); },
});

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  for (const row of cases) {
    test(run.name + " matches native job preflight " + row.name, async () => {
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
