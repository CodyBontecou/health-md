// Private synthetic installed memory-snapshot proof; never a product bundle.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

if (process.argv.length !== 8) throw Error('Usage: bundle-native-readonly-catalog-conformance.mjs <new-output> <packed-archive> <catalog-eight|ingest-one> <positive|malformed-grant|narrow-grant|denied|binding-probe> <sealed-npm-cli> <npm-cli-sha256>');
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const out = resolve(process.argv[2]), archive = resolve(process.argv[3]), caseId = process.argv[4], variant = process.argv[5];
if (!['catalog-eight', 'ingest-one'].includes(caseId) ||
    !['positive', 'malformed-grant', 'narrow-grant', 'denied', 'binding-probe'].includes(variant)) throw Error('Unknown private snapshot scope');
if (existsSync(out) || !out.startsWith(resolve(repository, '.pi/rn-migration') + sep)) throw Error('Requires a fresh owned ignored output');
const sha = value => createHash('sha256').update(value).digest('hex');
const npmCli = resolve(process.argv[6]), npmSha = process.argv[7];
if (!/^[0-9a-f]{64}$/.test(npmSha) || sha(readFileSync(npmCli)) !== npmSha) throw Error('Sealed npm CLI bytes changed');
const pkg = join(repository, 'packages/healthmd-typescript');
const fixtureRoot = join(repository, 'apps/cli/tests/typescript-host/agent-data');
const pins = {
  "fixtures/catalog-rust-v1.json": "3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac",
  "fixtures/catalog-store-v1.sqlite": "4648ddab8ade75d7ae157651133220ec08430b9b011453c4c86db531af8e096f",
  "ingest-replay/first.sqlite": "f92c06a14451ff5d6c2792dd96889eab51c88a91def75be776e942e40e906ac6",
  "ingest-replay/full-grant.json": "93aab22fce02ba8df7727956880b52999eeb1b04635d42202521141101719657",
  "ingest-replay/readback.ndjson": "82f2a306eed2f1d497d5b96560dd2117dac3a293ec1ade379678640fc2504986",
  "ingest-replay/readback-requests.ndjson": "5a1aa0389e80635450a4933e11c760cc89a44a7b049e3c5b5632bbbf26e49ef3",
  "ingest-replay/capture-provenance.json": "ea1cdf4bba63908c7c4cc4bb9f4c3afdae96dd27aca140f8fef63feed36032f7"
};
function frozen(name) {
  const data = readFileSync(join(fixtureRoot, name));
  if (sha(data) !== pins[name]) throw Error('Immutable native input changed');
  return data;
}
const corpus = JSON.parse(frozen('fixtures/catalog-rust-v1.json'));
const full = corpus.cases.find(row => row.case_id === 'full');
const narrow = corpus.cases.find(row => row.case_id === 'steps-only');
const grant = frozen('ingest-replay/full-grant.json');
if (!full || !narrow || !Buffer.from(full.grant_utf8).equals(grant)) throw Error('Native full-grant inputs disagree');
const prefix = raw => Buffer.from(raw.toString('utf8').split('\n').slice(0, 2).join('\n') + '\n');
const request = caseId === 'catalog-eight' ? Buffer.from(full.requests_ndjson_utf8) : prefix(frozen('ingest-replay/readback-requests.ndjson'));
const expected = caseId === 'catalog-eight' ? Buffer.from(full.stdout_utf8) : prefix(frozen('ingest-replay/readback.ndjson'));
const database = frozen(caseId === 'catalog-eight' ? 'fixtures/catalog-store-v1.sqlite' : 'ingest-replay/first.sqlite');
if (database.subarray(18, 20).toString('hex') !== '0101') throw Error('Non-DELETE source excluded');
const frames = request.toString('utf8').trimEnd().split('\n').map(line => Buffer.from(line));
if (frames.length < 2 || frames.length > 3 || frames.filter(frame => JSON.parse(frame).method === 'tools/call').length !== 1) throw Error('Input request cap changed');
mkdirSync(out, { mode: 0o700 });
const commands = [];
function command(executable, args, cwd) {
  commands.push({ executable, args, cwd });
  const env = { ...process.env, npm_config_offline: 'true' };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const done = spawnSync(executable, args, { cwd, env, encoding: 'utf8', timeout: 120000 });
  const index = commands.length;
  writeFileSync(join(out, `command-${index}.stdout`), done.stdout ?? '');
  writeFileSync(join(out, `command-${index}.stderr`), done.stderr ?? '');
  if (done.status !== 0 || done.error) throw Error('Private installed snapshot preparation failed');
  return done.stdout;
}
const prefixPath = join(out, 'installed');
mkdirSync(prefixPath);
writeFileSync(join(prefixPath, 'package.json'), '{"private":true,"type":"module"}\n');
writeFileSync(join(out, 'user.npmrc'), '');
writeFileSync(join(out, 'global.npmrc'), '');
command(process.execPath, [npmCli, '--userconfig=' + join(out, 'user.npmrc'), '--globalconfig=' + join(out, 'global.npmrc'),
  'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', archive], prefixPath);
