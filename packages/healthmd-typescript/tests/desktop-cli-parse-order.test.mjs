import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = value => createHash("sha256").update(value).digest("hex");
const fixture = readFileSync(new URL("./fixtures/desktop-cli-parse-order-native-v1.json", import.meta.url));
assert.equal(digest(fixture), "46f1f2d4059b0f7ea4fb048501ba54f353105f3d66e56aea3cbabe9a7e3d8625");
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 67);

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  for (const row of cases) {
    test(run.name + " preserves native CLI parse order " + row.name, async () => {
      let stdout = "";
      let stderr = "";
      const output = {
        stdout: { isTTY: false, write(value) { stdout += value; } },
        stderr: { write(value) { stderr += value; } },
      };
      const capabilities = new Proxy({}, {
        get() { assert.fail("offline validation accessed a native capability"); },
        getOwnPropertyDescriptor() { assert.fail("offline validation looked up a native capability"); },
      });
      assert.equal(await run(row.argv, output, capabilities), row.exit);
      assert.equal(Buffer.byteLength(stdout), row.stdout_bytes);
      assert.equal(digest(stdout), row.stdout_sha256);
      assert.equal(Buffer.byteLength(stderr), row.stderr_bytes);
    });
  }
}
