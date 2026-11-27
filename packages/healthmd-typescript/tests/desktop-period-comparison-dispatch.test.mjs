import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dist = process.env.HEALTHMD_PERIOD_DISPATCH_TEST_DIST ?? new URL("../dist/", import.meta.url).pathname;
const { runDesktopCli } = await import(pathToFileURL(resolve(dist, "desktop/host.js")));
const { runClosedDesktopCli } = await import(pathToFileURL(resolve(dist, "desktop/closed-host.js")));
const fixtureBytes = readFileSync(new URL("./fixtures/private-ios-v3-period-comparison-native-v1.json", import.meta.url));
const digest = value => createHash("sha256").update(value).digest("hex");
assert.equal(digest(fixtureBytes), "f5a2fa2ba23413e00b2b3db7a0a10f6a62c29bfdb46ca184a45bba2b293b73be");
const fixture = JSON.parse(fixtureBytes);
assert.equal(fixture.integration_receipt_sha256, "8338e90b7f88b1a790ad6e29e3ffe0d27487765a94c13814e285cb8aa4a242d0");
assert.equal(fixture.cases.length, 2);
const [first] = fixture.cases;
const latestBytes = readFileSync(new URL("./fixtures/native-desktop-period-comparison-latest-v1.json", import.meta.url));
assert.equal(digest(latestBytes), "96f22cf66495e07a3b0f008583b38cccf426272fdd42395c7042fb2572316a04");
const latest = JSON.parse(latestBytes);
const bytes = text => new Uint8Array(Buffer.from(text));
const knownFallback = { exit: 2, stdout: "", stderr: "Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n" };
const privateFailure = { exit: 1, stdout: "", stderr: "healthmd: private native period comparison query unavailable\n" };

function argv(sample = first) {
  return Object.freeze([
    "--json", "--port", "0", "--device", "00000000-0000-4000-8000-00000000A002",
    "query", "healthmd_compare_periods", "--arguments", sample.arguments_utf8,
    "--timeout", "5", "--wake-timeout", "0", "--no-wake",
  ]);
}
function port(queryValidatedPage) {
  return Object.freeze({
    schema: "healthmd.native_validated_period_comparison_query", schemaVersion: 1, queryValidatedPage,
  });
}
function page(sample = first) {
  return Object.freeze({
    schema: "healthmd.native_validated_query_page", schemaVersion: 1,
    queryJsonUtf8: bytes(sample.query_json_utf8), responseJsonUtf8: bytes(sample.response_json_utf8),
  });
}
async function invoke(arguments_, capabilities = {}, isTTY = false, host = runDesktopCli) {
  let stdout = "";
  let stderr = "";
  const output = {
    stdout: { isTTY, write(value) { stdout += value; } },
    stderr: { write(value) { stderr += value; } },
  };
  const exit = await host(arguments_, output, capabilities);
  return { exit, stdout, stderr };
}

test("exact non-TTY command dispatches once and reproduces the ordinary native transcript", async () => {
  for (const host of [runDesktopCli, runClosedDesktopCli]) {
    for (const sample of fixture.cases) {
      let calls = 0;
      const capability = port(async function (query) {
        calls += 1;
        assert.equal(this, capability);
        assert.deepEqual(query, bytes(sample.query_json_utf8));
        assert.equal(query.length, 482);
        return page(sample);
      });
      const result = await invoke(argv(sample), { periodComparison: capability }, false, host);
      assert.equal(calls, 1);
      assert.deepEqual(result, { exit: sample.exit, stdout: sample.stdout_utf8, stderr: sample.stderr_utf8 });
      assert.equal(Buffer.byteLength(result.stdout), 4530);
      assert.equal(digest(result.stdout), "556a84d6dced8db9c83fd0b2e15167808f58fa3a604899db491e840feb6d4808");
    }
  }
});

test("ordinary native-bound dispatch preserves both native period comparisons", async () => {
  for (const host of [runDesktopCli, runClosedDesktopCli]) {
    for (const sample of [first, latest]) {
      let calls = 0;
      const arguments_ = argv(sample);
      const directQuery = Object.freeze({
        schema: "healthmd.native_desktop_query", schemaVersion: 1, argv: arguments_,
        async queryValidatedPage(query, detail) {
          calls++;
          assert.equal(this, directQuery);
          assert.equal(detail, "summary");
          assert.deepEqual(query, bytes(sample.query_json_utf8));
          return page(sample);
        },
      });
      const result = await invoke(arguments_, { directQuery }, false, host);
      assert.equal(calls, 1);
      assert.equal(result.exit, 0);
      assert.equal(result.stderr, "");
      if (sample === first) assert.equal(result.stdout, sample.stdout_utf8);
      else {
        assert.equal(Buffer.byteLength(result.stdout), latest.stdout.bytes);
        assert.equal(digest(result.stdout), latest.stdout.sha256);
        assert.match(result.stdout, /"value": 9007199254740992\b/);
        assert.match(result.stdout, /"value": 9007199254740993\b/);
      }
    }
  }
});

