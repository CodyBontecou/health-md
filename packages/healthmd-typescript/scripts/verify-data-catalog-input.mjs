// Verification only: no --update/--write mode and no test-golden inputs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_CATALOG_INPUT_SHA256, DATA_CATALOG_STDOUT_SHA256, loadDataCatalogInput, sha256 } from './data-catalog-input.mjs';

assert.equal(process.argv.length, 2, 'Usage: node scripts/verify-data-catalog-input.mjs');
const root = new URL('../../../', import.meta.url);
const { input, bytes } = loadDataCatalogInput(root);
const binary = fileURLToPath(new URL('apps/cli/target/debug/healthmd', root));
assert.ok(existsSync(binary), 'Build the incumbent first: cd apps/cli && cargo build -p healthmd-cli --bin healthmd --locked --offline');
const temporary = mkdtempSync(join(tmpdir(), 'healthmd-data-catalog-input-'));
try {
  const state = join(temporary, 'never-created-cli-state');
  assert.equal(existsSync(state), false);
  const result = spawnSync(binary, input.source.command.slice(1), {
    cwd: temporary,
    env: { ...process.env, HEALTHMD_CLI_DATA_DIR: state, NO_COLOR: '1', TERM: 'dumb' },
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, maxBuffer: 2 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, 'Incumbent schema command failed');
  assert.equal(result.stderr.length, 0, 'Incumbent schema command wrote stderr');
  assert.equal(existsSync(state), false, 'Offline schema discovery created CLI state');
  assert.equal(sha256(result.stdout), DATA_CATALOG_STDOUT_SHA256, 'Incumbent data catalog envelope drift');
  const catalog = JSON.parse(result.stdout);
  assert.equal(catalog.schema, 'healthmd.mcp_tool_catalog');
  assert.equal(catalog.schema_version, 1);
  // Reconstruct only the separate mechanical input in memory. Provenance is preserved unchanged,
  // its owner-file pins were independently checked, and declarations come only from production Rust.
  const reconstructed = Buffer.from(JSON.stringify({ format_version: 1, source: input.source, tools: catalog.tools }, null, 2) + '\n');
  assert.equal(sha256(reconstructed), DATA_CATALOG_INPUT_SHA256, 'Reconstructed mechanical input drift');
  assert.ok(reconstructed.equals(bytes), 'Reconstructed mechanical input bytes changed');
  const binaryHash = createHash('sha256');
  for await (const chunk of createReadStream(binary)) binaryHash.update(chunk);
  process.stdout.write(JSON.stringify({
    verified: true, source_commit: input.source.commit, tools: catalog.tools.length,
    input_sha256: DATA_CATALOG_INPUT_SHA256, catalog_stdout_sha256: DATA_CATALOG_STDOUT_SHA256,
    incumbent_binary_sha256: binaryHash.digest('hex'), state_created: false,
  }) + '\n');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
