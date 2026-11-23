import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const stream = value => ({ bytes: Buffer.byteLength(value), sha256: digest(value) });
const raw = readFileSync(new URL("./fixtures/desktop-agent-data-serve-native-rust-v1.json", import.meta.url));
assert.equal(digest(raw), "e38171775a8246e4245808c8b6cd179e6bc41d2c6a1c1e068058f7a3cb3dc9de");
const { cases } = JSON.parse(raw);

for (const row of cases) {
  test(`Agent Data preflight matches default-feature Rust for ${row.name}`, async () => {
    const capabilities = new Proxy({}, {
      getOwnPropertyDescriptor(_, key) {
        assert.equal(row.name, "missing", "configured validation inspected a native capability");
        assert.equal(key, "localAgentDataStdio");
        return undefined;
      },
    });
    for (const run of [runDesktopCli, runClosedDesktopCli]) {
      let stdout = "", stderr = "";
      const exit = await run(row.argv, {
        stdout: { write(value) { stdout += value; } },
        stderr: { write(value) { stderr += value; } },
      }, capabilities);
      assert.deepEqual({ exit, stdout: stream(stdout), stderr: stream(stderr) },
        { exit: row.exit, stdout: row.stdout, stderr: row.stderr });
    }
  });
}
