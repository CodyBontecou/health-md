import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runDesktopCli } from "../dist/desktop/host.js";
import { runClosedDesktopCli } from "../dist/desktop/closed-host.js";

const digest = value => createHash("sha256").update(value).digest("hex");
const fixture = readFileSync(new URL("./fixtures/desktop-direct-trust-result-native-v1.json", import.meta.url));
assert.equal(digest(fixture), "518dbf2a742accbad09c63c53b581b62eed790074a340321ad76012cca208a0c");
const { cases } = JSON.parse(fixture);
const unavailable = { exit: 1, stdout: "", stderr: "healthmd: private native trust result unavailable\n" };

function capability(argv, readBoundTrustResult) {
  return Object.freeze({
    schema: "healthmd.native_direct_trust_result",
    schemaVersion: 1,
    argv: Object.freeze([...argv]),
    readBoundTrustResult,
  });
}

async function capture(run, argv, native, presentation = {}) {
  let stdout = "";
  let stderr = "";
  const exit = await run(argv, {
    stdout: { isTTY: presentation.terminal ?? false, write(chunk) { stdout += chunk; } },
    stderr: { write(chunk) { stderr += chunk; } },
    presentation: { color: presentation.color ?? false, columns: presentation.columns ?? "80" },
  }, native);
  return { exit, stdout, stderr };
}

const formats = [
  ["json", "--json", {}],
  ["human", "--human", { columns: "40" }],
  ["color", "--human", { terminal: true, color: true }],
];
function argumentsFor(view, flag) {
  // Native parsing normalizes the spelling of the admitted UUID independently of argv binding.
  const id = view.deviceId === null ? "--confirm" : "urn:uuid:" + view.deviceId.toUpperCase();
  return [flag, "direct", view.command, id];
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  for (const row of cases) {
    for (const [name, flag, options] of formats) {
      test(`${run.name} matches native ${row.name} ${name}`, async () => {
        const argv = argumentsFor(row.view, flag);
        let reads = 0;
        const owner = capability(argv, async function (...args) {
          reads++;
          assert.equal(this, owner);
          assert.deepEqual(args, []);
          return row.view;
        });
        const result = await capture(run, argv, { directTrustResult: owner }, options);
        assert.equal(reads, 1);
        assert.equal(result.exit, row.exit);
        assert.equal(result.stderr, "");
        assert.deepEqual({ bytes: Buffer.byteLength(result.stdout), sha256: digest(result.stdout) }, row[name]);
      });
    }
  }

  test(`${run.name} handles guidance and refusals before reading the native binding`, async () => {
    const native = Object.defineProperty({}, "directTrustResult", { get() { assert.fail("binding was read"); } });
    for (const argv of [
      ["direct", "unpair"], ["direct", "reset-trust"], ["direct", "reset-trust", "--help"],
      ["direct", "unpair", "--help"], ["direct", "unpair", "invalid"], ["direct", "reset-trust", "--invalid"],
      ["--transport", "nearby", "direct", "unpair", cases[0].view.deviceId],
      ["--transport", "nearby", "direct", "reset-trust", "--confirm"],
    ]) {
      assert.deepEqual(await capture(run, argv, native), await capture(run, argv, {}));
    }
  });

  test(`${run.name} refuses crossed argv and incomplete native bindings before reading results`, async () => {
    const view = cases[0].view;
    const argv = argumentsFor(view, "--json");
    let reads = 0;
    let getters = 0;
    const read = async () => { reads++; return view; };
    const owner = capability(argv, read);
    const inherited = Object.create({ directTrustResult: owner });
    assert.deepEqual(await capture(run, argv, inherited), await capture(run, argv, {}));
    const accessor = Object.defineProperty({}, "directTrustResult", { get() { getters++; return owner; } });
    assert.deepEqual(await capture(run, argv, accessor), unavailable);
    for (const binding of [
      { ...owner }, Object.freeze({ ...owner, argv: [...argv] }),
      capability([...argv, "--port", "0"], read), Object.freeze({ ...owner, schemaVersion: 2 }),
    ]) assert.deepEqual(await capture(run, argv, { directTrustResult: binding }), unavailable);
    assert.equal(reads, 0);
    assert.equal(getters, 0);
  });

  test(`${run.name} fails closed on a crossed projection, extra fields or an invented outcome`, async () => {
    const view = cases[0].view;
    const argv = argumentsFor(view, "--json");
    for (const reply of [
      { ...view, command: "reset-trust", deviceId: null },
      { ...view, deviceId: "00000000-0000-4000-8000-000000000001" },
      { ...view, outcome: "pending" }, { ...view, extra: "unexpected" },
    ]) {
      assert.deepEqual(await capture(run, argv, { directTrustResult: capability(argv, async () => reply) }), unavailable);
    }
    const reset = cases.find(row => row.view.command === "reset-trust").view;
    const resetArgv = argumentsFor(reset, "--json");
    assert.deepEqual(await capture(run, resetArgv, { directTrustResult: capability(resetArgv,
      async () => ({ ...reset, outcome: "direct_device_not_found" })) }), unavailable);
  });
}
