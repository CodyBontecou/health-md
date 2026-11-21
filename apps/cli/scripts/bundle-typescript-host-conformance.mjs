import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { nativeFixtureHeader } from './typescript-native-fixture.mjs';
// Compile a fixed source closure and synthetic fixture; never load user code.
const repository = fileURLToPath(new URL('../../../', import.meta.url));
if(process.argv.length<3||process.argv.length>6)throw Error('Usage: node bundle-typescript-host-conformance.mjs <owned-output> [fixed-case] [typed|raw|raw-failure] [fixed-identity-case]');
const mode=process.argv[4]??'typed';
if(mode!=='typed'&&mode!=='raw'&&mode!=='raw-failure')throw Error('Unknown synthetic fixture mode');
const out=resolve(process.argv[2]);
const build=out;mkdirSync(build,{recursive:true});
const pkg = join(repository, 'packages/healthmd-typescript');
cpSync(join(pkg,'src'),join(build,'src'),{recursive:true});
writeFileSync(join(build,'package.json'), '{"type":"commonjs"}\n');
const config=JSON.parse(readFileSync(join(pkg,'tsconfig.json'),'utf8'));
config.compilerOptions.declaration=false;config.compilerOptions.outDir='commonjs';
writeFileSync(join(build,'tsconfig.json'),JSON.stringify(config));
const compiled=spawnSync(join(pkg,'node_modules/.bin/tsc'),['-p',join(build,'tsconfig.json')],{encoding:'utf8'});
writeFileSync(join(build,'compiler.log'),compiled.stdout+compiled.stderr);
if(compiled.status!==0||compiled.error)throw Error('closed host CommonJS compile failed');
const root=join(build,'commonjs');const modules=new Map(),active=new Set();
function visit(id){
 if(modules.has(id))return;if(active.has(id))throw Error('closed module cycle');active.add(id);
 const file=resolve(root,id);if(!file.startsWith(root+sep)||!id.endsWith('.js'))throw Error('module outside closure');
 const source=readFileSync(file,'utf8'),dependencies=new Map();
 for(const match of source.matchAll(/\brequire\("([^"\n]+)"\)/g)){
  if(!match[1].startsWith('.'))throw Error('external loader forbidden');
  const target=relative(root,resolve(file,'..',match[1])).split(sep).join('/');dependencies.set(match[1],target);visit(target);
 }
 if(/\bimport\s*\(|\bimport\.meta|\beval\s*\(|\bnew\s+Function\b/.test(source))throw Error('dynamic code forbidden');
 const cases=[...dependencies].map(([name,target])=>`case ${JSON.stringify(name)}:return modules[${JSON.stringify(target)}];`).join('\n');
 active.delete(id);modules.set(id,`modules[${JSON.stringify(id)}]=(()=>{const exports=Object.create(null);function require(name){switch(name){${cases}default:throw Error("closed module unavailable");}}\n${source}\nreturn Object.freeze(exports);})();\n`);
}
visit('desktop/closed-host.js');
const bootstrap='"use strict";\nif(process.versions.node!=="26.13.0")throw Error("closed runtime unavailable");\nconst modules=Object.create(null);\n'+[...modules.values()].join('')+`
const native=process._linkedBinding("healthmd_metadata_conformance_v1");
const presentation=modules["desktop/internal/structured-presentation.js"].presentationForEnvironment(process.env,process.stdout.isTTY===true);
void modules["desktop/closed-host.js"].runClosedDesktopCli(process.argv.slice(2),{stdout:process.stdout,stderr:process.stderr,presentation},
 ${mode!=='typed'?'{unorderedPairedSources:{async loadOwnerBoundUnorderedSources(){return JSON.parse(native.snapshot());}}}':'{pairedSources:{async loadOwnerBoundSources(){return JSON.parse(native.snapshot());}}}'})
 .then(code=>{process.exitCode=code;});
`;
writeFileSync(join(build,'closed-program.cjs'),bootstrap);
const fixturePath=join(pkg,'tests/fixtures/desktop-direct-devices-rust-v1.json');const bytes=readFileSync(fixturePath);
if(createHash('sha256').update(bytes).digest('hex')!=='95b432b1941e7ea2f12f079abdf5afc8ac28fce8ac7814976dbaa46c548db895')throw Error('immutable fixture changed');
const sample=JSON.parse(bytes).cases.find(c=>c.case_id===(mode!=='typed'?'mixed-platforms':process.argv[3]??'mixed-platforms'));
if(sample?.native_reply?.status!=='success')throw Error('Only immutable successful typed native fixture cases are supported');
function literal(bytes){const lines=[];for(let i=0;i<bytes.length;i+=128)lines.push('"'+[...bytes.subarray(i,i+128)].map(b=>'\\x'+b.toString(16).padStart(2,'0')).join('')+'"');return lines.join('\n');}
const include=join(build,'include');mkdirSync(include,{recursive:true});
const proof=join(build,'native-proof.json');
let rawFactory='',rawFixtureSha=null,selectedCase=sample.case_id;
if(mode!=='typed'){
 const multi=process.argv[3]?.startsWith('multi-')===true;
 const rawBytes=readFileSync(join(repository,'apps/cli/tests/typescript-host/codec/fixtures/',multi?'native-raw-multi-source-cli-v1.json':'native-raw-trust-rust-v2.json'));
 rawFixtureSha=createHash('sha256').update(rawBytes).digest('hex');
 if(rawFixtureSha!==(multi?'4aaf3710c727889723e08e97cc6c27bf3664c44ecac0f04d52dedd6e437c9046':'ac4d43c30308dc756f54901e48344ab68b8b670e858f8d8f288a2f4927298fe7'))throw Error('Immutable raw native fixture changed');
 const rawCase=JSON.parse(rawBytes).cases.find(c=>c.case_id===process.argv[3]);
 if(!rawCase)throw Error('Unknown fixed raw fixture');
 selectedCase=rawCase.case_id;
 const raw=rawCase.raw_input_utf8;
 if(raw!==null&&typeof raw!=='string')throw Error('Invalid fixed raw fixture');
 const value=raw===null?'std::nullopt':'std::vector<std::uint8_t>{'+[...Buffer.from(raw,'utf8')].map(b=>'0x'+b.toString(16).padStart(2,'0')).join(',')+'}';
 rawFactory='namespace healthmd_proof { inline bool fixedRawGetFails(){return '+(mode==='raw-failure'?'true':'false')+';} inline std::optional<std::vector<std::uint8_t>> fixedRawRecord(){return '+value+';} }\n';
}
let identityFixtureSha=null;
const identityCase=process.argv[5]??null;
const identityDirectory=join(build,'identity-fixture');
if(identityCase!==null){
 if(mode!=='raw')throw Error('Existing identity fixtures require raw metadata mode');
 const bytes=readFileSync(join(repository,'apps/cli/tests/typescript-host/codec/fixtures/native-identity-rust-v1.json'));
 identityFixtureSha=createHash('sha256').update(bytes).digest('hex');
 if(identityFixtureSha!=='5fec21b582fc5d8c7819463784610f9644ad8d7028685ff979f15406e062dd0a')throw Error('Immutable identity fixture changed');
 const row=JSON.parse(bytes).cases.find(c=>c.case_id===identityCase);
 if(!row||typeof row.raw_input_hex!=='string'||!/^(?:[0-9a-f]{2})*$/.test(row.raw_input_hex))throw Error('Unknown fixed identity fixture');
 mkdirSync(identityDirectory,{mode:0o700});
 writeFileSync(join(identityDirectory,'identity.json'),Buffer.from(row.raw_input_hex,'hex'),{flag:'wx',mode:0o600});
}
const header='#pragma once\n#include <cstddef>\n#include <optional>\n'+nativeFixtureHeader(sample)+rawFactory+'\nnamespace healthmd_proof {\ninline constexpr char kBundle[]=\n'+literal(Buffer.from(bootstrap))+';\ninline constexpr std::size_t kBundleSize=sizeof(kBundle)-1;\ninline constexpr const char* kProofFile=\n'+literal(Buffer.from(proof))+';\ninline constexpr const char* kHelperProofFile=\n'+literal(Buffer.from(join(build,'native-helper-proof.json')))+';\ninline constexpr const char* kIdentityDirectory=\n'+literal(Buffer.from(identityDirectory))+';\n}\n';
writeFileSync(join(include,'proof-assets.h'),header);
const sha=value=>createHash('sha256').update(value).digest('hex');
writeFileSync(join(out,'bundle-receipt.json'),JSON.stringify({source:'actual TypeScript desktop host static closure, no external module loader',module_ids:[...modules.keys()],program_bytes:Buffer.byteLength(bootstrap),program_sha256:sha(bootstrap),header_sha256:sha(header),fixture_sha256:sha(bytes),case_id:selectedCase,mode,identity_case:identityCase,identity_fixture_sha256:identityFixtureSha,raw_fixture_sha256:rawFixtureSha,expected_stdout_sha256:mode==='typed'?sha(sample.stdout_utf8):null,proof_path:proof,compiler_command:[join(pkg,'node_modules/.bin/tsc'),'-p',join(build,'tsconfig.json')]},null,2)+'\n');
console.log('Prepared closed program and fixed native metadata header:',Buffer.byteLength(bootstrap),'bytes');
