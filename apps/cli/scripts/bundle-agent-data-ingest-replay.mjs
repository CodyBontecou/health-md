// Compile the installed preview closure for a private, fixed SQLite ingest profile.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const [outputArg, databaseArg, manifestArg, uploadArg, profile] = process.argv.slice(2);
if (process.argv.length < 6 || process.argv.length > 7 || (profile !== undefined && !['--fresh', '--fresh-malformed', '--fresh-checksum-rejection'].includes(profile))) {
  throw Error('Expected owned output, owned database, frozen manifest, frozen upload and optional private ingest profile');
}
const malformed = profile === '--fresh-malformed';
const checksumRejection = profile === '--fresh-checksum-rejection';
const fresh = malformed || checksumRejection || profile === '--fresh';
const [output, database, manifestPath, uploadPath] = [outputArg, databaseArg, manifestArg, uploadArg].map(value => resolve(value));
const ownership = resolve(repository, '.pi/rn-migration') + sep;
if (![output, database, manifestPath, uploadPath].every(path => path.startsWith(ownership)) ||
    database !== join(output, 'store', 'store.sqlite')) throw Error('Private synthetic inputs only');

const manifest = readFileSync(manifestPath);
const upload = readFileSync(uploadPath);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const expectedManifest = malformed || checksumRejection ? '630c3e7315df312c506fadabb864d6a33aec133e2afc4ddc146813c65f588f5d'
  : '3b6f070e3d3ba06ea5719c682f1b4a2860971bb6f7fba79ebf9d62e9350d0c4b';
const expectedUpload = checksumRejection ? 'a4d2321070d091aad57baadd30b105185605c0fba4fbf118aa69849f58ddfd95'
  : malformed ? 'b80045610cc0ee65895580163f0e8d67fef9777e2f05cb171158fac3ba1dcba1'
  : '5769a86804f5c3b6ade1f3f66025333a0f15bd03f8e4b3095625c3c3b2018bd5';
if (sha(manifest) !== expectedManifest || sha(upload) !== expectedUpload) {
  throw Error('Frozen native ingest input differs');
}

