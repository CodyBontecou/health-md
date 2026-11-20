import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const raw = readFileSync(new URL("./fixtures/desktop-offline-schema-presentation-rust-v1.json", import.meta.url));
assert.equal(digest(raw), "47c2462923906a12583a693251548ac5435b51a106108dba04870aab2f67747a");
const { cases } = JSON.parse(raw);
const parserRaw = readFileSync(new URL("./fixtures/desktop-offline-schema-parser-rust-v1.json", import.meta.url));
assert.equal(digest(parserRaw), "4433f57463b55638588ee02893b5e33d353d6f8f1c4d25013a5e1c8d023261bd");
const parserCases = JSON.parse(parserRaw).cases;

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

async function checkParserCases(entries) {
  for (const entry of entries) {
    const { argv, terminal, environment } = entry;
    let stdout = "";
    let stderr = "";
    const status = await runDesktopCli(argv, {
      stdout: { isTTY: terminal, write(value) { stdout += value; } },
      stderr: { write(value) { stderr += value; } },
      presentation: { columns: environment.COLUMNS, color: terminal && environment.NO_COLOR === undefined },
    });
    const label = JSON.stringify({ argv, terminal, environment });
    assert.equal(status, entry.exit, label);
    assert.equal(Buffer.byteLength(stdout), entry.stdout_bytes, label);
    assert.equal(digest(stdout), entry.stdout_sha256, label);
    assert.equal(Buffer.byteLength(stderr), entry.stderr_bytes, label);
    assert.equal(digest(stderr), entry.stderr_sha256, label);
  }
}

test("schema argument failures and the option boundary match native CLI bytes", async () => {
  assert.equal(parserCases.length, 30);
  await checkParserCases(parserCases);
});

test("offline schema admits and validates local transport selectors without using them", async () => {
  const raw = readFileSync(new URL("./fixtures/desktop-schema-global-options-rust-v1.json", import.meta.url));
  assert.equal(digest(raw), "b5ecb94ff9668807bb9cbb6c4936e9c045f9ddb95084569187c3d00886a2e3e1");
  const { cases } = JSON.parse(raw);
  assert.equal(cases.length, 43);
  await checkParserCases(cases);
});

test("offline schema matches native global values and conflicts before each command word", async () => {
  const raw = readFileSync(new URL("./fixtures/desktop-schema-prefix-options-rust-v1.json", import.meta.url));
  assert.equal(digest(raw), "148fa1ff9da1b90733a5f7cf9a39ebec571fce1a8413b920defa9c1bff041375");
  const { cases } = JSON.parse(raw);
  assert.equal(cases.length, 43);
  await checkParserCases(cases);
});
