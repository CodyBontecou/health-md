import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { catalogDeclarations, fixedToolCatalog, SchemaLookupError } from "../dist/operations/schema.js";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = path.resolve(packageRoot, "../..");
const rustBinary = path.join(repositoryRoot, "apps/cli/target/debug/healthmd");
const declarations = JSON.parse(readFileSync(path.join(repositoryRoot,
  "apps/cli/crates/healthmd-mcp/assets/mcp-tools-v1.json"), "utf8"));
const dataFixtureBytes = readFileSync(new URL("./fixtures/desktop-data-schema-rust-v1.json", import.meta.url));
assert.equal(createHash("sha256").update(dataFixtureBytes).digest("hex"),
  "2356f705bcaf30f1673a02046d0d2867272e1ab13dc6c6a1a5b3e404fa223ed0",
  "The independent Rust oracle transcript is immutable; characterize changes instead of regenerating from TypeScript");
const dataTranscripts = JSON.parse(dataFixtureBytes);

test("fixed catalog projections preserve the exact native bytes for all four surfaces", () => {
  // Captured independently with generate_mcp_catalog <profile>.
  const expected = {
    local_direct: [21, "31377cf8ac0494d8410a2bd9cf69be0c65d1f0394517730e960f0f9a9016f52d"],
    local_read_only: [13, "7ba51e419cb5d104799b17c726c9c1573cf28c39f2e8f207b1fe32cc29f5fe85"],
    remote_read_only: [13, "a4a852cfeedd34e878d079774cebacb2148f5aab7aead5ca927dc704123f7af3"],
    data_read_only: [5, "7e6e1da3e4a1d732e0693b365d1fafda33f43ce94c988ee7fdb05ba744540fae"],
  };
  for (const [profile, [count, sha256]] of Object.entries(expected)) {
    const tools = catalogDeclarations(profile);
    assert.equal(tools.length, count, profile);
    assert.equal(createHash("sha256").update(JSON.stringify(tools, null, 2) + "\n").digest("hex"), sha256, profile);
    assert.deepEqual(fixedToolCatalog(profile).tools, tools);
    for (const tool of tools) assert.deepEqual(fixedToolCatalog(profile, tool.name).tool, tool);
  }
  for (const profile of ["local_read_only", "remote_read_only"]) {
    for (const name of ["healthmd_pairing_start", "healthmd_export_files", "healthmd_data_records"]) {
      assert.throws(() => fixedToolCatalog(profile, name), SchemaLookupError);
    }
  }
  assert.throws(() => catalogDeclarations("unknown"), SchemaLookupError);
  const localReadOnly = catalogDeclarations("local_read_only");
  localReadOnly[0].inputSchema.properties.extra = {};
  assert.deepEqual(catalogDeclarations("local_read_only")[0].inputSchema.properties, {});
  assert.deepEqual(catalogDeclarations("remote_read_only")[0].inputSchema.properties, {});
});

