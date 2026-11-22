// Private Agent Data proof: compile only an installed package closure.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const repository = fileURLToPath(new URL('../../../', import.meta.url));
if (process.argv.length < 4 || process.argv.length > 6) throw Error('Usage: bundle-agent-data-catalog-conformance.mjs <new-owned-output> <fixed-case> [private-profile] [fixed-record-failure]');
const out = resolve(process.argv[2]), caseId = process.argv[3], operation = process.argv[4] ?? 'catalog';
const failureCase = process.argv[5] ?? null;
if (failureCase !== null && (operation !== 'records' || caseId !== 'steps-only' || !['payload-byte-flip', 'indexed-byte-count-plus-one', 'missing-json-pointer'].includes(failureCase))) throw Error('Unknown fixed records failure');
const corpora = {
 'eof-active': ['agent-data-eof-active-rust-v1.json', '9ec78d7e595219007773fc642a127c5abcb2c063bf04a2df3a95675599269f97'],
 'active-cancel': ['agent-data-active-cancellation-rust-v1.json', '6dea4ee3312951ce2df150390d9966687be41ae04d02913162a4aec8521209af'],
 'ui-resources': ['ui-negotiation-rust-v1.json', 'dbc7e0f7dd9ef6cb4b843f2da14cde1fdf1b4d4e4e1e5759fd39834eb8fb4aba'],
 'stdio-boundaries': ['stdio-boundaries-rust-v1.json', 'e8fc6922b18a4f532ab53466d3ceecf51f81eb95b5a483d5a8446b934317017d'],
 'stdio-eof': ['stdio-eof-rust-v1.json', 'a088dff392ca741b0b529f5c2cd5c707396cab37a270825cadf39772b5e4e0d9'],
 'configured-stdio-entry': ['configured-stdio-five-tool-rust-v1.json', '128be869429bc0fe4ad340902fe68acc52698ee50bf6ff0af7f9674736ecaf71'],
 'configured-stdio-overflow': ['configured-stdio-overflow-rust-v1.json', 'adbc3cf6f5b32dc50c41196eea1d6d1d0091105048e6db6c9800c18081ac646e'],
 'five-tool': ['five-tool-session-rust-v1.json', '44bf96155ad35c1b3c18c0493f62c8251e34e79e8c46ccc97a125834012be619'],
 'shared-reads': ['shared-reads-rust-v1.json', '29431d479fb45cdab5df3622ed7b0f16a9da7e2150970893718e864ae6ef4387'],
 'shared-records': ['shared-records-rust-v1.json', 'e719e441dcc133a7aa8ae2cb3920cb60f6cb088b851c76a352f2a5402bf58a9f'],
 'metadata-session-normal': ['metadata-session-rust-v1.json', 'aca91a7ae495bc00eab0ab5a9a93436e16063f8affa588a4a6153c91c7d68b52'],
 'metadata-session-rpc-ids': ['metadata-session-rpc-ids-rust-v1.json', '29e92c9308cc7eca0f113ca7e6063c82e6c1bc1731d095725687e9032ae97c04'],
 'metadata-session': ['metadata-session-rust-v1.json', 'aca91a7ae495bc00eab0ab5a9a93436e16063f8affa588a4a6153c91c7d68b52'],
 'artifacts-all-pages': ['artifacts-all-pages-rust-v1.json', '335587c554ab2ffd9b8bf09c944853f48a551da8a660d9a3e8f70c74dfd642a8'],
 'record-read-all-pages': ['record-read-all-pages-rust-v1.json', '4f3b47792358279e1099a132c6cf817f7859ef70807c5024293f7da4c32b357a'],
 'records-all-pages': ['records-all-pages-rust-v1.json', '2ead6a6a0a63d0ebf46ba4022fc6b53c1d33a2a344e83825bb23a6502918d2e2'],
 'catalog-all-pages': ['catalog-all-pages-rust-v1.json', '03715f5990789df3eafbaef1f4766ab624e0c028009e2f8511d5da94c43352a0'],
 'artifact-read-cursor': ['artifact-read-cursor-rust-v1.json', 'c662ccc70c067ba74a9e0384591305ba915cd820e225e06d596cdf8f73def21d'],
 'artifacts-cursor': ['artifacts-cursor-rust-v1.json', '7b544a33757d5f0b21a07f7820ca235cbbf2c6debd57bfed516f91698310ffda'],
 'record-read-cursor': ['record-read-cursor-rust-v1.json', '9c68e9c91572b4627ce59e2a9039926668bca50c3241728a9300a57f2c2e2c86'],
 'records-cursor': ['records-cursor-rust-v1.json', 'f076dd1a9aef3815525a43e74a2c25196fcafc537d6ca7b4e82c283d3a1d593f'],
 'catalog-cursor-boundaries': ['catalog-cursor-boundaries-rust-v1.json', 'd8a3fa9fde5f711577bc285de195f702197b1bea2488dcf0f1d580574dd4b376'],
 'catalog-cursor-normal': ['catalog-cursor-rust-v1.json', '4af163f264d609beb703c9b432e08e61a7d93cf57f6d537be456ae57ff66996c'],
 'catalog-cursor-controls': ['catalog-cursor-controls-rust-v1.json', 'c443571f9aff6a14d43347da13fd7009f3792e45eca930bd5fc673e70aa62f3a'],
 'catalog-cursor': ['catalog-cursor-rust-v1.json', '4af163f264d609beb703c9b432e08e61a7d93cf57f6d537be456ae57ff66996c'],
 catalog: ['catalog-rust-v1.json', '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac'],
 records: ['records-rust-v1.json', '12ad67d6b81df5dc4273058fd6a799bf8f87c92ca087d077fefefe21085f02c8'],
 'records-expansion': ['records-expansion-rust-v1.json', 'ec30587537376dbe4d31c06170c704796feeaf6b287193659acf7b3d1b36ef85'],
 'records-edges': ['records-ndjson-edges-rust-v1.json', '8a552b7743e3a4e3f1b6d5b09496360a2eec717687023bb42a9c7512d8a9527d'],
 'artifacts': ['artifacts-rust-v1.json', 'ce0d55b08a9a9ba37fb9269519164e79386d994380dc981e1e8524c0f5e95ef9'],
 'artifacts-bulk': ['artifacts-bulk-read-rust-v1.json', '701768a79a24ec7c064d256c1c0f7f8f8759ff3478836b4fa674771ac4a6d328'],
 'artifacts-boundaries': ['artifact-boundaries-rust-v1.json', '40bb26e3d463238918c52445584ab378d035877b836729984d056a5686bd926c'],
 'artifacts-metadata': ['artifact-metadata-rust-v1.json', '353842108e1acb39ef4519a62364e3c95e16e9ad19ba8c56fcbab20efe2da87f'],
 'record-read-probe': ['record-read-rust-v1.json', '3ba3e414dc8726ec7e2cbd9bdb45082eda318a1cbec440704c3bd1485e758cd8'],
 'record-read-archive': ['record-read-archive-rust-v1.json', 'cb40e46113e01a2f298b86da55acabedd9900f192eada1e2f764dbb8d4b64a6e'],
 'record-read': ['record-read-rust-v1.json', '3ba3e414dc8726ec7e2cbd9bdb45082eda318a1cbec440704c3bd1485e758cd8'],
 'record-read-boundaries': ['record-read-boundaries-rust-v1.json', '906d44e996c30ea0fb5a8201382f314eca43d83fa99589bf38e6e8608d52c788'],
};
if (!Object.hasOwn(corpora, operation)) throw Error('Unknown private operation');
const fixtureRoot = join(repository, 'apps/cli/tests/typescript-host/agent-data/fixtures');
const corpusBytes = readFileSync(join(fixtureRoot, corpora[operation][0]));
const digest = value => createHash('sha256').update(value).digest('hex');
if (digest(corpusBytes) !== corpora[operation][1]) throw Error('Immutable corpus changed');
const activeCancel = operation === 'active-cancel';
const eofActive = operation === 'eof-active';
const stdioBoundaries = operation === 'stdio-boundaries';
const stdioControls = operation === 'stdio-eof' || stdioBoundaries;
const uiResources = operation === 'ui-resources';
const pureControlProfile = stdioControls || uiResources;
const configuredOverflow = operation === 'configured-stdio-overflow';
const configuredEntry = operation === 'configured-stdio-entry' || configuredOverflow;
const fiveTool = operation === 'five-tool' || configuredEntry;
const sharedReads = operation === 'shared-reads';
const sharedRecords = operation === 'shared-records';
const metadataRpcIds = operation === 'metadata-session-rpc-ids';
const metadataNormal = operation === 'metadata-session-normal';
const metadataSession = operation === 'metadata-session' || metadataRpcIds || metadataNormal;
const allPages = operation === 'catalog-all-pages';
const recordsAllPages = operation === 'records-all-pages';
const recordReadAllPages = operation === 'record-read-all-pages';
const artifactsAllPages = operation === 'artifacts-all-pages';
const cursorControls = operation === 'catalog-cursor-controls';
const artifactsCursor = operation === 'artifacts-cursor';
const artifactReadCursor = operation === 'artifact-read-cursor';
const recordReadCursor = operation === 'record-read-cursor';
const recordsCursor = operation === 'records-cursor';
const boundaryCursor = operation === 'catalog-cursor-boundaries';
const normalCursor = operation === 'catalog-cursor-normal';
const cursorProfile = operation === 'catalog-cursor' || cursorControls || normalCursor || boundaryCursor || recordsCursor || recordReadCursor || artifactsCursor || artifactReadCursor || allPages || recordsAllPages || recordReadAllPages || artifactsAllPages || metadataSession || sharedRecords || sharedReads || fiveTool || pureControlProfile || activeCancel || eofActive;
const corpus = JSON.parse(corpusBytes);
const row = eofActive ? (caseId === 'eof-after-store-entry' ? corpus.actual : undefined) : activeCancel ? (caseId === 'cancel-before-store-release' ? corpus.actual : undefined) : stdioControls ? corpus.cases.find(c => (stdioBoundaries ? c.id : c.case_id) === caseId) : uiResources ? (caseId === 'agent-data-ui-resources-lifecycle' ? corpus.actual : undefined) : fiveTool ? (caseId === 'all-five-with-discovery' ? corpus.actual : undefined) : sharedReads ? (caseId === 'record-and-artifact-reads' ? corpus.actual : undefined) : sharedRecords ? (caseId === 'catalog-explicit-records' ? corpus.actual : undefined) : metadataSession ? (corpus.case_id === caseId ? corpus.actual : undefined) : artifactsAllPages ? (corpus.case_id === caseId ? corpus.actual : undefined) : recordReadAllPages ? (corpus.case_id === caseId ? corpus.actual : undefined) : recordsAllPages ? (corpus.case_id === caseId ? corpus.actual : undefined) : allPages ? (corpus.case_id === caseId ? corpus.actual : undefined) : artifactReadCursor ? (corpus.case_id === caseId ? corpus.actual : undefined) : artifactsCursor ? (corpus.case_id === caseId ? corpus.actual : undefined) : recordReadCursor ? (corpus.case_id === caseId ? corpus.actual : undefined) : recordsCursor ? (corpus.case_id === caseId ? corpus.actual : undefined) : boundaryCursor ? (caseId === 'catalog-cursor-boundaries-6' ? corpus.actual : undefined) : cursorControls ? (caseId === 'catalog-cursor-controls-44' ? corpus.actual : undefined) : cursorProfile ? (corpus.case_id === caseId ? corpus.actual : undefined) : corpus.cases.find(c => c.case_id === caseId);
if (!row) throw Error('Unknown fixed case');
const payloadReads = caseId === 'empty' || failureCase === 'payload-byte-flip' || failureCase === 'indexed-byte-count-plus-one' ? 0 : 1;
const expansionReads = { 'all-common-full': [3, 7113], 'all-common-empty': [0, 0], 'snapshot-steps-full': [1, 459], 'snapshot-steps-empty': [0, 0], 'all-lossless-full': [4, 8014], 'all-lossless-empty': [0, 0] };
const artifactProfile = operation.startsWith('artifacts');
const artifactRead = operation === 'artifacts-boundaries' || operation === 'artifacts-bulk' && !caseId.startsWith('list-');
const artifactReads = artifactRead && ['read-full-known', 'known-page-2268'].includes(caseId) ? 1 : 0;
const artifactAttempts = artifactReads + (artifactProfile && caseId === 'corrupt-default' ? 1 : 0);
const recordRead = operation.startsWith('record-read');
const recordArchive = operation === 'record-read-archive';
const recordDenied = caseId === 'empty' || caseId === 'steps-only-absent-id' ||
 (recordArchive && caseId !== 'archive-record-full');
