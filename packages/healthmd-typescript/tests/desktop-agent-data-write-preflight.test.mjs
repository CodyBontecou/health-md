import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const stream = value => ({ bytes: Buffer.byteLength(value), sha256: digest(value) });
const raw = readFileSync(new URL("./fixtures/desktop-agent-data-write-native-rust-v1.json", import.meta.url));
assert.equal(digest(raw), "36fb0c172057be722180b55a44192e653e4e3c794952a4f5ce694e52362b411f");
const { cases } = JSON.parse(raw);

for (const row of cases) {
  test(`Agent Data write preflight matches native Rust for ${row.name}`, async () => {
    const capabilities = new Proxy({}, {
      getOwnPropertyDescriptor(_, key) {
        assert.ok(row.name.endsWith("-missing-after-json"), "configured preflight inspected a native capability");
        assert.ok(row.name.startsWith("ingest") ? key === "localAgentDataIngestReplay" : [
          "localFirstDirectoryImport", "localDuplicateDirectoryImport",
          "localInvalidOnlyDirectoryRetry", "localExcludedOnlyDirectoryRetry",
        ].includes(key));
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

test("configured Agent Data write paths never admit a private native capability", async () => {
  const capabilityReads = new Proxy({}, {
    getOwnPropertyDescriptor() { assert.fail("read an unbound native capability"); },
  });
  for (const run of [runDesktopCli, runClosedDesktopCli]) {
    for (const [command, ...argv] of [
      ["import", "--directory=/synthetic/exports"],
      ["ingest", "--manifest=/synthetic/manifest", "--artifact=/synthetic/artifact"],
    ]) {
      let stdout = "", stderr = "";
      const exit = await run(["--json", "data", command, "--database=/synthetic/database", ...argv], {
        stdout: { write(value) { stdout += value; } },
        stderr: { write(value) { stderr += value; } },
      }, capabilityReads);
      assert.equal(exit, 2);
      assert.equal(stdout, "");
      assert.equal(stderr, "Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n");
    }
  }
});