test("the packaged native shadow program runs one fixed data schema in the pinned closed runtime", () => {
  const program = readFileSync(new URL("../build/desktop-host/offline-data-catalog-shadow.cjs", import.meta.url));
  const expected = dataTranscripts.cases.find(({ case: name }) => name === "01-healthmd_data_catalog");
  assert.ok(expected);
  const invoke = options => {
    const result = spawnSync(process.execPath, [...options, "--input-type=commonjs", "-"], {
      input: program, env: {}, timeout: 5_000, maxBuffer: 16_384,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  };
  for (const options of [[], ["--permission", "--allow-child-process"]]) {
    const refused = invoke(options);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout.length, 0);
  }
  const result = invoke(["--permission"]);
  if (process.versions.node === "24.3.0") {
    assert.equal(result.status, expected.exit_status);
    assert.deepEqual(result.stderr, Buffer.from(expected.stderr_base64, "base64"));
    assert.deepEqual(result.stdout, Buffer.from(expected.stdout_base64, "base64"));
  } else {
    assert.equal(result.status, 1);
    assert.equal(result.stdout.length, 0);
  }
});

test("installed desktop preview matches incumbent offline schema stdout, stderr and exit", () => {
  assert.ok(existsSync(rustBinary), "Build the source-matched incumbent: cd apps/cli && cargo build -p healthmd-cli --bin healthmd --locked --offline");
  assert.equal(declarations.length, 21, "Reviewed direct catalog inventory changed; characterize before expanding");
  const temporary = mkdtempSync(path.join(tmpdir(), "healthmd-desktop-schema-"));
  try {
    const npmEnvironment = { ...process.env, npm_config_cache: path.join(temporary, "npm-cache") };
    const packed = run("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", temporary], packageRoot, npmEnvironment);
    assert.equal(packed.status, 0, packed.stderr.toString());
    const archive = path.join(temporary, JSON.parse(packed.stdout.toString())[0].filename);
    const installation = path.join(temporary, "installed");
    const installed = run("npm", ["install", "--prefix", installation, "--ignore-scripts", "--no-package-lock", "--offline", "--no-audit", "--no-fund", archive], temporary, npmEnvironment);
    assert.equal(installed.status, 0, installed.stderr.toString());
    const executable = path.join(installation, "node_modules/.bin/healthmd-js-preview");
    assert.ok(existsSync(executable), "Tarball must install the preview executable");
    const state = path.join(temporary, "never-opened-state");
    const env = { ...process.env, HEALTHMD_CLI_DATA_DIR: state, NO_COLOR: "1", TERM: "dumb" };
    const cases = [[], ...declarations.map((tool) => [tool.name]), ["private-synthetic-rejected-name"]];
    for (const suffix of cases) {
      const arguments_ = ["--json", "mcp", "schema", ...suffix];
      const incumbent = run(rustBinary, arguments_, temporary, env);
      const replacement = run(executable, arguments_, temporary, env);
      assert.equal(incumbent.signal, null);
      assert.equal(replacement.signal, null);
      assert.equal(incumbent.status, suffix[0] === "private-synthetic-rejected-name" ? 1 : 0);
      assert.equal(replacement.status, incumbent.status, `exit ${suffix[0] ?? "catalog"}`);
      assert.deepEqual(replacement.stdout, incumbent.stdout, `stdout ${suffix[0] ?? "catalog"}`);
      assert.deepEqual(replacement.stderr, incumbent.stderr, `stderr ${suffix[0] ?? "catalog"}`);
    }
    // Compare both implementations against the same independently captured Rust bytes. Runtime
    // comparison alone could accidentally accept a coordinated change to both implementations.
    assert.equal(dataTranscripts.cases.length, 9);
    const dataDeclarations = JSON.parse(Buffer.from(dataTranscripts.cases[0].stdout_base64, "base64")).tools;
    assert.deepEqual(dataDeclarations.map((tool) => tool.name), ["healthmd_data_catalog", "healthmd_data_records",
      "healthmd_data_record_read", "healthmd_data_artifacts", "healthmd_data_artifact_read"]);
    for (const fixture of dataTranscripts.cases) {
      const expectedStdout = Buffer.from(fixture.stdout_base64, "base64");
      const expectedStderr = Buffer.from(fixture.stderr_base64, "base64");
      assert.equal(expectedStdout.length, fixture.stdout_length);
      assert.equal(createHash("sha256").update(expectedStdout).digest("hex"), fixture.stdout_sha256);
      assert.equal(expectedStderr.length, 0);
      for (const command of [rustBinary, executable]) {
        assert.equal(existsSync(state), false, `state before ${fixture.case}`);
        const actual = run(command, fixture.argv, temporary, env);
        assert.equal(actual.signal, null);
        assert.equal(actual.status, fixture.exit_status, `exit ${fixture.case}`);
        assert.deepEqual(actual.stdout, expectedStdout, `stdout ${fixture.case}`);
        assert.deepEqual(actual.stderr, expectedStderr, `stderr ${fixture.case}`);
        assert.equal(existsSync(state), false, `state after ${fixture.case}`);
      }
    }
    assert.equal(existsSync(state), false, "Offline discovery must not open or create CLI state");
    const rejected = run(executable, ["--json", "mcp", "schema", "private-synthetic-rejected-name"], temporary, env);
    assert.ok(!rejected.stdout.includes(Buffer.from("private-synthetic-rejected-name")), "Unknown input must not escape into public errors");
    for (const arguments_ of [["--json", "mcp", "serve"], ["--json", "direct", "devices"],
      ["--json", "mcp", "--help", "schema"],
      ["--json", "mcp", "help", "schema"]]) {
      const unsupported = run(executable, arguments_, temporary, env);
      assert.equal(unsupported.status, 2);
      assert.equal(unsupported.stdout.length, 0);
      assert.equal(unsupported.stderr.toString(), "Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n");
    }
    assert.equal(existsSync(state), false);
    assert.deepEqual(readdirSync(temporary).sort(), ["installed", "npm-cache", path.basename(archive)].sort());
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

function run(command, arguments_, cwd, env = process.env) {
  const result = spawnSync(command, arguments_, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });
  assert.ifError(result.error);
  return result;
}
