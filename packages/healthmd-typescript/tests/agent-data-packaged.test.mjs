import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const repository = new URL('../../../', import.meta.url);
function fixture(relative, hash) {
  const bytes = readFileSync(new URL(relative, repository));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
  return JSON.parse(bytes);
}
const corpus = fixture('apps/cli/tests/typescript-host/agent-data/fixtures/catalog-rust-v1.json', '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac');
const raw = fixture('apps/cli/tests/typescript-host/agent-data/fixtures/catalog-raw-snapshot-v1.json', '1dc619e4141790da5ca77738de3898cb940f0d93e5f108817db2521e2ad2fc13');
const cargo = readFileSync(new URL('apps/cli/Cargo.toml', repository), 'utf8');
const workspacePackage = cargo.split('[workspace.package]')[1]?.split(/\n\[/)[0];
const productVersion = workspacePackage?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
assert.ok(productVersion, 'product version comes from owning CLI Cargo.toml, never an expected response');
const cases = corpus.cases;
assert.deepEqual(cases.map(row => row.case_id), ['steps-only', 'empty', 'full']);
const records = raw.tables.records.rows.map(row => Object.fromEntries(raw.tables.records.columns.map((key, index) => [key, row[index]])));
const snapshot = {
  status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot', schemaVersion: 1, backing: 'database',
  indexRevision: raw.tables.store_meta.rows.find(row => row[0] === 'content_revision')[1],
  records: records.map(row => ({ metricIdsJson: row.metric_ids, sourceId: row.source_id, detailLevel: row.detail_level,
    ownerDate: row.owner_date, startTime: row.start_time, endTime: row.end_time })),
};
// Actual Rust controls retained in mcp-review-evidence/results.json, SHA256
// 82e17c2c9a6523ea45d919b2eb4027016ad2d44a77d2e9d1bc32123c4a2049b8.
// Each response is byte-identical to the original canonical initialize line.
const initializeTranscript = cases[0].stdout_utf8.split('\n')[0] + '\n';
const noUiCases = [
  ['unrelated-extension', { 'example.invalid': {} }],
  ['empty-extensions', {}],
  ['null-extensions', null],
].map(([case_id, extensions]) => ({
  case_id, grant_utf8: cases[0].grant_utf8,
  requests_ndjson_utf8: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: { extensions } } }) + '\n',
  stdout_utf8: initializeTranscript, stderr_utf8: '', exit: 0,
}));
const consumerCases = [...cases, ...noUiCases];

function run(command, args, cwd, env) {
  const result = spawnSync(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });
  assert.ifError(result.error);
  return result;
}

