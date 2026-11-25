import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dist = process.env.HEALTHMD_EXPORT_REPLAY_TEST_DIST ?? fileURLToPath(new URL("../dist/", import.meta.url));
const runners = [
  { name: "Unix", entry: "private-agent-data-runner.mjs", refusal: 2 },
  { name: "Windows", entry: "private-export-result-runner.mjs", refusal: 1 },
];
const digest = value => ({ bytes: Buffer.byteLength(value), sha256: createHash("sha256").update(value).digest("hex") });

function replay(runner, frame, ...rest) {
  const result = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${dist}`,
    `${dist}/desktop/internal/${runner.entry}`], {
    input: [{ probe: 1 }, frame, ...rest].map(value => JSON.stringify(value) + "\n").join(""),
    encoding: "utf8",
    timeout: 5_000,
  });
  assert.ifError(result.error);
  const [probe, ...replies] = result.stdout.trim().split("\n").map(value => JSON.parse(value));
  assert.deepEqual(Object.keys(probe).sort(), ["loadedLibraries", "version"]);
  assert.equal(probe.version, 1);
  assert.ok(Array.isArray(probe.loadedLibraries));
  return { status: result.status, replies };
}

const fixtures = protocol => JSON.parse(readFileSync(new URL(
  `./fixtures/direct-v${protocol}-export-invocation-native-v1.json`, import.meta.url,
)));
const frameFor = (protocol, row, context) => ({
  version: 1, role: "direct_export_invocation_compare", protocol,
  mode: protocol === 1 ? row.mode : row.input.mode, input: row.input, context,
});

for (const protocol of [1, 2]) {
  const { cases, context } = fixtures(protocol);
  for (const row of cases.filter(row => !("error" in row.expected))) {
    test(`private runner compares native direct v${protocol} export ${row.name}`, () => {
      const expected = row.expected;
      const reply = protocol === 1 ? {
        request: { bytes: Buffer.byteLength(expected.canonical_utf8), sha256: expected.fingerprint.sha256 },
        timeoutSeconds: expected.invocation.timeoutSeconds,
        ...(row.mode === "extract" ? { projection: digest(JSON.stringify(expected.invocation.projectionPointers)) } : {}),
      } : {
        requestSha256: expected.fingerprint,
        timeoutSeconds: expected.timeoutSeconds,
        envelope: digest(expected.envelope_utf8),
      };
      for (const runner of runners) {
        assert.deepEqual(replay(runner, frameFor(protocol, row, context), { close: true }),
          { status: 0, replies: [reply] }, runner.name);
      }
    });
  }
}

test("private runner refuses crossed modes, unexpected fields, and oversized comparisons", () => {
  const { cases, context } = fixtures(2);
  const row = cases.find(row => !("error" in row.expected) && row.input.mode === "generated");
  const frame = frameFor(2, row, context);
  const invalid = [
    { ...frame, mode: "extract" },
    { ...frame, mode: "raw" },
    { ...frame, context: { ...context, credential: "synthetic" } },
    { ...frame, input: { ...frame.input, nativeDestination: { ...frame.input.nativeDestination, path: "unused" } } },
    { ...frame, input: { ...frame.input, selection: { metricIds: ["x".repeat(131_072)] } } },
  ];
  for (const runner of runners) {
    for (const candidate of invalid) {
      assert.deepEqual(replay(runner, candidate, { close: true }), { status: runner.refusal, replies: [] }, runner.name);
    }
    assert.equal(replay(runner, frame, { close: false }).status, runner.refusal, runner.name);
    assert.equal(replay(runner, frame, frame, { close: true }).status, runner.refusal, runner.name);
  }
});
