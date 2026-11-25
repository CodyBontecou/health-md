import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = data => createHash("sha256").update(data).digest("hex");
const raw = readFileSync(new URL("./fixtures/desktop-direct-offline-native-rust-v1.json", import.meta.url));
assert.equal(digest(raw), "1d18e6b6bb3af2c31a085d272f3e20923e423ce5b83357ca53c85ce6d6666d2e");
const { cases } = JSON.parse(raw);
for (const run of [runDesktopCli, runClosedDesktopCli]) {
  const capabilities = new Proxy({}, {
    get() { assert.fail("offline command accessed an injected native capability"); },
    getOwnPropertyDescriptor() { assert.fail("offline command looked up a native capability"); },
  });
  for (const row of cases) {
    test(run.name + " matches native Direct offline " + row.name, async () => {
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

test("confirmed trust operations still require a qualified native host", async () => {
  const capabilities = new Proxy({}, {
    get() { assert.fail("preview tried to open a native capability"); },
    getOwnPropertyDescriptor() { assert.fail("preview tried to look up a native capability"); },
  });
  for (const run of [runDesktopCli, runClosedDesktopCli]) {
    for (const argv of [
      ["direct", "unpair", "11111111-1111-4111-8111-111111111111"],
      ["direct", "reset-trust", "--confirm"],
      ["direct", "pair", "--timeout=10"],
    ]) {
      let stdout = "";
      let stderr = "";
      const output = {
        stdout: { write(chunk) { stdout += chunk; } },
        stderr: { write(chunk) { stderr += chunk; } },
      };
      // Pairing has no preview route. Unpair and reset require a bound native result.
      const native = argv[1] === "pair" ? capabilities : {};
      assert.equal(await run(argv, output, native), 2);
      assert.equal(stdout, "");
      assert.equal(stderr, "Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n");
    }
  }
});