const hashExpected = eofActive || pureControlProfile ? 0 : fiveTool ? 7 : sharedReads ? 7 : metadataRpcIds ? 5 : metadataSession || sharedRecords ? 4 : recordReadCursor || recordReadAllPages ? 4 : boundaryCursor ? 3 : cursorControls ? 44 : cursorProfile ? 2 : recordRead && !recordDenied && caseId !== 'steps-only-page-2048' ? 1 : 0;
const hashBytes = recordArchive ? hashExpected * 181 : fiveTool ? 1290 : sharedReads ? 1147 : sharedRecords ? 1524 : metadataRpcIds ? 726 : metadataSession ? 580 : artifactReadCursor ? 458 : recordReadCursor || recordReadAllPages ? 460 : hashExpected * (artifactsCursor || artifactsAllPages ? 146 : recordsCursor || recordsAllPages ? 304 : cursorProfile ? 144 : 5);
const [reads, verifiedBytes] = fiveTool ? [6, 7602] : sharedReads ? [4, 652] : sharedRecords ? [2, 6867] : (recordReadCursor || recordReadAllPages || artifactReadCursor) ? [2, 326] : (recordsCursor || recordsAllPages) ? [3, 7113] : (operation === 'catalog' || cursorProfile) ? [0, 0] : artifactProfile ? [artifactReads, artifactReads * 163] : recordRead ? recordDenied ? [0, 0] : [1, recordArchive ? 6704 : 163] : operation === 'records-edges' ? [1, row.setup.mutation.byte_count] : operation === 'records-expansion' ? expansionReads[caseId] ?? [] : [payloadReads, payloadReads * 163];
const attempts = fiveTool ? 6 : sharedReads ? 4 : sharedRecords ? 2 : recordReadCursor || recordReadAllPages || artifactReadCursor ? 2 : recordsCursor || recordsAllPages ? 3 : (operation === 'catalog' || cursorProfile) ? 0 : artifactProfile ? artifactAttempts : recordRead ? reads : operation === 'records-expansion' || operation === 'records-edges' ? reads : caseId === 'empty' ? 0 : 1;
if (reads === undefined) throw Error('Unknown expansion scenario');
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
visit('desktop/internal/mcp-frames.js');
if (configuredEntry) visit('desktop/closed-host.js');
const version = readFileSync(join(repository, 'apps/cli/Cargo.toml'), 'utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (!version) throw Error('Missing owning product version');
const program = '"use strict";\nif(process.versions.node!=="26.13.0")throw Error("closed runtime unavailable");\nconst modules=Object.create(null);\n' + [...modules.values()].join('');
const ordinary = `
void (async()=>{
 if(JSON.stringify(process.argv.slice(2))!==JSON.stringify(["--json","mcp","serve-data"]))throw Error("private conformance invocation required");
 const native=globalThis.__healthmdAgentDataNative;
${operation === 'record-read-probe' ? `
 const h=native.sha256;
 const rejected=fn=>{let failed=false;try{fn();}catch{failed=true;}if(!failed)throw Error("native hash binding admitted invalid input");};
 rejected(()=>h.update({},new Uint8Array([1])));
 const first=h.create();
 rejected(()=>h.update(Object.freeze({}),new Uint8Array([1])));
 rejected(()=>h.update(first,new Uint16Array([1])));
 rejected(()=>h.update(first,new Uint8Array(65537)));
 rejected(()=>h.update(first,new Uint8Array(new SharedArrayBuffer(1))));
 const detached=new Uint8Array([1]);structuredClone(detached.buffer,{transfer:[detached.buffer]});
 rejected(()=>h.update(first,detached));
 const input=new Uint8Array([97,98,99]);h.update(first,input);input.fill(0);
 if(h.finish(first)!=="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")throw Error("native hash binding vector mismatch");
 rejected(()=>h.finish(first));rejected(()=>h.discard(first));rejected(()=>h.update(first,new Uint8Array()));
 const second=h.create();h.update(second,new Uint8Array());h.discard(second);
 rejected(()=>h.discard(second));rejected(()=>h.update(second,new Uint8Array([1])));
 const failing=h.create();h.update(failing,new Uint8Array([120]));h.failNextFinish();
 rejected(()=>h.finish(failing));rejected(()=>h.discard(failing));
 const probe=native.stats();
 if(probe.hashCreates!==3||probe.hashUpdates!==3||probe.hashFinishes!==1||probe.hashDiscards!==2||probe.hashLive!==0||probe.hashUpdatedBytes!=="4")throw Error("native hash binding lifecycle mismatch");
` : ''}
 const hashBaseline=native.stats();
 const session=await modules["desktop/agent-data-catalog-conformance.js"].${pureControlProfile || fiveTool || sharedReads ? 'openAgentDataSessionConformance' : sharedRecords ? 'openAgentDataRecordsSessionConformance' : metadataSession ? 'openAgentDataMetadataSessionConformance' : artifactsAllPages ? 'openAgentDataArtifactsAllPagesConformance' : recordReadAllPages ? 'openAgentDataRecordReadAllPagesConformance' : recordsAllPages ? 'openAgentDataAllCommonRecordsAllPagesConformance' : allPages ? 'openAgentDataCatalogAllPagesConformance' : artifactReadCursor ? 'openAgentDataArtifactReadCursorConformance' : artifactsCursor ? 'openAgentDataArtifactsCursorConformance' : recordReadCursor ? 'openAgentDataRecordReadCursorConformance' : recordsCursor ? 'openAgentDataAllCommonRecordsCursorConformance' : cursorProfile ? 'openAgentDataCatalogCursorConformance' : artifactProfile ? artifactRead ? 'openAgentDataArtifactReadConformance' : 'openAgentDataArtifactsConformance' : recordRead ? 'openAgentDataRecordReadConformance' : operation !== 'catalog' ? 'openAgentDataRecordsConformance' : 'openAgentDataCatalogConformance'}(native,${cursorProfile ? 'native.sha256,native.cursorMac,' : recordRead ? 'native.sha256,' : ''}${JSON.stringify(version)}${stdioBoundaries ? ', "incumbent"' : ''});
${normalCursor || metadataNormal ? ' let toolCalls=0;' : metadataRpcIds ? ' let rpcControlCalls=0;' : ''}
 const frames=modules["desktop/internal/mcp-frames.js"];
${stdioBoundaries ? ' const decoder=new TextDecoder("utf-8",{ignoreBOM:true});' : ''}
 await frames.${stdioBoundaries ? 'pumpIncumbentAgentDataFrames' : 'pumpAgentDataConformanceFrames'}(process.stdin,async owned=>{
${stdioBoundaries ? `   const text=frames.trimIncumbentStdioText(decoder.decode(owned));
   if(text.length===0)return;
   const frame=Buffer.from(text,"utf8");` : '   const frame=Buffer.from(owned.buffer,owned.byteOffset,owned.byteLength);'}
${normalCursor || metadataNormal ? '   if(JSON.parse(frame.toString("utf8")).method==="tools/call")toolCalls++;' : ''}
${metadataRpcIds ? `   const rpcControlMethod=JSON.parse(frame.toString("utf8")).method;
   if(rpcControlMethod==="tools/call")rpcControlCalls++;
   const rejectedRpcControl=rpcControlMethod==="tools/call"&&[5,7,8].includes(rpcControlCalls);
   const rpcControlBefore=rejectedRpcControl?JSON.stringify(native.stats()):null;` : ''}
${fiveTool ? `   const method=JSON.parse(frame.toString("utf8")).method;
   const control=method==="tools/list"||method==="ping";
   const before=control?JSON.stringify(native.stats()):null;` : ''}
   const reply=await session.handle(frame);
${fiveTool ? '   if(control&&JSON.stringify(native.stats())!==before)throw Error("discovery or ping performed native operation work");' : ''}
${metadataRpcIds ? '   if(rejectedRpcControl&&JSON.stringify(native.stats())!==rpcControlBefore)throw Error("duplicate RPC identifier performed native operation work");' : ''}
   if(reply!==undefined)await new Promise((resolve,reject)=>process.stdout.write(Buffer.concat([reply,Buffer.from("\\n")]),error=>error?reject(error):resolve()));
 });
 if(session.close)await session.close();
 const stats=native.stats();
${pureControlProfile ? `if(stats.cursorCreates!==1||stats.cursorSigns!==0||stats.cursorVerifies!==0||stats.cursorCloses!==1||stats.cursorLive!==0||stats.cursorRandomFills!==1||stats.cursorSignedBytes!=="0"||stats.cursorVerifiedBytes!=="0")throw Error("native stdio control traversal proof failed");` : metadataNormal ? `if((toolCalls!==1&&toolCalls!==4)||stats.cursorCreates!==1||stats.cursorSigns!==(toolCalls===4?2:0)||stats.cursorVerifies!==(toolCalls===4?2:1)||stats.cursorCloses!==1||stats.cursorLive!==0||stats.cursorRandomFills!==1||stats.cursorSignedBytes!==(toolCalls===4?"390":"0")||stats.cursorVerifiedBytes!==(toolCalls===4?"390":"195"))throw Error("native normal metadata traversal proof failed");` : normalCursor ? `if((toolCalls!==1&&toolCalls!==2)||stats.cursorCreates!==1||stats.cursorSigns!==(toolCalls===2?1:0)||stats.cursorVerifies!==1||stats.cursorCloses!==1||stats.cursorLive!==0||stats.cursorRandomFills!==1||stats.cursorSignedBytes!==(toolCalls===2?"195":"0")||stats.cursorVerifiedBytes!=="195")throw Error("native normal cursor traversal proof failed");` : cursorProfile ? `if(stats.cursorCreates!==1||stats.cursorSigns!==${metadataRpcIds ? 3 : metadataSession || sharedRecords || sharedReads ? 2 : cursorControls || boundaryCursor ? 0 : 1}||stats.cursorVerifies!==${sharedReads ? 3 : metadataSession || sharedRecords ? 2 : cursorControls ? 34 : 1}||stats.cursorCloses!==1||stats.cursorLive!==0||stats.cursorRandomFills!==0||stats.cursorSignedBytes!=="${sharedReads ? 391 : metadataRpcIds ? 585 : metadataSession || sharedRecords ? 390 : cursorControls || boundaryCursor ? 0 : artifactReadCursor || fiveTool ? 196 : 195}"||stats.cursorVerifiedBytes!=="${sharedReads ? 586 : metadataSession || sharedRecords ? 390 : boundaryCursor ? 6111 : cursorControls ? 6157 : artifactReadCursor || fiveTool ? 196 : 195}")throw Error("native cursor traversal proof failed");` : ''}
 if(stats.grantReads!==1||stats.databaseOpens!==1||stats.snapshotCalls!==${normalCursor || metadataNormal ? "(1 + toolCalls)" : pureControlProfile ? 1 : fiveTool ? 7 : metadataRpcIds || sharedReads ? 6 : metadataSession || sharedRecords ? 5 : boundaryCursor ? 4 : cursorControls ? 45 : cursorProfile ? 3 : 2}||stats.metadataLoads!==${normalCursor || metadataNormal ? "(1 + toolCalls)" : pureControlProfile ? 1 : fiveTool ? 7 : metadataRpcIds || sharedReads ? 6 : metadataSession || sharedRecords ? 5 : boundaryCursor ? 4 : cursorControls ? 45 : cursorProfile ? 3 : 2})throw Error("native traversal proof failed");
${(operation !== 'catalog' && !cursorProfile) || recordsCursor || recordReadCursor || artifactReadCursor || recordsAllPages || recordReadAllPages || sharedRecords || sharedReads || fiveTool ? `if(stats.payloadReadAttempts!==${attempts}||stats.verifiedPayloadReads!==${reads}||stats.verifiedPayloadBytes!==${verifiedBytes})throw Error("native payload traversal proof failed");` : 'if(stats.payloadReadAttempts!==0||stats.verifiedPayloadReads!==0||stats.verifiedPayloadBytes!==0)throw Error("metadata unexpectedly read payload");'}
if(stats.hashCreates-hashBaseline.hashCreates!==${normalCursor || metadataNormal ? "toolCalls" : hashExpected}||stats.hashUpdates-hashBaseline.hashUpdates!==${normalCursor || metadataNormal ? "toolCalls" : hashExpected}||stats.hashFinishes-hashBaseline.hashFinishes!==${normalCursor || metadataNormal ? "toolCalls" : hashExpected}||stats.hashDiscards-hashBaseline.hashDiscards!==0||stats.hashLive!==0||BigInt(stats.hashUpdatedBytes)-BigInt(hashBaseline.hashUpdatedBytes)!==${metadataNormal ? "(toolCalls===4?580n:144n)" : normalCursor ? "BigInt(toolCalls)*144n" : hashBytes+"n"})throw Error("native canonical-value hash traversal proof failed");
})().catch(failure=>{
 const kind=modules["operations/agent-data-catalog.js"].AgentDataCatalogFailure;
 const message=failure instanceof kind && failure.phase==="open" ? "healthmd: "+failure.message : "healthmd: synthetic catalog qualification failed";
 process.stderr.write(message+"\\n");process.exitCode=1;
});
`;
const scheduled = `
void (async()=>{
 if(JSON.stringify(process.argv.slice(2))!==JSON.stringify(["--json","mcp","serve-data"]))throw Error("private conformance invocation required");
 const native=globalThis.__healthmdAgentDataNative;
 const router=modules["desktop/agent-data-catalog-conformance.js"];
 const frames=modules["desktop/internal/mcp-frames.js"];
 const decoder=new TextDecoder("utf-8",{ignoreBOM:true});
 const publish=reply=>new Promise((resolve,reject)=>process.stdout.write(Buffer.concat([reply,Buffer.from("\\n")]),error=>error?reject(error):resolve()));
 let queryCount=0;
 const session=await router.openScheduledAgentDataSessionConformance(native,native.sha256,native.cursorMac,${JSON.stringify(version)},publish,async()=>{
   queryCount++;
   if(queryCount===1)await native.testSnapshotBarrier.wait();
 });
 try{
   await frames.pumpIncumbentAgentDataFrames(process.stdin, async owned=>{
     const text=frames.trimIncumbentStdioText(decoder.decode(owned));
     if(text.length!==0)await session.accept(Buffer.from(text,"utf8"));
   });
 }finally{await session.close();}
 const gate=native.testSnapshotBarrier.stats(),stats=native.stats();
 if(queryCount!==2||gate.entered!==1||gate.released!==1||gate.retired!==1||gate.live!==0)throw Error("native cancellation barrier proof failed");
 if(stats.grantReads!==1||stats.databaseOpens!==1||stats.snapshotCalls!==2||stats.metadataLoads!==2||
    stats.payloadReadAttempts!==0||stats.verifiedPayloadReads!==0||stats.verifiedPayloadBytes!==0)throw Error("native cancellation read traversal proof failed");
 if(stats.hashCreates!==1||stats.hashUpdates!==1||stats.hashFinishes!==1||stats.hashDiscards!==0||stats.hashLive!==0||stats.hashUpdatedBytes!=="146")throw Error("native cancellation hash traversal proof failed");
 if(stats.cursorCreates!==1||stats.cursorSigns!==0||stats.cursorVerifies!==0||stats.cursorCloses!==1||stats.cursorLive!==0||
    stats.cursorRandomFills!==1||stats.cursorSignedBytes!=="0"||stats.cursorVerifiedBytes!=="0")throw Error("native cancellation cursor proof failed");
})().catch(()=>{
 process.stderr.write("healthmd: synthetic cancellation qualification failed\\n");process.exitCode=1;
});
`;
const eofScheduled = `
void (async()=>{
 if(JSON.stringify(process.argv.slice(2))!==JSON.stringify(["--json","mcp","serve-data"]))throw Error("private conformance invocation required");
 const native=globalThis.__healthmdAgentDataNative;
 const router=modules["desktop/agent-data-catalog-conformance.js"];
 const frames=modules["desktop/internal/mcp-frames.js"];
 const decoder=new TextDecoder("utf-8",{ignoreBOM:true});
 let replies=0,queryCount=0,closedAfterNativeRetirement=false;
 const mac=Object.freeze({
   create:()=>native.cursorMac.create(),sign:(...args)=>native.cursorMac.sign(...args),verify:(...args)=>native.cursorMac.verify(...args),
   close:handle=>{
     const gate=native.testSnapshotBarrier.stats();
     if(gate.retired!==1||gate.live!==0)throw Error("EOF closed native context before gate retirement");
     native.cursorMac.close(handle);closedAfterNativeRetirement=true;
   }
 });
 const publish=reply=>{
   replies++;
   if(replies===2){
     const gate=native.testSnapshotBarrier.stats(),s=native.stats();
     if(gate.entered!==1||gate.released!==0||gate.retired!==0||s.cursorLive!==1||s.cursorCloses!==0||
        s.snapshotCalls!==1||s.metadataLoads!==1||s.hashCreates!==0||s.payloadReadAttempts!==0)throw Error("EOF response frontier failed");
   }
   return new Promise((resolve,reject)=>process.stdout.write(Buffer.concat([reply,Buffer.from("\\n")]),error=>error?reject(error):resolve()));
 };
 const session=await router.openScheduledAgentDataSessionConformance(native,native.sha256,mac,${JSON.stringify(version)},publish,async()=>{
   queryCount++;if(queryCount===1)await native.testSnapshotBarrier.wait();
 });
 try{
   await frames.pumpIncumbentAgentDataFrames(process.stdin, async owned=>{
     const text=frames.trimIncumbentStdioText(decoder.decode(owned));
     if(text.length!==0)await session.accept(Buffer.from(text,"utf8"));
   });
 }finally{await session.close();}
 const gate=native.testSnapshotBarrier.stats(),s=native.stats();
 if(queryCount!==1||replies!==2||!closedAfterNativeRetirement||gate.entered!==1||gate.released!==1||gate.retired!==1||gate.live!==0)throw Error("EOF gate retirement failed");
 if(s.grantReads!==1||s.databaseOpens!==1||s.snapshotCalls!==1||s.metadataLoads!==1||s.payloadReadAttempts!==0||s.verifiedPayloadReads!==0||s.verifiedPayloadBytes!==0)throw Error("EOF late native read");
 if(s.hashCreates!==0||s.hashUpdates!==0||s.hashFinishes!==0||s.hashDiscards!==0||s.hashLive!==0||s.hashUpdatedBytes!=="0")throw Error("EOF late native hash");
 if(s.cursorCreates!==1||s.cursorSigns!==0||s.cursorVerifies!==0||s.cursorCloses!==1||s.cursorLive!==0||s.cursorRandomFills!==1||s.cursorSignedBytes!=="0"||s.cursorVerifiedBytes!=="0")throw Error("EOF cursor retirement failed");
})().catch(()=>{process.stderr.write("healthmd: synthetic EOF cancellation qualification failed\\n");process.exitCode=1;});
`;
const configured = `
void (async () => {
 const native = globalThis.__healthmdAgentDataNative;
 const startup = native.stats();
 if (startup.grantReads !== 1 || startup.databaseOpens !== 1 || startup.snapshotCalls !== 1 ||
     startup.metadataLoads !== 1 || startup.verifiedPayloadReads !== 0) throw Error("native store was not already held");
 const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
 let spent = false;
 let final;${configuredOverflow ? '\n let overflowReplies = 0;' : ''}
 const capability = Object.freeze({
  role: "private_local_agent_data_sqlite_stdio",
  async take() {
   if (spent) throw Error("native owner already consumed");
   spent = true;
   return Object.freeze({
    records: native, sha256: native.sha256, cursorMac: native.cursorMac,
    productVersion: ${JSON.stringify(version)}, input: process.stdin,
    decodeUtf8Lossy: decoder.decode.bind(decoder),
${configuredOverflow ? `    write: line => {
     const reply = JSON.parse(decoder.decode(line));
     if (reply.error?.code === -32700) {
      const atOverflow = native.stats();
      if (++overflowReplies !== 1 || reply.id !== null || atOverflow.snapshotCalls !== 2 ||
          atOverflow.metadataLoads !== 2 || atOverflow.payloadReadAttempts !== 0 ||
          atOverflow.hashCreates !== 0 || atOverflow.cursorLive !== 1)
       throw Error("configured overflow entered the stored-data operation");
     }
     return new Promise((resolve,reject) => process.stdout.write(line, error => error ? reject(error) : resolve()));
    },` : '    write: line => new Promise((resolve,reject) => process.stdout.write(line, error => error ? reject(error) : resolve())),'}
    async close() {
     if (final !== undefined) throw Error("native owner already retired");
     final = native.stats();
     native.closeConfiguredStdio();
    },
   });
  },
 });
 const {runClosedDesktopCli} = modules["desktop/closed-host.js"];
 const code = await runClosedDesktopCli(process.argv.slice(2), {stdout:process.stdout,stderr:process.stderr},
   Object.freeze({localAgentDataStdio:capability}));
 if (code !== 0) { process.exitCode = code; return; }
 if (${configuredOverflow ? 'overflowReplies !== 1 || ' : ''}!spent || native.stats().databaseOpens !== 0 || !final ||
     final.grantReads !== 1 || final.databaseOpens !== 1 || final.snapshotCalls !== 7 ||
     final.metadataLoads !== 7 || final.payloadReadAttempts !== 5 || final.verifiedPayloadReads !== 5 ||
     final.verifiedPayloadBytes !== 7439 || final.hashCreates !== 6 || final.hashFinishes !== 6 ||
     final.hashUpdates !== 6 || final.hashLive !== 0 || final.hashDiscards !== 0 ||
     final.cursorCreates !== 1 || final.cursorCloses !== 1 || final.cursorRandomFills !== 1 ||
     final.cursorLive !== 0 || final.cursorSigns !== 0 || final.cursorVerifies !== 0)
   throw Error("native serving counters did not match");
})().catch(() => {process.stderr.write("healthmd: configured Agent Data host qualification failed\\n");process.exitCode=1;});
`;
const bootstrap = program + (configuredEntry ? configured : eofActive ? eofScheduled : activeCancel ? scheduled : ordinary);
const db = readFileSync(join(fixtureRoot, 'catalog-store-v1.sqlite'));
if (sha(db) !== '4648ddab8ade75d7ae157651133220ec08430b9b011453c4c86db531af8e096f') throw Error('Immutable database changed');
const store = join(out, 'store'); mkdirSync(store, { mode: 0o700 });
const databasePath = join(store, 'store.sqlite'), grantPath = join(store, 'grant.json');
writeFileSync(databasePath, db, { flag: 'wx', mode: 0o600 });
let grantJson = operation !== 'catalog' ? row.grant_json_utf8 : row.grant_utf8;
if (cursorProfile || operation === 'records-edges' || operation === 'artifacts-metadata') {
 const original = readFileSync(join(fixtureRoot, 'catalog-rust-v1.json'));
 if (sha(original) !== corpora.catalog[1]) throw Error('Immutable grant source changed');
 grantJson = JSON.parse(original).cases.find(c => c.case_id === 'full').grant_utf8;
 if (!cursorProfile && sha(grantJson) !== row.setup.base_grant_sha256) throw Error('Original grant differs');
}
if (recordReadCursor || recordReadAllPages) {
 const original = readFileSync(join(fixtureRoot, 'record-read-rust-v1.json'));
 if (sha(original) !== corpora['record-read'][1]) throw Error('Immutable record-read grant source changed');
 grantJson = JSON.parse(original).cases.find(c => c.case_id === 'steps-only').grant_json_utf8;
}
writeFileSync(grantPath, grantJson, { flag: 'wx', mode: 0o600 });
function literal(value) {
  const bytes = Buffer.from(value), result = [];
  for (let i = 0; i < bytes.length; i += 128) result.push('"' + [...bytes.subarray(i, i + 128)].map(b => '\\x' + b.toString(16).padStart(2, '0')).join('') + '"');
  return result.join('\n');
}
const header = '#pragma once\n#include <string_view>\ninline constexpr std::string_view healthmd_agent_data_bootstrap=\n' + literal(bootstrap) + ';\ninline constexpr std::string_view healthmd_agent_data_database_path=\n' + literal(databasePath) + ';\ninline constexpr std::string_view healthmd_agent_data_grant_path=\n' + literal(grantPath) + ';\n';
mkdirSync(join(out, 'include'));
writeFileSync(join(out, 'include/agent-data-catalog-bundle.h'), header);
writeFileSync(join(out, 'closed-program.cjs'), bootstrap);
writeFileSync(join(out, 'bundle-receipt.json'), JSON.stringify({ case_id: caseId, operation, failure_case: failureCase, traversal: { attempts, reads, verifiedBytes, rejected_rpc_native_counter_checks: metadataRpcIds ? [5, 7, 8] : undefined, hashExpected: normalCursor || metadataNormal ? null : hashExpected, hashBytes: normalCursor || metadataNormal ? null : hashBytes, metadata_normal_lifecycle: metadataNormal ? { query_counts: [1, 4], warm_hash_bytes: 580, cold_hash_bytes: 144, random_fills: 1, warm_sign_bytes: 390, cold_sign_bytes: 0, warm_verify_bytes: 390, cold_verify_bytes: 195 } : undefined, normal_lifecycle: normalCursor ? { query_counts: [1, 2], hash_bytes_per_query: 144, random_fills: 1, verify_bytes: 195, warm_sign_bytes: 195, cold_sign_bytes: 0 } : undefined }, tarball_sha256: sha(readFileSync(tarball)), installed_entry: entry, product_version: version, module_ids: [...modules.keys()], bootstrap_sha256: sha(bootstrap), header_sha256: sha(header), database_sha256: sha(db), grant_sha256: sha(grantJson) }, null, 2) + '\n');
console.log('Prepared installed Agent Data closure:', modules.size, 'modules');
