import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const dist = process.env.HEALTHMD_CODEX_SETUP_DIST ?? fileURLToPath(new URL("../dist/", import.meta.url));
const { planCodexSetup } = await import(pathToFileURL(`${dist}/desktop/internal/codex-setup-plan.js`));
const { serializeDesktopJson } = await import(pathToFileURL(`${dist}/desktop/json.js`));
const sha256 = input => createHash("sha256").update(input).digest("hex");
const digest = text => ({ bytes: Buffer.byteLength(text), sha256: sha256(text) });
const fixture = readFileSync(new URL("./fixtures/desktop-codex-setup-native-rust-v1.json", import.meta.url));
assert.equal(sha256(fixture), "260b2853dc598e0189fe8d9a1cfd8b2b04b508e0b4d72972b427ef7f21eb7417");
const { cases } = JSON.parse(fixture);

function replay(frame) {
  const p = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${dist}`,
    `${dist}/desktop/internal/private-agent-data-runner.mjs`], {
    input: [{ probe: 1 }, frame, { close: true }].map(value => JSON.stringify(value) + "\n").join(""),
    encoding: "utf8", timeout: 5_000,
  });
  assert.ifError(p.error);
  const [probe, ...replies] = p.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(probe.version, 1);
  assert.ok(Array.isArray(probe.loadedLibraries));
  return { status: p.status, replies };
}

const frameFor = ({ binding, changed }) => ({ version: 1, role: "codex_setup_configuration_compare", binding, changed });

for (const row of cases) {
  test(`matches native owned Codex settings and receipt for ${row.case}`, () => {
    const { settings, receipt } = planCodexSetup(row.binding, row.changed);
    assert.deepEqual(settings, row.expected.settings);
    assert.deepEqual(receipt, row.expected.receipt);
    assert.deepEqual(digest(serializeDesktopJson(receipt, 2) + "\n"), row.expected.public_stdout);
    assert.deepEqual(replay(frameFor(row)), { status: 0, replies: [{
      settings: digest(serializeDesktopJson(row.expected.settings)), stdout: row.expected.public_stdout,
    }] });
  });
}

test("rejects other setup inputs and returns no configuration bytes", () => {
  const frame = frameFor(cases[0]);
  for (const input of [
    { ...frame, paired: true },
    { ...frame, changed: "true" },
    { ...frame, binding: { ...frame.binding, port: 65_536 } },
    { ...frame, binding: { ...frame.binding, command: "b\0c" } },
    { ...frame, binding: { ...frame.binding, env: {} } },
  ]) {
    assert.deepEqual(replay(input), { status: 2, replies: [] });
  }
});

const pairedFixture = readFileSync(new URL("./fixtures/desktop-codex-paired-receipt-native-rust-v1.json", import.meta.url));
assert.equal(sha256(pairedFixture), "2c091a4c43833dc366bf3b8a7c52a70d606dc2f23bb35cc5e8dc3fa0033a129d");
const pairedCases = JSON.parse(pairedFixture);
const frameForPaired = row => ({ ...frameFor(row), version: 2, pairing: row.pairing });

for (const row of pairedCases) {
  test(`matches native paired Codex configuration and receipt for ${row.case}`, () => {
    const { settings, receipt } = planCodexSetup(row.binding, row.changed, row.pairing);
    assert.deepEqual(settings, row.expected.settings);
    assert.deepEqual(receipt, row.expected.receipt);
    assert.equal(serializeDesktopJson(receipt, 2) + "\n", row.expected.stdout);
    assert.deepEqual(replay(frameForPaired(row)), { status: 0, replies: [{
      settings: digest(serializeDesktopJson(row.expected.settings)), stdout: digest(row.expected.stdout),
    }] });
  });
}

test("paired setup refuses missing identity, zero listener port, and unadmitted nested fields", () => {
  const [existing, , , , bound, , addressed] = pairedCases;
  const existingFrame = frameForPaired(existing);
  const pairedFrame = frameForPaired(bound);
  const addressedFrame = frameForPaired(addressed);
  for (const frame of [
    { ...existingFrame, binding: { ...existingFrame.binding, deviceId: null } },
    { ...existingFrame, pairing: { ...existingFrame.pairing, receipt: { synthetic: true } } },
    { ...pairedFrame, pairing: { ...pairedFrame.pairing, port: 0 } },
    { ...pairedFrame, pairing: { ...pairedFrame.pairing, platform: "android" } },
    { ...pairedFrame, pairing: { ...pairedFrame.pairing, reconnectSecret: "fixture" } },
    { ...addressedFrame, pairing: { ...addressedFrame.pairing,
      addresses: [{ ...addressedFrame.pairing.addresses[0], tailscale: "yes" }],
    } },
    { ...addressedFrame, pairing: { ...addressedFrame.pairing,
      addresses: [{ ...addressedFrame.pairing.addresses[0], extra: "unused" }],
    } },
  ]) {
    assert.deepEqual(replay(frame), { status: 2, replies: [] });
  }
});