test("ordinary period dispatch refuses crossed pages and capability arguments before publishing", async () => {
  const unavailable = { exit: 1, stdout: "", stderr: "healthmd: private native query unavailable\n" };
  const wrongAggregation = JSON.parse(first.response_json_utf8);
  wrongAggregation.items[0].comparison.aggregation.kind = "latest";
  const wrongRange = JSON.parse(first.response_json_utf8);
  wrongRange.items[0].comparison.second_range = wrongRange.items[0].comparison.first_range;
  for (const host of [runDesktopCli, runClosedDesktopCli]) {
    const exactArgv = argv(first);
    let calls = 0;
    const crossed = (binding, reply) => Object.freeze({
      schema: "healthmd.native_desktop_query", schemaVersion: 1, argv: binding,
      async queryValidatedPage() { calls++; return reply; },
    });
    const directQuery = crossed(exactArgv, page(first));
    assert.deepEqual(await invoke(argv(latest), { directQuery }, false, host), unavailable);
    assert.equal(calls, 0);
    const misleadingReplies = [page(latest), ...[
      latest.response_json_utf8, JSON.stringify(wrongAggregation), JSON.stringify(wrongRange),
    ].map(response => ({ ...page(first), responseJsonUtf8: bytes(response) }))];
    for (const reply of misleadingReplies) {
      assert.deepEqual(await invoke(exactArgv, { directQuery: crossed(exactArgv, reply) }, false, host), unavailable);
    }
    assert.equal(calls, misleadingReplies.length);

    let traversed = 0;
    const args = { ...JSON.parse(first.arguments_utf8), all_pages: true };
    const allPages = argv({ arguments_utf8: JSON.stringify(args) });
    const firstPage = { ...JSON.parse(first.response_json_utf8), next_cursor: "second-page" };
    const paging = Object.freeze({
      schema: "healthmd.native_desktop_query", schemaVersion: 1, argv: allPages,
      async queryValidatedPage(query) {
        if (++traversed === 1) return { ...page(first), responseJsonUtf8: bytes(JSON.stringify(firstPage)) };
        assert.equal(JSON.parse(Buffer.from(query)).page.cursor, "second-page");
        return { ...page(latest), queryJsonUtf8: query };
      },
    });
    assert.deepEqual(await invoke(allPages, { directQuery: paging }, false, host), unavailable);
    assert.equal(traversed, 2);
  }
});

test("an unbound preview never loads the private period comparison executor", () => {
  const host = pathToFileURL(resolve(dist, "desktop/host.js")).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "--eval", `
    import { registerHooks } from 'node:module';
    import assert from 'node:assert/strict';
    let resolutions = 0;
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.endsWith('/private-ios-v3-period-comparison.js')) resolutions += 1;
        return nextResolve(specifier, context);
      },
    });
    const { runDesktopCli } = await import(${JSON.stringify(host)});
    const output = { stdout: { write() {} }, stderr: { write() {} } };
    assert.equal(await runDesktopCli(['--help'], output), 0);
    assert.equal(await runDesktopCli(${JSON.stringify(argv())}, output), 2);
    assert.equal(resolutions, 0);
  `], { encoding: "utf8", timeout: 10_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, "");
});

test("missing or inherited capability preserves the ordinary packaged fallback", async () => {
  let calls = 0;
  const inherited = Object.create({ periodComparison: port(async () => { calls += 1; return page(); }) });
  assert.deepEqual(await invoke(argv()), knownFallback);
  assert.deepEqual(await invoke(argv(), { periodComparison: undefined }), knownFallback);
  assert.deepEqual(await invoke(argv(), inherited), knownFallback);
  assert.equal(calls, 0);
});

test("changed selector, argument bytes, and TTY preserve previous behavior without reading the port", async () => {
  const exact = argv();
  let getterReads = 0;
  const capabilities = { get periodComparison() { getterReads += 1; throw Error("unexpected capability read"); } };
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
  const capabilities = { get periodComparison() { getterReads += 1; throw Error("unexpected capability read"); } };
  for (const control of [
    ["--help"], ["--json", "query", "--arguments"], ["--json", "query"], ["--json", "query", "healthmd_compare_periods"],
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
    { periodComparison: null },
    { periodComparison: { ...valid } },
    { periodComparison: Object.create(valid) },
    { periodComparison: Object.freeze({ ...valid, queryValidatedPage: false }) },
    { periodComparison: Object.freeze({ ...valid, schemaVersion: 2 }) },
    { periodComparison: Object.freeze({ ...valid, get queryValidatedPage() { reads += 1; return valid.queryValidatedPage; } }) },
    { get periodComparison() { reads += 1; return valid; } },
  ];
  for (const capability of invalid) assert.deepEqual(await invoke(argv(), capability), privateFailure);
  assert.equal(reads, 0);
  assert.equal(calls, 0);
  const failure = port(async () => { calls += 1; throw Error("private native path or error detail"); });
  assert.deepEqual(await invoke(argv(), { periodComparison: failure }), privateFailure);
  const malformed = port(async () => { calls += 1; return { ...page(), responseJsonUtf8: bytes("{}") }; });
  assert.deepEqual(await invoke(argv(), { periodComparison: malformed }), privateFailure);
  assert.equal(calls, 2);
});