const pkg = join(repository, 'packages/healthmd-typescript');
const packing = join(output, 'installation');
mkdirSync(packing);
function command(executable, args, cwd) {
  const result = spawnSync(executable, args, {
    cwd, encoding: 'utf8', timeout: 120_000, env: { ...process.env, npm_config_cache: join(packing, 'npm-cache') },
  });
  if (result.status !== 0 || result.error) throw Error('Private package installation failed');
  return result.stdout;
}
const packed = JSON.parse(command('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', packing], pkg))[0];
const tarball = join(packing, packed.filename);
const prefix = join(packing, 'installed');
mkdirSync(prefix);
writeFileSync(join(prefix, 'package.json'), '{"private":true,"type":"module"}\n');
command('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tarball], prefix);
const required = createRequire(join(prefix, 'package.json'));
const existing = required.resolve('@healthmd/typescript-preview/desktop/agent-data-catalog-conformance');
const installed = resolve(existing, '../..');
cpSync(installed, join(packing, 'input'), { recursive: true });
writeFileSync(join(packing, 'package.json'), '{"type":"commonjs"}\n');
writeFileSync(join(packing, 'tsconfig.json'), JSON.stringify({
  compilerOptions: {
    target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', allowJs: true,
    checkJs: false, declaration: false, rootDir: 'input', outDir: 'commonjs', skipLibCheck: true,
  },
  include: ['input/**/*.js'],
}));
command(join(pkg, 'node_modules/.bin/tsc'), ['-p', join(packing, 'tsconfig.json')], packing);

const compiled = join(packing, 'commonjs');
const modules = new Map();
const active = new Set();
function visit(id) {
  if (modules.has(id)) return;
  if (active.has(id)) throw Error('Closed module cycle');
  active.add(id);
  const file = resolve(compiled, id);
  if (!file.startsWith(compiled + sep) || !id.endsWith('.js')) throw Error('Module outside closure');
  const source = readFileSync(file, 'utf8');
  if (/\bimport\s*(?:\(|[{'"*])|\bimport\.meta|\beval\s*\(|\bnew\s+Function\b/.test(source)) {
    throw Error('Dynamic or uncompiled code forbidden');
  }
  const cases = new Map();
  for (const match of source.matchAll(/\brequire\("([^"\n]+)"\)/g)) {
    const name = match[1];
    if (!name.startsWith('.')) throw Error('External loader forbidden');
    const target = relative(compiled, resolve(file, '..', name)).split(sep).join('/');
    cases.set(name, target);
    visit(target);
  }
  const dependencies = [...cases].map(([name, id]) => `case ${JSON.stringify(name)}:return modules[${JSON.stringify(id)}];`).join('\n');
  active.delete(id);
  modules.set(id, `modules[${JSON.stringify(id)}]=(()=>{const exports=Object.create(null);function require(name){switch(name){${dependencies}default:throw Error("closed module unavailable");}}\n${source}\nreturn Object.freeze(exports);})();\n`);
}
visit(fresh && !checksumRejection ? 'operations/agent-data-ingest-fresh.js' : 'operations/agent-data-ingest-replay.js');
visit('desktop/json.js');

const operation = checksumRejection ? `
  const native = globalThis.__healthmdIngestFresh;
  if (Object.keys(native).join(",") !== "open,readManifest,readArtifactByteCount,hashArtifact")
    throw Error("private checksum rejection capability mismatch");
  native.open();
  const receipt = await modules["operations/agent-data-ingest-replay.js"].rejectCompleteAgentDataChecksum({
    readManifest: () => native.readManifest(),
    readArtifactByteCount: () => native.readArtifactByteCount(),
    hashArtifact: () => native.hashArtifact(),
    yieldToHost: () => new Promise(resolve => setImmediate(resolve)),
  });` : fresh ? `
  const native = globalThis.__healthmdIngestFresh;
  native.open();
  const receipt = await modules["operations/agent-data-ingest-fresh.js"].${malformed
    ? 'ingestFreshCompleteAppleV8MalformedUpload' : 'ingestFreshCompleteAppleV8Upload'}({
    readManifest: () => native.readManifest(),
    readArtifactByteCount: () => native.readArtifactByteCount(),
    hashArtifact: () => native.hashArtifact(),
    readVerifiedArtifact: input => native.readVerifiedArtifact(input.ownerDate, input.byteCountDecimal, input.sha256),
    hashIndexInput: bytes => native.hashIndexInput(bytes),
    promoteCompleteFresh: (input, index) => native.promoteCompleteFresh(
      input.ownerDate, input.byteCountDecimal, input.sha256, JSON.stringify(index)),
    yieldToHost: () => new Promise(resolve => setImmediate(resolve)),
  });` : `
  const native = globalThis.__healthmdIngestReplay;
  native.open();
  const receipt = await modules["operations/agent-data-ingest-replay.js"].replayCompleteAgentDataUpload({
    readManifest: () => native.readManifest(),
    readArtifactByteCount: () => native.readArtifactByteCount(),
    hashArtifact: () => native.hashArtifact(),
    promoteCompleteReplay: input => native.promoteCompleteReplay(input.ownerDate, input.byteCountDecimal, input.sha256),
    yieldToHost: () => new Promise(resolve => setImmediate(resolve)),
  });`;
const bootstrap = '"use strict";\nconst modules=Object.create(null);\n' + [...modules.values()].join('') + `
void (async () => {
  if (process.versions.node !== "26.13.0" ||
      JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["--json","data","ingest"]))
    throw Error("private ingest invocation required");${operation}
  modules["desktop/json.js"].writeDesktopJson(receipt, { stdout: process.stdout, stderr: process.stderr });
})().catch(() => {
  process.stderr.write("healthmd: synthetic ingest ${fresh ? "fresh" : "replay"} unavailable\\n");
  process.exitCode=1;
});
`;
function cppString(value) {
  const bytes = Buffer.from(value);
  const lines = [];
  for (let i = 0; i < bytes.length; i += 128) {
    const line = [...bytes.subarray(i, i + 128)].map(byte => '\\x' + byte.toString(16).padStart(2, '0')).join('');
    lines.push('"' + line + '"');
  }
  return lines.join('\n');
}
const cppBytes = bytes => '{' + [...bytes].map(byte => '0x' + byte.toString(16).padStart(2, '0')).join(',') + '}';
const includes = join(output, 'include');
mkdirSync(includes);
writeFileSync(join(output, 'installed-bootstrap.cjs'), bootstrap);
writeFileSync(join(includes, 'agent-data-catalog-bundle.h'), `#pragma once
inline constexpr char healthmd_agent_data_database_path[] = "";
inline constexpr char healthmd_agent_data_grant_path[] = "";
inline constexpr char healthmd_agent_data_bootstrap[] =
${cppString(bootstrap)};
`);
const prefixName = fresh ? 'healthmd_ingest_fresh' : 'healthmd_ingest_replay';
writeFileSync(join(includes, fresh ? 'agent-data-ingest-fresh-config.h' : 'agent-data-ingest-replay-config.h'), `#pragma once
inline constexpr char ${prefixName}_database_path[] =
${cppString(database)};
inline constexpr unsigned char ${prefixName}_manifest[] = ${cppBytes(manifest)};
inline constexpr unsigned char ${prefixName}_upload[] = ${cppBytes(upload)};
${fresh ? `inline constexpr bool healthmd_ingest_fresh_malformed = ${malformed};
inline constexpr bool healthmd_ingest_fresh_checksum_rejection = ${checksumRejection};` : ''}
`);
writeFileSync(join(output, 'bundle-receipt.json'), JSON.stringify({
  tarball: packed.filename, tarballSha256: sha(readFileSync(tarball)), bootstrapSha256: sha(bootstrap),
  manifestSha256: sha(manifest), uploadSha256: sha(upload), modules: [...modules.keys()],
}, null, 2) + '\n');
