import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";
import { runCodexSetupPreflight } from "../dist/desktop/internal/codex-setup-preflight.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const result = bytes => ({ bytes: Buffer.byteLength(bytes), sha256: digest(bytes) });
const fixture = readFileSync(new URL("./fixtures/desktop-codex-setup-preflight-native-rust-v1.json", import.meta.url));
assert.equal(digest(fixture), "a307cf954bea85787e551581aba9a3d70add0cd1f809b97ac13ebed5bbb31ef6");
const { cases } = JSON.parse(fixture);
const noCapabilities = new Proxy({}, {
  getOwnPropertyDescriptor() { assert.fail("Codex setup preflight inspected a native capability"); },
});

for (const row of cases) {
  test(`matches the native Codex setup preflight for ${row.case}`, async () => {
    for (const run of [runDesktopCli, runClosedDesktopCli]) {
      let stdout = "";
      let stderr = "";
      const exit = await run(row.argv, {
        stdout: { write(value) { stdout += value; } },
        stderr: { write(value) { stderr += value; } },
      }, noCapabilities);
      assert.deepEqual({ exit, stdout: result(stdout), stderr: result(stderr) },
        { exit: row.exit, stdout: row.stdout, stderr: row.stderr });
    }
  });
}

test("leaves the accepted timeout boundaries and default to the setup owner", () => {
  const stream = { write() { assert.fail("accepted setup emitted a preflight response"); } };
  for (const timeout of [[], ["--pairing-timeout", "10"], ["--pairing-timeout=600"]]) {
    assert.equal(runCodexSetupPreflight(["setup", "codex", "--skip-pairing", ...timeout],
      { stdout: stream, stderr: stream }, false), undefined);
  }
});