test('installed private Agent Data consumer matches all three original Rust MCP transcripts from unfiltered raw scopes', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'healthmd-agent-data-consumer-'));
  const checks = [];
  let receipt;
  try {
    const env = { ...process.env, npm_config_cache: path.join(temporary, 'npm-cache'), NO_COLOR: '1', TERM: 'dumb',
      HEALTHMD_CLI_DATA_DIR: path.join(temporary, 'forbidden-cli-state') };
    const packed = run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', temporary], packageRoot, env);
    assert.equal(packed.status, 0, packed.stderr.toString());
    const archive = path.join(temporary, JSON.parse(packed.stdout.toString())[0].filename);
    const installation = path.join(temporary, 'installed');
    const install = run('npm', ['install', '--prefix', installation, '--ignore-scripts', '--offline', '--no-package-lock', '--no-audit', '--no-fund', archive], temporary, env);
    assert.equal(install.status, 0, install.stderr.toString());
    const proof = path.join(temporary, 'consumer-proof.json');
    const driver = path.join(installation, 'fixed-agent-data-consumer.mjs');
    // The installed program receives only original native inputs and request bytes.
    // Expected output stays in this parent test, never in the port or driver.
    const inputs = consumerCases.map(row => ({ caseId: row.case_id, grantJson: row.grant_utf8, requests: row.requests_ndjson_utf8 }));
    writeFileSync(driver, `import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { openAgentDataCatalogConformance, AgentDataConformanceScope } from '@healthmd/typescript-preview/desktop/agent-data-catalog-conformance';
const resolved = import.meta.resolve('@healthmd/typescript-preview/desktop/agent-data-catalog-conformance');
assert.ok(resolved.startsWith(new URL('./node_modules/@healthmd/typescript-preview/', import.meta.url).href));
const inputs = ${JSON.stringify(inputs)};
const snapshot = ${JSON.stringify(snapshot)};
const version = ${JSON.stringify(productVersion)};
function freeze(value) { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }
freeze(inputs); freeze(snapshot);
const before = JSON.stringify({inputs,snapshot});
const input = inputs.find(row => row.caseId === process.argv[2]);
if (!input || process.argv.length !== 3) throw Error('fixed synthetic case required');
let grantReads = 0, snapshotCalls = 0;
const grant = freeze({status:'success',grantJson:input.grantJson});
const port = { async loadGrant() { grantReads++; return grant; }, async loadSnapshot() { snapshotCalls++; return snapshot; } };
const session = await openAgentDataCatalogConformance(port, version);
for (const frame of input.requests.split('\\n').filter(Boolean)) {
  const response = await session.handle(Buffer.from(frame));
  if (response !== undefined) { process.stdout.write(response); process.stdout.write('\\n'); }
}
assert.equal(JSON.stringify({inputs,snapshot}), before);
writeFileSync(${JSON.stringify(proof)}, JSON.stringify({grantReads,snapshotCalls,unchanged:true,methods:Object.keys(port),resolved}));
`);
    for (const row of consumerCases) {
      if (existsSync(proof)) unlinkSync(proof);
      const actual = run(process.execPath, [driver, row.case_id], installation, env);
      assert.equal(actual.status, row.exit, row.case_id + ' exit');
      assert.deepEqual(actual.stdout, Buffer.from(row.stdout_utf8), row.case_id + ' complete init/catalog stdout');
      assert.deepEqual(actual.stderr, Buffer.from(row.stderr_utf8), row.case_id + ' stderr');
      const evidence = JSON.parse(readFileSync(proof, 'utf8'));
      assert.equal(evidence.grantReads, 1); assert.equal(evidence.snapshotCalls, cases.includes(row) ? 2 : 1);
      assert.equal(evidence.unchanged, true);
      assert.deepEqual(evidence.methods, ['loadGrant', 'loadSnapshot']);
      assert.ok(evidence.resolved.includes('/installed/node_modules/@healthmd/typescript-preview/dist/desktop/agent-data-catalog-conformance.js'));
      assert.equal(existsSync(env.HEALTHMD_CLI_DATA_DIR), false);
      checks.push({ caseId: row.case_id, exit: actual.status,
        stdoutSha256: createHash('sha256').update(actual.stdout).digest('hex'),
        stderrSha256: createHash('sha256').update(actual.stderr).digest('hex'),
        grantReads: evidence.grantReads, snapshotCalls: evidence.snapshotCalls, unchanged: evidence.unchanged });
    }
    const negative = path.join(installation, 'fixed-private-scope.mjs');
    writeFileSync(negative, `import assert from 'node:assert/strict';
import { openAgentDataCatalogConformance, AgentDataConformanceScope } from '@healthmd/typescript-preview/desktop/agent-data-catalog-conformance';
const snapshot = ${JSON.stringify(snapshot)};
const grant = {status:'success',grantJson:${JSON.stringify(cases.find(row => row.case_id === 'full').grant_utf8)}};
function freeze(value) { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }
freeze(snapshot); freeze(grant); const before=JSON.stringify({snapshot,grant});
const requests = [
  ...['healthmd_data_records','healthmd_data_record_read','healthmd_data_artifacts','healthmd_data_artifact_read'].map(name=>({method:'tools/call',params:{name,arguments:{}}})),
  {method:'tools/call',params:{name:'healthmd_data_catalog',arguments:{all_pages:true}}},
  {method:'tools/call',params:{name:'healthmd_data_catalog',arguments:{page:{max_items:250,max_bytes:262144,cursor:'opaque-unqualified'}}}},
  {method:'tools/call',params:{name:'healthmd_data_catalog',arguments:{page:{max_items:1,max_bytes:262144}}}},
  {method:'tools/list',params:{}},
  {method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}}}}},
];
for (const [index,request] of requests.entries()) {
  let grantReads=0,snapshotCalls=0;
  const session=await openAgentDataCatalogConformance({async loadGrant(){grantReads++;return grant;},async loadSnapshot(){snapshotCalls++;return snapshot;}},${JSON.stringify(productVersion)});
  await assert.rejects(session.handle(Buffer.from(JSON.stringify({jsonrpc:'2.0',id:index+1,...request}))),AgentDataConformanceScope);
  assert.equal(grantReads,1);assert.equal(snapshotCalls,index===6?2:1);
  assert.equal(JSON.stringify({snapshot,grant}),before);
}
process.stdout.write('private scope: 9 explicit rejections; no synthetic public replacement responses\\n');
`);
    const scope = run(process.execPath, [negative], installation, env);
    assert.equal(scope.status, 0, scope.stderr.toString());
    assert.equal(scope.stdout.toString(), 'private scope: 9 explicit rejections; no synthetic public replacement responses\n');
    assert.equal(scope.stderr.length, 0);
    assert.equal(existsSync(env.HEALTHMD_CLI_DATA_DIR), false);
    receipt = { status: 'passed_installed_synthetic_consumer_only', productVersion,
      archiveSha256: createHash('sha256').update(readFileSync(archive)).digest('hex'),
      installedExportSha256: createHash('sha256').update(readFileSync(path.join(installation, 'node_modules/@healthmd/typescript-preview/dist/desktop/agent-data-catalog-conformance.js'))).digest('hex'),
      checks, privateScopeRejections: 9,
      limitations: ['Injected native metadata only; this does not qualify SQLite/file/OS authority or full five-tool MCP serving'] };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
    if (receipt && process.env.HEALTHMD_AGENT_DATA_PACKAGED_RECEIPT) {
      writeFileSync(process.env.HEALTHMD_AGENT_DATA_PACKAGED_RECEIPT, JSON.stringify({ ...receipt, ownedTemporaryRemoved: !existsSync(temporary) }, null, 2) + '\n');
    }
  }
});
