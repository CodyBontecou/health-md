// Source-adapted from the qualified private ingest bundler: installed tarball,
// local CommonJS transcode, static dependency closure, no runtime module loader.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const own = resolve(repository, '.pi/rn-migration');
const [packageArg, outputArg, compilerArg, profile] = process.argv.slice(2);
const hostedResume = profile === "--hosted-resume";
const resumeRouter = profile === "--resume-refusal" || hostedResume;
const expiryRouter = profile === "--expiry";
const router = resumeRouter || expiryRouter;
const hostedStatus = profile === "--hosted-status";
if (!packageArg || !outputArg || !compilerArg || (profile !== undefined && !router && !hostedStatus) || process.argv.length !== (profile === undefined ? 5 : 6)) throw Error('Private qualifier arguments required');
const pkg = resolve(packageArg), output = resolve(outputArg), compiler = resolve(compilerArg);
if (![pkg, output].every(path => path.startsWith(own + sep))) throw Error('Only task-owned paths');
const sha = value => createHash('sha256').update(value).digest('hex');
mkdirSync(output, { mode: 0o700 });
const packing = join(output, 'installation');
mkdirSync(packing, { mode: 0o700 });
function command(binary, args, cwd) {
  const result = spawnSync(binary, args, {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, npm_config_cache: join(own, 'npm-cache') },
  });
  writeFileSync(join(output, 'bundle-command-' + command.id++ + '.json'), JSON.stringify({
    binary,
    args,
    cwd,
    exit: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    error: result.error?.message,
  }, null, 2) + '\n');
  if (result.status !== 0 || result.error) throw Error('Retained private package command failure');
  return result.stdout;
}
command.id = 0;
const packed = JSON.parse(command('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', packing], pkg))[0];
const tarball = join(packing, packed.filename);
const prefix = join(packing, 'installed');
mkdirSync(prefix, { mode: 0o700 });
writeFileSync(join(prefix, 'package.json'), '{"private":true,"type":"module"}\n');
command('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tarball], prefix);
const req = createRequire(join(prefix, 'package.json'));
const exported = req.resolve('@healthmd/typescript-preview/desktop/host');
const dist = dirname(dirname(exported));
const installedOperation = join(dist, expiryRouter || hostedResume
  ? 'desktop/legacy-failed-job-resume.js'
  : 'desktop/legacy-failed-job-status.js');
const installedOperationSha256 = sha(readFileSync(installedOperation));
cpSync(dist, join(packing, 'input'), { recursive: true });
writeFileSync(join(packing, 'package.json'), '{"type":"commonjs"}\n');
writeFileSync(join(packing, 'tsconfig.json'), JSON.stringify({
  compilerOptions: {
    target: 'ES2022',
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    allowJs: true,
    checkJs: false,
    declaration: false,
    rootDir: 'input',
    outDir: 'commonjs',
    skipLibCheck: true,
  },
  include: ['input/**/*.js'],
}));
command(process.execPath, [compiler, '-p', join(packing, 'tsconfig.json')], packing);
const compiled = join(packing, 'commonjs'),
  modules = new Map(),
  active = new Set();
function visit(id) {
  if (modules.has(id)) return;
  if (active.has(id)) throw Error('Closed module cycle');
  active.add(id);
  const file = resolve(compiled, id);
  if (!file.startsWith(compiled + sep) || !id.endsWith('.js')) throw Error('Module outside installed closure');
  const source = readFileSync(file, 'utf8');
  if (/\bimport\s*(?:\(|[{'"*])|\bimport\.meta|\beval\s*\(|\bnew\s+Function\b/.test(source)) throw Error('Dynamic source forbidden');
  const cases = new Map();
  for (const match of source.matchAll(/\brequire\("([^"\n]+)"\)/g)) {
    const name = match[1];
    if (!name.startsWith('.')) throw Error('External loader forbidden');
    const target = relative(compiled, resolve(file, '..', name)).split(sep).join('/');
    cases.set(name, target);
    visit(target);
  }
  const dependencies = [...cases].map(([name, target]) => `case ${JSON.stringify(name)}:return modules[${JSON.stringify(target)}];`).join('\n');
  active.delete(id);
  modules.set(id, `modules[${JSON.stringify(id)}]=(()=>{const exports=Object.create(null);function require(name){switch(name){${dependencies}default:throw Error("closed module unavailable");}}\n${source}\nreturn Object.freeze(exports);})();\n`);
}
if (hostedStatus || hostedResume) visit('desktop/closed-host.js');
else if (!expiryRouter) visit('desktop/legacy-failed-job-status.js');
if (router && !hostedResume) visit('desktop/legacy-failed-job-resume.js');
const routerBootstrap = router ? `
void(async()=>{
 if(process.versions.node!=="26.13.0")throw Error("private runtime required");
 const args=JSON.stringify(process.argv.slice(2));
 const native=globalThis.__healthmdLegacyFailedJobStatus;
 let result;
 if(args===JSON.stringify(["--json","status","--job","22222222-2222-4222-8222-222222222222"])){
   ${expiryRouter ? `result=await modules["desktop/legacy-failed-job-resume.js"].reportMissingV1JobAfterExpiry(Object.freeze({
     loadMissingV1JobStatus:()=>native.loadMissingV1JobStatus(),
   }));
   if(result.exitCode!==1)throw Error("private status output");` : `result=await modules["desktop/legacy-failed-job-status.js"].readFailedV1JobStatus(Object.freeze({
     loadFailedV1JobStatus:()=>native.loadFailedV1JobStatus(),
   }));
   if(result.exitCode!==0)throw Error("private status output");`}
 }else if(args===JSON.stringify(["--json","resume","22222222-2222-4222-8222-222222222222"])){
   ${expiryRouter ? `result=await modules["desktop/legacy-failed-job-resume.js"].refuseExpiredV1JobResume(Object.freeze({
     refuseExpiredV1JobResume:()=>native.refuseExpiredV1JobResume(),
   }));` : `result=await modules["desktop/legacy-failed-job-resume.js"].refuseFailedV1JobResume(Object.freeze({
     refuseFailedV1JobResume:()=>native.refuseFailedV1JobResume(),
   }));`}
   if(result.exitCode!==1)throw Error("private refusal output");
 }else throw Error("private invocation required");
 if(result.stderr!=="")throw Error("private stderr output");
 process.stdout.write(result.stdout);process.exitCode=result.exitCode;
})().catch(()=>{process.stderr.write("healthmd: private failed job status unavailable\\n");process.exitCode=1;});
` : null;
const statusBootstrap = '"use strict";\nconst modules=Object.create(null);\n' + [...modules.values()].join('') + `
void(async()=>{
 if(process.versions.node!=="26.13.0"||JSON.stringify(process.argv.slice(2))!==JSON.stringify(["--json","status","--job","22222222-2222-4222-8222-222222222222"]))throw Error("private invocation required");
 const result=await modules["desktop/legacy-failed-job-status.js"].readFailedV1JobStatus(globalThis.__healthmdLegacyFailedJobStatus);
 if(result.stderr!==""||result.exitCode!==0)throw Error("private output contract");
 process.stdout.write(result.stdout);
})().catch(()=>{process.stderr.write("healthmd: private failed job status unavailable\\n");process.exitCode=1;});
`;
const hostedBootstrap = `
void(async()=>{
 if(process.versions.node!=="26.13.0")throw Error("private runtime required");
 const native=globalThis.__healthmdLegacyFailedJobStatus;
 const binding=Object.freeze({
   role:"private_failed_v1_job_status",
   jobId:"22222222-2222-4222-8222-222222222222",
   loadFailedV1JobStatus:()=>native.loadFailedV1JobStatus(),
 });
 process.exitCode=await modules["desktop/closed-host.js"].runClosedDesktopCli(process.argv.slice(2),
   {stdout:process.stdout,stderr:process.stderr},Object.freeze({
     failedV1JobStatus:binding,
     ${hostedResume ? `failedV1JobResume:Object.freeze({
       role:"private_failed_v1_job_resume",
       jobId:"22222222-2222-4222-8222-222222222222",
       refuseFailedV1JobResume:()=>native.refuseFailedV1JobResume(),
     }),` : ""}
   }));
})().catch(()=>{process.stderr.write("healthmd: private failed job status unavailable\\n");process.exitCode=1;});
`;
const program = '"use strict";\nconst modules=Object.create(null);\n' + [...modules.values()].join('');
const bootstrap=hostedStatus || hostedResume ? program+hostedBootstrap : router ? program+routerBootstrap : statusBootstrap;
function cppString(value) {
  const bytes = Buffer.from(value), lines = [];
  for (let at = 0; at < bytes.length; at += 128)
    lines.push('"' + [...bytes.subarray(at, at + 128)]
      .map(x => '\\x' + x.toString(16).padStart(2, '0')).join('') + '"');
  return lines.join('\n');
}
const includes = join(output, 'include');
mkdirSync(includes);
writeFileSync(join(output, 'installed-bootstrap.cjs'), bootstrap);
writeFileSync(join(includes, 'legacy-failed-job-bundle.h'), '#pragma once\ninline constexpr char healthmd_legacy_failed_status_bootstrap[]=\n'+cppString(bootstrap)+';\ninline constexpr char healthmd_legacy_failed_status_host_proof[]=\n'+cppString(join(output,'host-proof.json'))+';\n');
writeFileSync(join(output, 'bundle-receipt.json'), JSON.stringify({
  scope: 'Local installed Node26.13 ABI prototype only; not production signing',
  privateResumeRouter: resumeRouter,
  ...(hostedStatus ? { privateHostedStatus: true } : {}),
  ...(hostedResume ? { privateHostedResume: true } : {}),
  ...(expiryRouter ? { privateExpiryRouter: true } : {}),
  tarball,
  tarballSha256: sha(readFileSync(tarball)),
  installedOperation,
  installedOperationSha256,
  bootstrapSha256: sha(bootstrap),
  modules: [...modules.keys()],
}, null, 2)+'\n');