const installedRequire = createRequire(join(prefixPath, 'package.json'));
const entry = installedRequire.resolve('@healthmd/typescript-preview/desktop/agent-data-catalog-conformance');
const installedDist = resolve(entry, '../..');
if (!installedDist.startsWith(prefixPath + sep)) throw Error('Installed export escaped owned prefix');
cpSync(installedDist, join(out, 'input'), { recursive: true });
writeFileSync(join(out, 'package.json'), '{"type":"commonjs"}\n');
writeFileSync(join(out, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
  target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', allowJs: true, checkJs: false,
  declaration: false, rootDir: 'input', outDir: 'commonjs', skipLibCheck: true,
}, include: ['input/**/*.js'] }));
command(join(pkg, 'node_modules/.bin/tsc'), ['-p', join(out, 'tsconfig.json')], out);
const root = join(out, 'commonjs'), modules = new Map(), active = new Set();
function visit(id) {
  if (modules.has(id)) return;
  if (active.has(id)) throw Error('Closed module cycle');
  active.add(id);
  const file = resolve(root, id);
  if (!file.startsWith(root + sep) || !id.endsWith('.js')) throw Error('Module outside installed closure');
  const source = readFileSync(file, 'utf8'), dependencies = new Map();
  for (const match of source.matchAll(/\brequire\("([^"\n]+)"\)/g)) {
    if (!match[1].startsWith('.')) throw Error('External loader forbidden');
    const target = relative(root, resolve(file, '..', match[1])).split(sep).join('/');
    dependencies.set(match[1], target);
    visit(target);
  }
  if (/\bimport\s*(?:\(|[{'"*])|\bimport\.meta|\beval\s*\(|\bnew\s+Function\b/.test(source)) throw Error('Dynamic code forbidden');
  const cases = [...dependencies].map(([name, target]) => `case ${JSON.stringify(name)}:return modules[${JSON.stringify(target)}];`).join('\n');
  active.delete(id);
  modules.set(id, `modules[${JSON.stringify(id)}]=(()=>{const exports=Object.create(null);function require(name){switch(name){${cases}default:throw Error("closed module unavailable");}}\n${source}\nreturn Object.freeze(exports);})();\n`);
}
visit('desktop/agent-data-catalog-conformance.js');
const consumerPath = join(repository, 'apps/cli/tests/typescript-host/native-readonly-catalog-consumer.mjs');
const consumerRaw = readFileSync(consumerPath, 'utf8');
const importLine = "import { openAgentDataCatalogConformance } from '@healthmd/typescript-preview/desktop/agent-data-catalog-conformance';";
if (consumerRaw.split(importLine).length !== 2 || consumerRaw.split('export async function consumeNativeReadonlyCatalog').length !== 2) throw Error('Consumer source seam changed');
const consumer = consumerRaw.replace(importLine, 'const {openAgentDataCatalogConformance}=modules["desktop/agent-data-catalog-conformance.js"];')
  .replace('export async function consumeNativeReadonlyCatalog', 'async function consumeNativeReadonlyCatalog');
const version = readFileSync(join(repository, 'apps/cli/Cargo.toml'), 'utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (!version) throw Error('Missing owning CLI version');
const probe = variant === 'binding-probe';
const bootstrap = '"use strict";\nif(process.versions.node!=="26.13.0")throw Error("closed runtime unavailable");\nconst modules=Object.create(null);\n' + [...modules.values()].join('') + consumer + `
void(async()=>{
 if(process.argv.length!==2)throw Error("private argument cap");
 const native=globalThis.__healthmdReadonlyCatalogNative;
 if(JSON.stringify(Object.keys(native))!==JSON.stringify(["loadGrant","loadSnapshot","stats"]))throw Error("native authority widened");
 const reject=fn=>{let rejected=false;try{fn();}catch{rejected=true;}if(!rejected)throw Error("invalid native access admitted");};
 ${probe ? 'const read=native.loadGrant;reject(()=>read());reject(()=>native.loadGrant(1));reject(()=>native.loadSnapshot());' : ''}
 const port=Object.freeze({async loadGrant(){return native.loadGrant();},async loadSnapshot(){return native.loadSnapshot();}});
 const frames=Object.freeze([${frames.map(frame => 'new Uint8Array(' + JSON.stringify([...frame]) + ')').join(',')}]);
 await consumeNativeReadonlyCatalog(port,frames,${JSON.stringify(version)},async line=>{
  await new Promise((resolve,reject)=>process.stdout.write(Buffer.from(line),error=>error?reject(error):resolve()));
 });
 ${probe ? 'reject(()=>native.loadSnapshot.call({}));reject(()=>native.loadSnapshot());reject(()=>native.loadGrant());' : ''}
 const s=native.stats();
 if(s.grantCalls!==1||s.snapshotCalls!==2||s.sourceAdmissions!==1||s.sourceCloses!==1||s.backups!==1||s.serializations!==1||s.deserializations!==1||s.metadataLoads!==2||s.projectionReturns!==2||s.rejected!==${probe ? 6 : 0})throw Error("native frontier mismatch");
})().catch(()=>{process.exitCode=1;});
`;
function literal(raw) {
  const rows = [];
  for (let at = 0; at < raw.length; at += 128) rows.push('"' + [...raw.subarray(at, at + 128)].map(byte => '\\x' + byte.toString(16).padStart(2, '0')).join('') + '"');
  return rows.join('\n');
}
function byteArray(raw) {
  const rows = [];
  for (let at = 0; at < raw.length; at += 128) {
    rows.push([...raw.subarray(at, at + 128)].map(byte => '0x' + byte.toString(16).padStart(2, '0')).join(','));
  }
  return rows.join(',\n');
}
const store = join(out, 'store');
mkdirSync(store, { mode: 0o700 });
writeFileSync(join(store, 'store.sqlite'), database, { flag: 'wx', mode: 0o600 });
const grantInput = variant === 'malformed-grant' ? Buffer.from('{') : variant === 'narrow-grant' ? Buffer.from(narrow.grant_utf8) : grant;
writeFileSync(join(store, 'grant.json'), grantInput, { flag: 'wx', mode: 0o600 });
writeFileSync(join(out, 'expected.stdout'), expected);
writeFileSync(join(out, 'request.stdin'), request);
writeFileSync(join(out, 'closed-program.cjs'), bootstrap);
const include = join(out, 'include');
mkdirSync(include);
let header = '#pragma once\ninline constexpr unsigned char healthmd_snapshot_bootstrap[]={\n' +
  byteArray(Buffer.from(bootstrap)) + '\n};\n';
for (const [name, value] of Object.entries({
  healthmd_snapshot_request: request,
  healthmd_snapshot_full_grant: grant, healthmd_snapshot_database_path: Buffer.from(join(store, 'store.sqlite')),
  healthmd_snapshot_grant_path: Buffer.from(join(store, 'grant.json')),
  healthmd_snapshot_audit_path: Buffer.from(join(out, 'native-audit.json')),
})) header += 'inline constexpr char ' + name + '[]=\n' + literal(value) + ';\n';
header += 'inline constexpr bool healthmd_snapshot_caller_allowed=' + (variant !== 'denied') + ';\n';
writeFileSync(join(include, 'native-readonly-catalog-bundle.h'), header);
writeFileSync(join(out, 'bundle-receipt.json'), JSON.stringify({
  case_id: caseId, variant, archive_sha256: sha(readFileSync(archive)), installed_entry: entry,
  source: 'actual installed package export; native immutable memory projection only', product_version: version,
  module_ids: [...modules.keys()], bootstrap_sha256: sha(Buffer.from(bootstrap)), header_sha256: sha(Buffer.from(header)),
  consumer_sha256: sha(Buffer.from(consumerRaw)), database_sha256: sha(database), grant_input_sha256: sha(grantInput),
  full_grant_sha256: sha(grant), request_sha256: sha(request), expected_stdout_sha256: sha(expected),
  expected_kind: caseId === 'ingest-one' ? 'actual native terminal recapture f67be59bab97865afd46fb28b4c5ce5892fbc9965397b42029b421a145027072; bytes also equal historical prefix' : 'entire original full-grant native transcript',
  commands, npm_cli_sha256: sha(readFileSync(npmCli)),
}, null, 2) + '\n');
