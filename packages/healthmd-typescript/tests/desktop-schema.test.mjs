import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = path.resolve(packageRoot, "../..");
const rustBinary = path.join(repositoryRoot, "apps/cli/target/debug/healthmd");
const declarations = JSON.parse(readFileSync(path.join(repositoryRoot,
  "apps/cli/crates/healthmd-mcp/assets/mcp-tools-v1.json"), "utf8"));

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
    assert.equal(existsSync(state), false, "Offline discovery must not open or create CLI state");
    const rejected = run(executable, ["--json", "mcp", "schema", "private-synthetic-rejected-name"], temporary, env);
    assert.ok(!rejected.stdout.includes(Buffer.from("private-synthetic-rejected-name")), "Unknown input must not escape into public errors");
    for (const arguments_ of [["--json", "mcp", "serve"], ["--json", "direct", "devices"], ["--json", "mcp", "schema", "--data"]]) {
      const unsupported = run(executable, arguments_, temporary, env);
      assert.equal(unsupported.status, 2);
      assert.equal(unsupported.stdout.length, 0);
      assert.equal(unsupported.stderr.toString(), "Usage: healthmd-js-preview --json mcp schema [tool]\n");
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
