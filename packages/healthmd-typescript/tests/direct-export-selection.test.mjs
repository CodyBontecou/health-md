import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ExportSelectionError, normalizeExtractSelection, normalizeGeneratedFileSelection,
} from "../dist/operations/direct-export-selection.js";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = value => createHash("sha256").update(value).digest("hex");
function nativeFixture(name, expected) {
  const bytes = readFileSync(new URL("./fixtures/" + name + ".json", import.meta.url));
  assert.equal(digest(bytes), expected);
  return JSON.parse(bytes);
}

const normalized = nativeFixture("direct-export-selection-native-v1",
  "3bc8c7d75c06a69106080ba43a6681e3ac98494b0c039bcb2c04bd2b9f10c70f");
for (const row of normalized) {
  test("matches native selection " + row.name, () => {
    const invoke = () => row.operation === "extract"
      ? normalizeExtractSelection(row.input)
      : normalizeGeneratedFileSelection(row.input, row.useDeviceSettings ?? false);
    if ("error" in row.expected) {
      assert.throws(invoke, thrown => thrown instanceof ExportSelectionError &&
        thrown.code === row.expected.code && thrown.message === row.expected.error);
    } else {
      assert.deepEqual(invoke(), row.expected.result);
    }
  });
}

const cli = nativeFixture("desktop-cli-extract-selection-native-v1",
  "7a2e23c8e98a620df0527c315d02d4885b6ce02462af8a6e24b99283de128df1");
assert.equal(cli.schema, "healthmd.native_cli_extract_selection/v1");
const capabilities = new Proxy({}, {
  get() { assert.fail("Validation accessed a native capability"); },
  getOwnPropertyDescriptor() { assert.fail("Validation looked up a native capability"); },
});
for (const host of [runDesktopCli, runClosedDesktopCli]) {
  for (const row of cli.cases) {
    test(host.name + " rejects native-invalid extraction " + row.name, async () => {
      let stdout = "";
      let stderr = "";
      const output = {
        stdout: { isTTY: row.terminal, write(value) { stdout += value; } },
        stderr: { write(value) { stderr += value; } },
        presentation: { color: row.color, ...(row.columns === null ? {} : { columns: row.columns }) },
      };
      assert.equal(await host(row.argv, output, capabilities), row.exit);
      assert.equal(Buffer.byteLength(stdout), row.stdout_bytes);
      assert.equal(digest(stdout), row.stdout_sha256);
      assert.equal(Buffer.byteLength(stderr), row.stderr_bytes);
    });
  }
}
