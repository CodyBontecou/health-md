import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const raw = readFileSync(new URL("./fixtures/desktop-offline-schema-presentation-rust-v1.json", import.meta.url));
assert.equal(digest(raw), "47c2462923906a12583a693251548ac5435b51a106108dba04870aab2f67747a");
const { cases } = JSON.parse(raw);

test("portable schema command matches exact native output for every tool on pipes and terminals", async () => {
  assert.equal(cases.length, 92);
  for (const entry of cases) {
    const { argv, terminal, env, exit } = entry;
    let stdout = "";
    let stderr = "";
    const status = await runDesktopCli(argv, {
      stdout: { isTTY: terminal, write(value) { stdout += value; } },
      stderr: { write(value) { stderr += value; } },
      presentation: { columns: env.COLUMNS, color: terminal && env.NO_COLOR === undefined },
    });
    const label = JSON.stringify({ argv, terminal, env });
    assert.equal(status, exit, label);
    assert.equal(stderr, "", label);
    assert.equal(Buffer.byteLength(stdout), entry.stdout_bytes, label);
    assert.equal(digest(stdout), entry.stdout_sha256, label);
  }
});
