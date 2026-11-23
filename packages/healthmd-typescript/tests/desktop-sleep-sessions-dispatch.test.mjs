import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dist = process.env.HEALTHMD_SLEEP_DISPATCH_TEST_DIST ?? new URL("../dist/", import.meta.url).pathname;
const { runDesktopCli } = await import(pathToFileURL(resolve(dist, "desktop/host.js")));
const fixtureBytes = readFileSync(new URL("./fixtures/private-ios-v3-sleep-sessions-native-v1.json", import.meta.url));
const digest = value => createHash("sha256").update(value).digest("hex");
assert.equal(digest(fixtureBytes), "7bdebcbc89c7290edf8365749d3a8efc27a5b6bd021eb779a3d34dff6d4190a5");
const fixture = JSON.parse(fixtureBytes);
assert.equal(fixture.native_receipt_sha256, "2cacad2991c83e8f3eb59accd19bc7f08f15f1648b10927a7ae5db08e8d9d166");
assert.equal(fixture.cases.length, 2);
const [first] = fixture.cases;
const bytes = text => new Uint8Array(Buffer.from(text));
const knownFallback = { exit: 2, stdout: "", stderr: "Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n" };
const privateFailure = { exit: 1, stdout: "", stderr: "healthmd: private native sleep query unavailable\n" };

function argv(sample = first) {
  return Object.freeze([
    "--json", "--port", "0", "--device", "00000000-0000-4000-8000-00000000A002",
    "query", "healthmd_sleep_sessions", "--arguments", sample.arguments_utf8,
    "--timeout", "5", "--wake-timeout", "0", "--no-wake",
  ]);
}
function port(queryValidatedPage) {
  return Object.freeze({
    schema: "healthmd.native_validated_sleep_sessions_query", schemaVersion: 1, queryValidatedPage,
  });
}
function page(sample = first) {
  return Object.freeze({
    schema: "healthmd.native_validated_query_page", schemaVersion: 1,
    queryJsonUtf8: bytes(sample.query_json_utf8), responseJsonUtf8: bytes(sample.response_json_utf8),
  });
}
async function invoke(arguments_, capabilities = {}, isTTY = false) {
  let stdout = "";
  let stderr = "";
  const output = {
    stdout: { isTTY, write(value) { stdout += value; } },
    stderr: { write(value) { stderr += value; } },
  };
  const exit = await runDesktopCli(arguments_, output, capabilities);
  return { exit, stdout, stderr };
}

test("exact non-TTY command dispatches once and reproduces the ordinary native transcript", async () => {
  for (const sample of fixture.cases) {
    let calls = 0;
    const capability = port(async function (query) {
      calls += 1;
      assert.equal(this, capability);
      assert.deepEqual(query, bytes(sample.query_json_utf8));
      assert.equal(query.length, 510);
      return page(sample);
    });
    const result = await invoke(argv(sample), { sleepSessions: capability });
    assert.equal(calls, 1);
    assert.deepEqual(result, { exit: sample.exit, stdout: sample.stdout_utf8, stderr: sample.stderr_utf8 });
    assert.equal(Buffer.byteLength(result.stdout), 8686);
    assert.equal(digest(result.stdout), "9d3e30f3033a3da657b2583e3106109ff697c70415ae760ab238ba7c6179ba33");
  }
});

test("missing or inherited capability preserves the ordinary packaged fallback", async () => {
  let calls = 0;
  const inherited = Object.create({ sleepSessions: port(async () => { calls += 1; return page(); }) });
  assert.deepEqual(await invoke(argv()), knownFallback);
  assert.deepEqual(await invoke(argv(), { sleepSessions: undefined }), knownFallback);
  assert.deepEqual(await invoke(argv(), inherited), knownFallback);
  assert.equal(calls, 0);
});

test("changed selector, argument bytes, and TTY preserve previous behavior without reading the port", async () => {
  const exact = argv();
  let getterReads = 0;
  const capabilities = { get sleepSessions() { getterReads += 1; throw Error("unexpected capability read"); } };
  const drift = new Map([
    [2, "17647"], [4, "00000000-0000-4000-8000-00000000A003"],
    [8, first.arguments_utf8 + " "], [10, "6"], [12, "1"],
  ]);
  const controls = [...drift].map(([index, changed]) => exact.map((value, at) => at === index ? changed : value));
  controls.push([...exact.slice(0, -1)], [...exact.slice(1), exact[0]]);
  for (const control of controls) assert.deepEqual(await invoke(control, capabilities), knownFallback);
  const changedOperation = await invoke(
    exact.map((value, index) => index === 6 ? "healthmd_training_evidence" : value), capabilities,
  );
  assert.equal(changedOperation.exit, 1);
  assert.equal(changedOperation.stderr, "");
  assert.equal(JSON.parse(changedOperation.stdout).message, "unknown argument");
  const duplicate = await invoke([...exact, "--no-wake"], capabilities);
  assert.equal(duplicate.exit, 2);
  assert.equal(duplicate.stderr, "");
  assert.equal(JSON.parse(duplicate.stdout).error_kind, "argument_conflict");
  assert.deepEqual(await invoke(exact, capabilities, true), knownFallback);
  assert.equal(getterReads, 0);
});

test("existing help, parser, query discovery, and schema do not inspect the newly injected port", async () => {
  let getterReads = 0;
  const capabilities = { get sleepSessions() { getterReads += 1; throw Error("unexpected capability read"); } };
  for (const control of [
    ["--help"], ["--json", "query", "--arguments"], ["--json", "query"], ["--json", "query", "healthmd_sleep_sessions"],
    ["--json", "query", "healthmd_compare_periods"],
    ["--json", "mcp", "schema"], ["--json", "mcp", "schema", "--data"],
  ]) {
    assert.deepEqual(await invoke(control, capabilities), await invoke(control));
  }
  assert.equal(getterReads, 0);
});

test("malformed port and selected native failures produce only the bounded private diagnostic", async () => {
  let reads = 0;
  let calls = 0;
  const valid = port(async () => { calls += 1; return page(); });
  const invalid = [
    { sleepSessions: null },
    { sleepSessions: { ...valid } },
    { sleepSessions: Object.create(valid) },
    { sleepSessions: Object.freeze({ ...valid, queryValidatedPage: false }) },
    { sleepSessions: Object.freeze({ ...valid, schemaVersion: 2 }) },
    { sleepSessions: Object.freeze({ ...valid, get queryValidatedPage() { reads += 1; return valid.queryValidatedPage; } }) },
    { get sleepSessions() { reads += 1; return valid; } },
  ];
  for (const capability of invalid) assert.deepEqual(await invoke(argv(), capability), privateFailure);
  assert.equal(reads, 0);
  assert.equal(calls, 0);
  const failure = port(async () => { calls += 1; throw Error("private native path or error detail"); });
  assert.deepEqual(await invoke(argv(), { sleepSessions: failure }), privateFailure);
  const malformed = port(async () => { calls += 1; return { ...page(), responseJsonUtf8: bytes("{}") }; });
  assert.deepEqual(await invoke(argv(), { sleepSessions: malformed }), privateFailure);
  assert.equal(calls, 2);
});
