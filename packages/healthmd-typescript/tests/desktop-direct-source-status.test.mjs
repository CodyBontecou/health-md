import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const raw = readFileSync(new URL("./fixtures/desktop-direct-source-status-native-v1.json", import.meta.url));
assert.equal(digest(raw), "828a61e2598e0b59905b6a50e762e80b90b81db56630ea765053c5fa1bd6a1eb");
const { cases } = JSON.parse(raw);
const jobId = cases[3].view.source.activeJobId;
const unavailable = { exit: 1, stdout: "", stderr: "healthmd: private native source status unavailable\n" };

function binding(argv, readBoundSourceStatus, fields = {}) {
  return Object.freeze({
    schema: "healthmd.native_direct_source_status", schemaVersion: 1,
    argv: Object.freeze([...argv]), readBoundSourceStatus, ...fields,
  });
}

async function capture(run, argv, capabilities, { terminal = false, color = false, columns = "80" } = {}) {
  let stdout = "";
  let stderr = "";
  const exit = await run(argv, {
    stdout: { isTTY: terminal, write(value) { stdout += value; } },
    stderr: { write(value) { stderr += value; } },
    presentation: { color, columns },
  }, capabilities);
  return { exit, stdout, stderr };
}

const formats = [
  { name: "pipe", expected: "json", argv: ["status"] },
  { name: "JSON override", expected: "json", argv: ["status", "--json"], terminal: true, color: true },
  { name: "forced human", expected: "human-40", argv: ["--human", "status"], columns: "40" },
  { name: "colored terminal", expected: "color-80", argv: ["--device", jobId, "status", "--port=0"], terminal: true, color: true },
  { name: "plain terminal", expected: "human-80", argv: ["status"], terminal: true },
  { name: "narrow colored terminal", expected: "color-40", argv: ["status"], terminal: true, color: true, columns: "40" },
  { name: "wide terminal", expected: "human-160", argv: ["status"], terminal: true, columns: "160" },
  { name: "wide colored terminal", expected: "color-160", argv: ["status"], terminal: true, color: true, columns: "160" },
];

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  for (const row of cases) {
    for (const format of formats) {
      test(`${run.name} matches native readiness for ${row.name} ${format.name}`, async () => {
        let reads = 0;
        const owner = binding(format.argv, async function (...args) {
          assert.equal(this, owner);
          assert.deepEqual(args, []);
          reads += 1;
          return row.view;
        });
        const result = await capture(run, format.argv, { directSourceStatus: owner }, format);
        assert.equal(result.exit, 0);
        assert.equal(result.stderr, "");
        assert.equal(reads, 1);
        assert.equal(Buffer.byteLength(result.stdout), row[format.expected].bytes);
        assert.equal(digest(result.stdout), row[format.expected].sha256);
      });
    }
  }

  test(run.name + " rejects crossed coordinators before reading", async () => {
    let reads = 0;
    const read = async () => { reads += 1; return cases[0].view; };
    const argv = ["status", "--json"];
    const wrongOwners = [
      binding(["--json", "status"], read),
      binding(argv, read, { schemaVersion: 2 }),
      binding(argv, read, { argv: [...argv] }),
      { ...binding(argv, read) },
      binding(argv, read, { argv: Object.freeze(["status", ,]) }),
    ];
    for (const owner of wrongOwners) {
      assert.deepEqual(await capture(run, argv, { directSourceStatus: owner }), unavailable);
    }
    let getterCalls = 0;
    const capabilities = Object.defineProperty({}, "directSourceStatus", {
      get() { getterCalls += 1; return binding(argv, read); },
    });
    assert.deepEqual(await capture(run, argv, capabilities), unavailable);
    assert.equal(reads, 0);
    assert.equal(getterCalls, 0);
  });

  test(run.name + " refuses unsupported or malformed native replies atomically", async () => {
    const argv = ["status"];
    let getterCalls = 0;
    const changes = [
      view => { view.protocolVersion = 1; },
      view => { view.port = 0; },
      view => { view.installationId += "\n"; },
      view => { view.wakeEnrolled = "true"; },
      view => { view.source.name = "👍".repeat(33); },
      view => { view.source.name = "\uD800"; },
      view => { view.source.name = "fake\u0085name"; },
      view => { view.source.appVersion = " "; },
      view => { view.source.activeJobId = jobId.toUpperCase(); },
      view => { view.source.availableProducts = ["unknown_product"]; },
      view => { view.source.availableProducts.length = 33; },
      view => { delete view.source.availableProducts[1]; },
      view => { view.source.extra = true; },
      view => { Object.defineProperty(view.source, "platform", { get() { getterCalls += 1; return "android"; } }); },
      view => {
        Object.defineProperty(view.source.availableProducts, "1", { get() { getterCalls += 1; return "generated_files_v1"; } });
      },
    ];
    for (const change of changes) {
      const view = structuredClone(cases[7].view);
      change(view);
      let reads = 0;
      const owner = binding(argv, async () => { reads += 1; return view; });
      assert.deepEqual(await capture(run, argv, { directSourceStatus: owner }), unavailable);
      assert.equal(reads, 1);
    }
    const owner = binding(argv, async () => { throw new Error("synthetic native detail"); });
    assert.deepEqual(await capture(run, argv, { directSourceStatus: owner }), unavailable);
    assert.equal(getterCalls, 0);
  });

  test(run.name + " preflights help, errors and job status before source ownership", async () => {
    let lookups = 0;
    const capabilities = new Proxy({}, {
      getOwnPropertyDescriptor(_owner, key) {
        if (key === "directSourceStatus") lookups += 1;
      },
    });
    for (const argv of [
      ["status", "--help"], ["status", "--unused"], ["status", "--job", "not-a-uuid"],
      ["status", "--transport", "nearby"], ["status", "--job", jobId],
    ]) {
      assert.deepEqual(await capture(run, argv, capabilities), await capture(run, argv, {}));
    }
    assert.equal(lookups, 0);
    const unavailableHost = await capture(run, ["status"], {});
    assert.notEqual(unavailableHost.exit, 0);
    assert.deepEqual(await capture(run, ["status"], { directSourceStatus: undefined }), unavailableHost);
  });
}
