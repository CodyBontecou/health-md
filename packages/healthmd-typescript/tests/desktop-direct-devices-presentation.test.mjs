import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const nativeCases = JSON.parse(readFileSync(new URL("./fixtures/desktop-direct-devices-rust-v1.json", import.meta.url)));
const nativeReplies = new Map(nativeCases.cases.map(entry => [entry.case_id, entry.native_reply]));
const frozen = readFileSync(new URL("./fixtures/desktop-direct-devices-presentation-native-rust-v1.json", import.meta.url));
assert.equal(digest(frozen), "b649d187ce30f0f25f325da001c46f34ae33160dc5bee6c555db8436888eb8ab");
const { cases } = JSON.parse(frozen);

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  for (const entry of cases) {
    test(run.name + " matches native direct devices " + entry.name, async () => {
      let calls = 0;
      let stdout = "";
      let stderr = "";
      const output = {
        stdout: { isTTY: entry.terminal, write(value) { stdout += value; } },
        stderr: { write(value) { stderr += value; } },
        presentation: {
          color: entry.terminal && !entry.plain,
          ...(entry.columns === null ? {} : { columns: entry.columns }),
        },
      };
      const pairedSources = {
        async loadOwnerBoundSources() {
          calls++;
          const reply = nativeReplies.get(entry.case);
          assert.ok(reply, "parser and transport failures must precede a native read");
          return structuredClone(reply);
        },
      };
      const code = await run(entry.argv, output, { pairedSources });
      assert.equal(code, entry.exit);
      assert.equal(calls, entry.native_calls);
      assert.equal(Buffer.byteLength(stdout), entry.stdout_bytes);
      assert.equal(digest(stdout), entry.stdout_sha256);
      assert.equal(Buffer.byteLength(stderr), entry.stderr_bytes);
    });
  }
  test(run.name + " refuses an accessor-backed Direct devices owner", async () => {
    let stdout = "";
    const output = {
      stdout: { write(value) { stdout += value; } },
      stderr: { write() { assert.fail("the refusal is structured"); } },
    };
    const capabilities = {
      get pairedSources() { assert.fail("a native owner must be a data property"); },
    };
    assert.equal(await run(["--human", "direct", "devices"], output, capabilities), 1);
    assert.match(stdout, /^Error: Direct storage unavailable\n/u);
  });
}
