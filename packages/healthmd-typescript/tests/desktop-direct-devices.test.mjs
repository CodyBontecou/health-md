import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const raw = readFileSync(new URL("./fixtures/desktop-direct-devices-rust-v1.json", import.meta.url));
assert.equal(raw.length, 31459);
assert.equal(createHash("sha256").update(raw).digest("hex"), "95b432b1941e7ea2f12f079abdf5afc8ac28fce8ac7814976dbaa46c548db895");
const corpus = JSON.parse(raw);
assert.equal(corpus.cases.length, 22);

test("installed desktop host reproduces all22 native CLI transcripts through one closed injected capability", () => {
  const temporary = mkdtempSync(path.join(tmpdir(), "healthmd-devices-consumer-"));
  try {
    const environment = { ...process.env, npm_config_cache: path.join(temporary, "npm-cache"), NO_COLOR: "1", TERM: "dumb" };
    const packed = run("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", temporary], packageRoot, environment);
    assert.equal(packed.status, 0, packed.stderr.toString());
    const archive = path.join(temporary, JSON.parse(packed.stdout.toString())[0].filename);
    const installation = path.join(temporary, "installed");
    const installed = run("npm", ["install", "--prefix", installation, "--ignore-scripts", "--no-package-lock", "--offline", "--no-audit", "--no-fund", archive], temporary, environment);
    assert.equal(installed.status, 0, installed.stderr.toString());
    const driver = path.join(installation, "fixed-synthetic-driver.mjs");
    const proof = path.join(temporary, "port-proof.json");
    // Fixed test-only consumer: no production fixture/module/preload/path flag is introduced.
    // This imports the handler actually used by the installed executable, not checkout dist.
    writeFileSync(driver, `import { runDesktopCli } from "@healthmd/typescript-preview/desktop/host";
import { writeFileSync } from "node:fs";
const cases = ${JSON.stringify(corpus.cases)};
const entry = cases.find(value => value.case_id === process.argv[2]);
if (!entry || process.argv.length !== 3) throw Error("closed synthetic case required");
let calls = 0;
const capability = { async loadOwnerBoundSources() {
  calls++;
  if (!entry.native_reply) throw Error("parser must reject before native context");
  return entry.native_reply;
} };
const code = await runDesktopCli(entry.argv, { stdout: process.stdout, stderr: process.stderr }, { pairedSources: capability });
writeFileSync(${JSON.stringify(proof)}, JSON.stringify({ calls, methods: Object.keys(capability) }));
process.exitCode = code;
`);
    const state = path.join(temporary, "never-opened-cli-state");
    const env = { ...environment, HEALTHMD_CLI_DATA_DIR: state };
    for (const entry of corpus.cases) {
      const actual = run(process.execPath, [driver, entry.case_id], installation, env);
      assert.equal(actual.status, entry.exit, entry.case_id + " exit");
      assert.deepEqual(actual.stdout, Buffer.from(entry.stdout_utf8), entry.case_id + " stdout");
      assert.deepEqual(actual.stderr, Buffer.from(entry.stderr_utf8), entry.case_id + " stderr");
      assert.deepEqual(JSON.parse(readFileSync(proof, "utf8")), {
        calls: entry.native_reply ? 1 : 0, methods: ["loadOwnerBoundSources"],
      });
      assert.equal(existsSync(state), false, "TS must not initialize native identity or discover a credential fallback");
    }
    // Without a qualified broker, the ordinary public executable retains its prior behavior.
    const executable = path.join(installation, "node_modules/.bin/healthmd-js-preview");
    const unavailable = run(executable, ["--json", "direct", "devices"], installation, env);
    assert.equal(unavailable.status, 2);
    assert.equal(unavailable.stdout.length, 0);
    assert.equal(unavailable.stderr.toString(), "Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n");
    const schema = run(executable, ["--json", "mcp", "schema"], installation, env);
    assert.equal(schema.status, 0); assert.equal(schema.stderr.length, 0);
    assert.equal(JSON.parse(schema.stdout).schema, "healthmd.mcp_tool_catalog");
    assert.equal(existsSync(state), false);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

function run(command, arguments_, cwd, env) {
  const value = spawnSync(command, arguments_, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });
  assert.ifError(value.error);
  return value;
}
