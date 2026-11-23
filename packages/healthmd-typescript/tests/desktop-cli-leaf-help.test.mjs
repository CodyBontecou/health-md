import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const raw = readFileSync(new URL("./fixtures/desktop-cli-leaf-help-native-rust-v1.json", import.meta.url));
assert.equal(sha256(raw), "a090f7d71cfa6c08382a569371915a9ded60df39f6443cc8ab6eb92cb959cc46");
const { cases, responses } = JSON.parse(raw);
const noCapabilities = new Proxy({}, {
  getOwnPropertyDescriptor() { assert.fail("nested discovery inspected native capabilities"); },
});

for (const row of cases) {
  test(`matches native discovery for ${row.argv.join(" ")}`, async () => {
    for (const host of [runDesktopCli, runClosedDesktopCli]) {
      let stdout = "";
      let stderr = "";
      const exit = await host(row.argv, {
        stdout: { write(value) { stdout += value; } },
        stderr: { write(value) { stderr += value; } },
      }, noCapabilities);
      const expected = responses[row.response];
      assert.deepEqual({ exit, stdout, stderr }, expected);
      assert.equal(sha256(stdout), row.stdout_sha256);
      assert.equal(sha256(stderr), row.stderr_sha256);
    }
  });
}
