// Private single-page Agent Data proof: compile only an installed package closure.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const repository = fileURLToPath(new URL('../../../', import.meta.url));
if (process.argv.length < 4 || process.argv.length > 6) throw Error('Usage: bundle-agent-data-catalog-conformance.mjs <new-owned-output> <fixed-case> [catalog|records] [fixed-record-failure]');
const out = resolve(process.argv[2]), caseId = process.argv[3], operation = process.argv[4] ?? 'catalog';
const failureCase = process.argv[5] ?? null;
if (failureCase !== null && (operation !== 'records' || caseId !== 'steps-only' || !['payload-byte-flip', 'indexed-byte-count-plus-one', 'missing-json-pointer'].includes(failureCase))) throw Error('Unknown fixed records failure');
const payloadReads = caseId === 'empty' || failureCase === 'payload-byte-flip' || failureCase === 'indexed-byte-count-plus-one' ? 0 : 1;
if (!['catalog', 'records'].includes(operation)) throw Error('Unknown private operation');
mkdirSync(out, { recursive: false, mode: 0o700 });
const pkg = join(repository, 'packages/healthmd-typescript');
const sha = value => createHash('sha256').update(value).digest('hex');
function command(executable, args, cwd) {
  const result = spawnSync(executable, args, { cwd, encoding: 'utf8', timeout: 120000, env: { ...process.env, npm_config_cache: join(out, 'npm-cache') } });
  if (result.status !== 0 || result.error) throw Error(`Package compilation failed: ${result.stderr}`);
  return result.stdout;
}
const packed = JSON.parse(command('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', out], pkg))[0];
const tarball = join(out, packed.filename), prefix = join(out, 'installed');
mkdirSync(prefix);
writeFileSync(join(prefix, 'package.json'), '{"private":true,"type":"module"}\n');
command('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tarball], prefix);
const require = createRequire(join(prefix, 'package.json'));
const entry = require.resolve('@healthmd/typescript-preview/desktop/agent-data-catalog-conformance');
const installedDist = resolve(entry, '../..');
cpSync(installedDist, join(out, 'input'), { recursive: true });
writeFileSync(join(out, 'package.json'), '{"type":"commonjs"}\n');
const config = { compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', allowJs: true, checkJs: false, declaration: false, rootDir: 'input', outDir: 'commonjs', skipLibCheck: true }, include: ['input/**/*.js'] };
writeFileSync(join(out, 'tsconfig.json'), JSON.stringify(config));
command(join(pkg, 'node_modules/.bin/tsc'), ['-p', join(out, 'tsconfig.json')], out);
const root = join(out, 'commonjs'), modules = new Map(), active = new Set();
function visit(id) {
  if (modules.has(id)) return;
  if (active.has(id)) throw Error('Closed module cycle');
  active.add(id);
  const file = resolve(root, id);
  if (!file.startsWith(root + sep) || !id.endsWith('.js')) throw Error('Module outside closure');
  const source = readFileSync(file, 'utf8'), dependencies = new Map();
  for (const match of source.matchAll(/\brequire\("([^"\n]+)"\)/g)) {
    if (!match[1].startsWith('.')) throw Error('External loader forbidden');
    const target = relative(root, resolve(file, '..', match[1])).split(sep).join('/');
    dependencies.set(match[1], target); visit(target);
  }
  if (/\bimport\s*(?:\(|[{'"*])|\bimport\.meta|\beval\s*\(|\bnew\s+Function\b/.test(source)) throw Error('Dynamic or uncompiled code forbidden');
  const cases = [...dependencies].map(([name, target]) => `case ${JSON.stringify(name)}:return modules[${JSON.stringify(target)}];`).join('\n');
  active.delete(id);
  modules.set(id, `modules[${JSON.stringify(id)}]=(()=>{const exports=Object.create(null);function require(name){switch(name){${cases}default:throw Error("closed module unavailable");}}\n${source}\nreturn Object.freeze(exports);})();\n`);
}
visit('desktop/agent-data-catalog-conformance.js');
const version = readFileSync(join(repository, 'apps/cli/Cargo.toml'), 'utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (!version) throw Error('Missing owning product version');
const bootstrap = '"use strict";\nif(process.versions.node!=="26.13.0")throw Error("closed runtime unavailable");\nconst modules=Object.create(null);\n' + [...modules.values()].join('') + `
void (async()=>{
 if(JSON.stringify(process.argv.slice(2))!==JSON.stringify(["--json","mcp","serve-data"]))throw Error("private conformance invocation required");
 const native=globalThis.__healthmdAgentDataNative;
 const session=await modules["desktop/agent-data-catalog-conformance.js"].${operation === 'records' ? 'openAgentDataRecordsConformance' : 'openAgentDataCatalogConformance'}(native,${JSON.stringify(version)});
 let pending=Buffer.alloc(0);
 for await(const chunk of process.stdin){
  pending=Buffer.concat([pending,chunk]);
  let end;
  while((end=pending.indexOf(10))!==-1){
   const frame=pending.subarray(0,end);pending=pending.subarray(end+1);
   if(frame.length>1048576)throw Error("private frame bound");
   const reply=await session.handle(frame);
   if(reply!==undefined)await new Promise((resolve,reject)=>process.stdout.write(Buffer.concat([reply,Buffer.from("\\n")]),error=>error?reject(error):resolve()));
  }
  if(pending.length>1048576)throw Error("private frame bound");
 }
 if(pending.length!==0)throw Error("private framing scope");
 const stats=native.stats();
 if(stats.grantReads!==1||stats.databaseOpens!==1||stats.snapshotCalls!==2||stats.metadataLoads!==2)throw Error("native traversal proof failed");
${operation === 'records' ? `if(stats.payloadReadAttempts!==${caseId==='empty'?0:1}||stats.verifiedPayloadReads!==${payloadReads}||stats.verifiedPayloadBytes!==${payloadReads*163})throw Error("native payload traversal proof failed");` : 'if(stats.payloadReadAttempts!==0||stats.verifiedPayloadReads!==0||stats.verifiedPayloadBytes!==0)throw Error("metadata unexpectedly read payload");'}
})().catch(failure=>{
 const kind=modules["operations/agent-data-catalog.js"].AgentDataCatalogFailure;
 const message=failure instanceof kind && failure.phase==="open" ? "healthmd: "+failure.message : "healthmd: synthetic catalog qualification failed";
 process.stderr.write(message+"\\n");process.exitCode=1;
});
`;
const fixtureRoot = join(repository, 'apps/cli/tests/typescript-host/agent-data/fixtures');
const corpusBytes = readFileSync(join(fixtureRoot, operation === 'records' ? 'records-rust-v1.json' : 'catalog-rust-v1.json'));
if (sha(corpusBytes) !== (operation === 'records' ? '12ad67d6b81df5dc4273058fd6a799bf8f87c92ca087d077fefefe21085f02c8' : '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac')) throw Error('Immutable corpus changed');
const row = JSON.parse(corpusBytes).cases.find(c => c.case_id === caseId);
if (!row) throw Error('Unknown fixed case');
const db = readFileSync(join(fixtureRoot, 'catalog-store-v1.sqlite'));
if (sha(db) !== '4648ddab8ade75d7ae157651133220ec08430b9b011453c4c86db531af8e096f') throw Error('Immutable database changed');
const store = join(out, 'store'); mkdirSync(store, { mode: 0o700 });
const databasePath = join(store, 'store.sqlite'), grantPath = join(store, 'grant.json');
writeFileSync(databasePath, db, { flag: 'wx', mode: 0o600 });
writeFileSync(grantPath, (operation === 'records' ? row.grant_json_utf8 : row.grant_utf8), { flag: 'wx', mode: 0o600 });
function literal(value) {
  const bytes = Buffer.from(value), result = [];
  for (let i = 0; i < bytes.length; i += 128) result.push('"' + [...bytes.subarray(i, i + 128)].map(b => '\\x' + b.toString(16).padStart(2, '0')).join('') + '"');
  return result.join('\n');
}
const header = '#pragma once\n#include <string_view>\ninline constexpr std::string_view healthmd_agent_data_bootstrap=\n' + literal(bootstrap) + ';\ninline constexpr std::string_view healthmd_agent_data_database_path=\n' + literal(databasePath) + ';\ninline constexpr std::string_view healthmd_agent_data_grant_path=\n' + literal(grantPath) + ';\n';
mkdirSync(join(out, 'include'));
writeFileSync(join(out, 'include/agent-data-catalog-bundle.h'), header);
writeFileSync(join(out, 'closed-program.cjs'), bootstrap);
writeFileSync(join(out, 'bundle-receipt.json'), JSON.stringify({ case_id: caseId, operation, failure_case: failureCase, tarball_sha256: sha(readFileSync(tarball)), installed_entry: entry, product_version: version, module_ids: [...modules.keys()], bootstrap_sha256: sha(bootstrap), header_sha256: sha(header), database_sha256: sha(db), grant_sha256: sha((operation === 'records' ? row.grant_json_utf8 : row.grant_utf8)) }, null, 2) + '\n');
console.log('Prepared installed Agent Data closure:', modules.size, 'modules');
