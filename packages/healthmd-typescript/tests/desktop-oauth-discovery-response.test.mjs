import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const dist = process.env.HEALTHMD_OAUTH_DISCOVERY_DIST ?? fileURLToPath(new URL("../dist/", import.meta.url));
const { renderOAuthRefusal, renderOAuthResourceMetadata } =
  await import(pathToFileURL(`${dist}/desktop/internal/oauth-discovery-response.js`));

const native = JSON.parse(readFileSync(new URL("./fixtures/desktop-oauth-discovery-native-rust-v1.json", import.meta.url)));

for (const { case: name, path, configuration, result } of native.metadata) {
  test(`OAuth metadata matches the native ${name} route ${path}`, () => {
    assert.deepEqual(renderOAuthResourceMetadata(Object.freeze({
      ...configuration,
      scopesSupported: Object.freeze([...configuration.scopesSupported].reverse()),
    })), result);
  });
}

for (const [index, { reason, configuration, result }] of native.refusals.entries()) {
  test(`OAuth response matches native refusal ${index + 1} (${reason})`, () => {
    assert.deepEqual(renderOAuthRefusal(configuration, reason), result);
  });
}

test("Supported scopes and per-route required scopes stay independent", () => {
  const { configuration } = native.metadata[0];
  const distinct = {
    ...configuration,
    scopesSupported: ["healthmd:read", "healthmd:export", "healthmd:read"],
    requiredScopes: ["healthmd:read", "healthmd:read"],
  };
  const metadata = JSON.parse(renderOAuthResourceMetadata(distinct).body);
  assert.deepEqual(metadata.scopes_supported, ["healthmd:export", "healthmd:read"]);
  const failure = renderOAuthRefusal(distinct, "missing_token");
  assert.match(failure.headers["www-authenticate"], /scope="healthmd:read"/u);
  assert.doesNotMatch(failure.headers["www-authenticate"], /healthmd:export/u);
});

function compareInPrivateRunner(frame) {
  return spawnSync(process.execPath, [
    "--permission", `--allow-fs-read=${dist}`, `${dist}/desktop/internal/private-agent-data-runner.mjs`,
  ], {
    input: [{ probe: 1 }, frame, { close: true }].map(value => JSON.stringify(value) + "\n").join(""),
    encoding: "utf8",
    timeout: 10_000,
  });
}

const replay = [
  ...native.metadata.map(row => ({ ...row, action: "metadata" })),
  ...native.refusals.map(row => ({ ...row, action: row.reason })),
];
for (const [index, { action, configuration, result }] of replay.entries()) {
  test(`Private comparison matches native response bytes ${index + 1}`, () => {
    const child = compareInPrivateRunner({ version: 1, role: "oauth_discovery_compare", action, configuration });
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

test("The private comparison rejects extra request data and unknown dispositions", () => {
  const valid = {
    version: 1, role: "oauth_discovery_compare", action: "metadata", configuration: native.metadata[0].configuration,
  };
  for (const frame of [
    { ...valid, authorization: "synthetic-not-admitted" },
    { ...valid, action: "toString" },
    { ...valid, configuration: { ...valid.configuration, resource: "\ud800" } },
  ]) {
    const child = compareInPrivateRunner(frame);
    assert.equal(child.status, 2);
    assert.equal(child.stdout.trimEnd().split("\n").length, 1);
    assert.equal(child.stderr, "Private Agent Data runner unavailable.\n");
  }
});
