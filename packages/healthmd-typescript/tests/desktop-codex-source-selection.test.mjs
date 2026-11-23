import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const dist = process.env.HEALTHMD_CODEX_SOURCE_DIST ?? fileURLToPath(new URL("../dist/", import.meta.url));
const { selectCodexIphone } = await import(pathToFileURL(`${dist}/desktop/internal/codex-source-selection.js`));
const oracle = JSON.parse(readFileSync(new URL("./fixtures/desktop-codex-source-selection-native-rust-v1.json", import.meta.url)));

function comparison(frame) {
  const executable = `${dist}/desktop/internal/private-agent-data-runner.mjs`;
  const input = [{ probe: 1 }, frame, { close: true }].map(line => JSON.stringify(line) + "\n").join("");
  return spawnSync(process.execPath, ["--permission", `--allow-fs-read=${dist}`, executable], {
    input, encoding: "utf8", timeout: 10_000,
  });
}

for (const { case: name, sources, requested, result } of oracle) {
  test(`Native selection and sealed comparison agree for ${name}`, () => {
    const frozen = Object.freeze(sources.map(Object.freeze));
    assert.deepEqual(selectCodexIphone(frozen, requested), result);
    const child = comparison({ version: 1, role: "codex_source_selection_compare", sources, requested });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stderr, "");
    const [probe, receipt] = child.stdout.trimEnd().split("\n").map(line => JSON.parse(line));
    assert.equal(probe.version, 1);
    const expected = JSON.stringify(result);
    assert.deepEqual(receipt, {
      bytes: Buffer.byteLength(expected),
      sha256: createHash("sha256").update(expected).digest("hex"),
    });
  });
}

test("The sealed host refuses fields outside native selection", () => {
  const base = { version: 1, role: "codex_source_selection_compare", sources: oracle[3].sources, requested: null };
  for (const candidate of [
    { ...base, key: "synthetic" },
    { ...base, requested: "a" },
    { ...base, sources: [{ ...base.sources[0], name: "synthetic" }] },
    { ...base, sources: [{ ...base.sources[0], platform: "watch" }] },
    { ...base, sources: Array(65).fill(base.sources[0]) },
  ]) {
    const child = comparison(candidate);
    assert.equal(child.status, 2);
    assert.equal(child.stderr, "Private Agent Data runner unavailable.\n");
    assert.equal(child.stdout.trimEnd().split("\n").length, 1);
  }
});
