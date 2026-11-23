import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runMcpCompatibilityLauncher } from "../dist/desktop/internal/mcp-launcher.js";

const raw = readFileSync(new URL("./fixtures/desktop-mcp-launcher-native-rust-v1.json", import.meta.url));
assert.equal(createHash("sha256").update(raw).digest("hex"), "61c26fc1cb6b5152d59be177a4fd21bc17bea6cfab2f63cdb82e38024bd659c4");
const { help, forwarded, refused } = JSON.parse(raw);
const packageVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;

async function run(args, delegate = () => assert.fail("launcher unexpectedly opened its serving path")) {
  let stdout = "";
  let stderr = "";
  const exit = await runMcpCompatibilityLauncher(args, packageVersion, {
    stdout: { write(value) { stdout += value; } },
    stderr: { write(value) { stderr += value; } },
  }, delegate);
  return { exit, stdout, stderr };
}

for (const row of help) {
  test(`launcher discovery preserves native grammar for ${row.argv.join(" ")}`, async () => {
    const stdout = row.argv.includes("--version") || row.argv.includes("-V")
      ? `healthmd-mcp-js-preview ${packageVersion}\n`
      : row.stdout.replace("Usage: healthmd-mcp [OPTIONS]", "Usage: healthmd-mcp-js-preview [OPTIONS]");
    assert.deepEqual(await run(row.argv), { exit: 0, stdout, stderr: "" });
  });
}

for (const row of forwarded) {
  test(`launcher passes native canonical argv for ${row.argv.join(" ") || "defaults"}`, async () => {
    let delegates = 0;
    const result = await run(row.argv, async (argv, output) => {
      assert.deepEqual(argv, row.delegated);
      delegates++;
      output.stdout.write("from the serving entry point\n");
      return 1;
    });
    assert.deepEqual(result, { exit: 1, stdout: "from the serving entry point\n", stderr: "" });
    assert.equal(delegates, 1);
  });
}

for (const row of refused) {
  test(`launcher refuses native-invalid argv ${row.argv.join(" ")}`, async () => {
    const result = await run(row.argv);
    assert.equal(result.exit, row.exit);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^healthmd-mcp-js-preview: /u);
  });
}
