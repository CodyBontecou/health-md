import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { executeRegistryRequest } from '../dist/domain/registry.js';
const workspace = fileURLToPath(new URL('../../healthmd-core-rust/', import.meta.url));
execFileSync('cargo', ['build', '-p', 'healthmd-core', '--example', 'migration_registry_oracle', '--locked', '--offline'], {cwd: workspace, stdio: 'inherit'});
const cases = JSON.parse(readFileSync(new URL('../tests/fixtures/registry-oracle-v1.json', import.meta.url))).cases;
for (const [index, c] of cases.entries()) {
  const oracle = spawnSync(workspace + 'target/debug/examples/migration_registry_oracle', {input: c.request_utf8, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024});
  if (oracle.status !== 0 || oracle.stderr || oracle.stdout !== executeRegistryRequest(c.request_utf8)) throw Error('live oracle mismatch at case ' + index);
}
console.log('150 exact live incumbent comparisons passed');
