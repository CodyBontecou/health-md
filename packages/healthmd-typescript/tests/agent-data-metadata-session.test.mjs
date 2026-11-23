import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_METADATA_SESSION_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataMetadataSession } = await import(moduleURL('operations/agent-data-metadata-session.js'));
const { openAgentDataSession } = await import(moduleURL('operations/agent-data-session.js'));
const { openAgentDataSessionConformance } = await import(moduleURL('desktop/agent-data-catalog-conformance.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const root = new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/', import.meta.url);
function fixture(name, sha) { const b = readFileSync(new URL(name, root)); assert.equal(createHash('sha256').update(b).digest('hex'), sha); return JSON.parse(b); }
const corpus = fixture('metadata-session-rust-v1.json', 'aca91a7ae495bc00eab0ab5a9a93436e16063f8affa588a4a6153c91c7d68b52');
const raw = fixture('artifacts-raw-v1.json', 'c5de78b86bdd90446f48158c286e46493f4d26c4d3b9d2721462baad0f43517a');
const original = fixture('artifacts-rust-v1.json', 'ce0d55b08a9a9ba37fb9269519164e79386d994380dc981e1e8524c0f5e95ef9');
const bulk = fixture('artifacts-bulk-read-rust-v1.json', '701768a79a24ec7c064d256c1c0f7f8f8759ff3478836b4fa674771ac4a6d328');
const grant = original.cases.find(c => c.case_id === 'full').grant_json_utf8;
assert.equal(JSON.parse(grant).bulk_download, true);
const rows = name => raw.tables[name].rows.map(row => Object.fromEntries(raw.tables[name].columns.map((key, at) => [key, row[at]])));
const revision = rows('store_meta').find(row => row.key === 'content_revision').value;
const metadata = rows('artifacts').sort((a, b) => a.artifact_id < b.artifact_id ? -1 : a.artifact_id > b.artifact_id ? 1 : 0);
const schemas = rows('artifact_schemas').sort((a, b) => a.position - b.position), levels = rows('artifact_detail_levels');
const page = { maxItems: 3, maxBytes: 262144, cursor: null };
const actualCursor = corpus.actual.inspection.catalog_cursor;
function ports(grantJson = grant, backing = 'database') {
  const calls = { grant: 0, catalogSnapshot: 0, artifactSnapshot: 0, payload: 0, bytes: 0, shaCreate: 0, shaUpdate: 0, shaFinish: 0, shaDiscard: 0, shaBytes: 0, macCreate: 0, macSign: 0, macVerify: 0, macClose: 0, macSignedBytes: 0, macVerifiedBytes: 0 };
  const trace = [], identities = new Map(), liveHashes = new Map(), liveMacs = new Set(), reads = [], fingerprintBytes = [];
  const key = Buffer.alloc(32, 7), macBytes = b => createHmac('sha256', key).update(b).digest();
  let currentRevision = revision;
  const source = {
    async loadGrant() { calls.grant++; trace.push('grant'); return { status: 'success', grantJson }; },
    async loadSnapshot() {
      calls.catalogSnapshot++; trace.push('catalog.snapshot');
      return { status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot', schemaVersion: 1, backing, indexRevision: currentRevision, records: rows('records').map(r => ({ metricIdsJson: r.metric_ids, sourceId: r.source_id, detailLevel: r.detail_level, ownerDate: r.owner_date, startTime: r.start_time, endTime: r.end_time })) };
    },
    async loadArtifactsSnapshot() {
      calls.artifactSnapshot++; trace.push('artifacts.snapshot'); const generation = calls.artifactSnapshot; identities.clear();
      return { status: 'success', schema: 'healthmd.native_agent_data_artifacts_snapshot', schemaVersion: 1, backing, indexRevision: currentRevision,
        artifacts: metadata.map(a => {
          const capability = Object.freeze(Object.create(null)); identities.set(capability, { generation, id: a.artifact_id });
          return { artifactId: a.artifact_id, byteCountRaw: String(a.byte_count), mediaType: a.media_type, physicalFormatRaw: a.physical_format, captureStatus: a.capture_status, recordCountRaw: String(a.record_count),
            schemasRaw: schemas.filter(s => s.artifact_id === a.artifact_id).map(s => ({ schema: s.schema, schemaVersionRaw: s.schema_version === null ? null : String(s.schema_version) })),
            detailLevelsRaw: levels.filter(l => l.artifact_id === a.artifact_id).map(l => l.detail_level), capability };
        }),
      };
    },
    async readVerifiedArtifact() { calls.payload++; throw Error('Metadata-only list must never read payload'); },
  };
  const sha = {
    async create() { calls.shaCreate++; trace.push('sha'); const h = {}; liveHashes.set(h, { hash: createHash('sha256'), chunks: [] }); return h; },
    async update(h, b) { calls.shaUpdate++; assert.ok(b instanceof Uint8Array && b.length <= 65536); const state = liveHashes.get(h); assert.ok(state); state.hash.update(b); state.chunks.push(Buffer.from(b)); calls.shaBytes += b.length; },
    async finish(h) { calls.shaFinish++; const state = liveHashes.get(h); assert.ok(state); liveHashes.delete(h); fingerprintBytes.push(Buffer.concat(state.chunks)); return state.hash.digest('hex'); },
    async discard(h) { calls.shaDiscard++; liveHashes.delete(h); },
  };
  const mac = {
    async create() { calls.macCreate++; trace.push('mac.create'); const h = {}; liveMacs.add(h); return h; },
    async sign(h, b) { assert.ok(liveMacs.has(h)); calls.macSign++; calls.macSignedBytes += b.length; trace.push('mac.sign'); return new Uint8Array(macBytes(b)); },
    async verify(h, b, sig) { assert.ok(liveMacs.has(h)); calls.macVerify++; calls.macVerifiedBytes += b.length; trace.push('mac.verify'); return sig.length === 32 && timingSafeEqual(macBytes(b), sig); },
    async close(h) { calls.macClose++; liveMacs.delete(h); },
  };
  return { source, sha, mac, calls, trace, reads, liveHashes, liveMacs, fingerprintBytes, setRevision(value) { currentRevision = value; }, signOffset(offset) { const parsed = JSON.parse(Buffer.from(actualCursor.split('.')[0], 'base64url')); const b = Buffer.from(JSON.stringify({ ...parsed, offset })); return b.toString('base64url') + '.' + macBytes(b).toString('base64url'); } };
}
async function ast(value) { const b=Buffer.from(JSON.stringify(value)); const p=await losslessJson.parse(b,{maximumBytes:b.length,yieldToHost:async()=>{}}); assert.ok(p.ok); return p.value; }
async function canonical(value) { const chunks=[]; await losslessJson.writeCanonical(value,{async write(b){chunks.push(Buffer.from(b));}},async()=>{}); return Buffer.concat(chunks).toString(); }
async function response(operation,result) {
  const scalar = await ast({schema:'healthmd.agent_query_response',schema_version:1,operation,next_cursor:result.nextCursor,receipt:{index_revision:result.indexRevision,returned_items:result.items.length,source_kind:'database',policy_enforced:true}});
  scalar.entries.push({key:'items',value:{kind:'array',items:result.items}}); return canonical(scalar);
}
const qError = code => error => error.phase==='query' && error.code===code;
const catPage={maxItems:4,maxBytes:262144,cursor:null}, artPage={maxItems:3,maxBytes:262144,cursor:null};
const actual=corpus.actual.responses.filter(r=>r.id!==1);

test('the configured directory and object-store ports retain grant filtering and label their receipts', async () => {
  const frames = corpus.actual.requests_ndjson_utf8.trim().split('\n').map(line => JSON.parse(line));
  for (const backing of ['directory', 'object_store']) {
    const p = ports(grant, backing);
    const session = await openAgentDataSessionConformance(p.source, p.sha, p.mac, '0.1.0', 'incumbent', backing);
    try {
      for (const frame of frames) {
        const reply = await session.handle(Buffer.from(JSON.stringify(frame)));
        if (frame.method !== 'tools/call') continue;
        const expected = actual.find(item => item.id === frame.id);
        const envelope = JSON.parse(Buffer.from(reply));
        const result = JSON.parse(envelope.result.content[0].text);
        const nativeFixture = JSON.parse(expected.result.content[0].text);
        if (nativeFixture.receipt) nativeFixture.receipt.source_kind = backing;
        assert.deepEqual(result, nativeFixture);
      }
      assert.equal(p.calls.payload, 0);
    } finally { await session.close(); }

    const restricted = ports(JSON.stringify({ ...JSON.parse(grant), bulk_download: false }), backing);
    const context = await openAgentDataSession(restricted.source, restricted.sha, restricted.mac, backing);
    try {
      assert.equal((await context.artifacts(artPage)).items.length, 0);
      await assert.rejects(context.artifactRead(artPage, metadata[0].artifact_id), qError('healthmd_agent_bulk_download_denied'));
      assert.equal(restricted.calls.payload, 0);
    } finally { await context.close(); }
  }
});

test('a wrong backing cannot open a session or substitute its snapshot during a bounded read', async () => {
  const p = ports(grant, 'directory');
  await assert.rejects(openAgentDataSession(p.source, p.sha, p.mac), error => error.phase === 'open');
  assert.equal(p.calls.macCreate, 0);
  const unknown = ports();
  await assert.rejects(openAgentDataSession(unknown.source, unknown.sha, unknown.mac, 'remote'), error => error.phase === 'open');
  assert.equal(unknown.calls.grant, 0);

  const context = await openAgentDataSession(p.source, p.sha, p.mac, 'directory');
  try {
    const originalCatalog = p.source.loadSnapshot;
    const originalArtifacts = p.source.loadArtifactsSnapshot;
    p.source.loadSnapshot = async () => ({ ...await originalCatalog(), backing: 'database' });
    p.source.loadArtifactsSnapshot = async () => ({ ...await originalArtifacts(), backing: 'object_store' });
    p.source.loadRecordsSnapshot = async () => ({ status: 'success', schema: 'healthmd.native_agent_data_records_snapshot', schemaVersion: 1, backing: 'object_store', indexRevision: revision, records: [], artifacts: [] });
    await assert.rejects(context.catalog({ ...catPage, cursor: actualCursor }), qError('healthmd_agent_index_failed'));
    await assert.rejects(context.artifactRead({ ...artPage, cursor: actualCursor }, metadata[0].artifact_id), qError('healthmd_agent_index_failed'));
    await assert.rejects(context.recordRead({ ...artPage, cursor: actualCursor }, metadata[0].artifact_id), qError('healthmd_agent_index_failed'));
    assert.equal(p.calls.payload, 0);
    assert.equal(p.calls.macVerify, 0);
    assert.equal(p.calls.shaCreate, 0);
  } finally { await context.close(); }
});

function pausingPayload(source, calls) {
  const admitted = new WeakMap();
  const load = source.loadArtifactsSnapshot;
  source.loadArtifactsSnapshot = async () => {
    const snapshot = await load();
    for (const item of snapshot.artifacts) {
      admitted.set(item.capability, { generation: calls.artifactSnapshot, count: Number(item.byteCountRaw) });
    }
    return snapshot;
  };
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  source.readVerifiedArtifact = async token => {
    calls.payload++;
    if (calls.payload === 1) { entered.resolve(); await release.promise; }
    const saved = admitted.get(token);
    assert.equal(saved?.generation, calls.artifactSnapshot, 'the payload token must still belong to the current native generation');
    return { status: 'success', bytes: new Uint8Array(saved.count) };
  };
  return { entered: entered.promise, release: release.resolve };
}

test('overlapping payload and metadata calls hold one native generation until each result is finished', async () => {
  const p = ports(), barrier = pausingPayload(p.source, p.calls);
  const session = await openAgentDataSession(p.source, p.sha, p.mac);
  const first = session.artifactRead(artPage, metadata[0].artifact_id);
  await barrier.entered;
  const list = session.artifacts(artPage);
  const second = session.artifactRead(artPage, metadata[1].artifact_id);
  const settled = Promise.allSettled([first, list, second]);
  await new Promise(resolve => setImmediate(resolve));
  const whilePaused = [p.calls.artifactSnapshot, p.calls.payload];
  barrier.release();
  const results = await settled;
  assert.deepEqual(whilePaused, [1, 1]);
  assert.deepEqual(results.map(result => result.status === 'fulfilled' ? result.value.items.length : result.status), [1, 3, 1]);
  assert.equal(p.calls.artifactSnapshot, 3);
  assert.equal(p.calls.payload, 2);
  await session.close();
});

test('closing a session refuses queued snapshot work and an active unpublished result', async () => {
  const p = ports(), barrier = pausingPayload(p.source, p.calls);
  const session = await openAgentDataSession(p.source, p.sha, p.mac);
  const active = assert.rejects(session.artifactRead(artPage, metadata[0].artifact_id), qError('healthmd_agent_query_failed'));
  await barrier.entered;
  const queued = assert.rejects(session.artifacts(artPage), qError('healthmd_agent_query_failed'));
  await session.close();
  barrier.release();
  await Promise.all([active, queued]);
  assert.equal(p.calls.artifactSnapshot, 1);
  assert.equal(p.calls.payload, 1);
  assert.equal(p.calls.macClose, 1);
});

test('one retained metadata session matches actual Rust four queries, shared MAC and exact frontiers twice',async()=>{
 for(let replay=0;replay<2;replay++){
  const p=ports(),ctx=await openAgentDataMetadataSession(p.source,p.sha,p.mac);
  assert.deepEqual(p.trace,['grant','catalog.snapshot','mac.create']);
  const owned={...catPage},pending=ctx.catalog(owned);owned.maxItems=1;owned.maxBytes=1;
  const first=await pending;assert.equal(await response('catalog',first),actual[0].result.content[0].text);
  const artifacts=await ctx.artifacts(artPage);assert.equal(await response('artifacts',artifacts),actual[1].result.content[0].text);
  let failure;try{await ctx.artifacts({...artPage,cursor:first.nextCursor});}catch(e){failure=e;}
  assert.ok(failure);assert.equal(failure.code,'healthmd_agent_cursor_stale');
  assert.equal(await canonical(await ast({error:failure.code,message:failure.message})),actual[2].result.content[0].text);
  const last=await ctx.catalog({...catPage,cursor:first.nextCursor});assert.equal(await response('catalog',last),actual[3].result.content[0].text);assert.equal(last.nextCursor,null);
  assert.equal(first.nextCursor,corpus.actual.inspection.catalog_cursor);assert.equal(artifacts.nextCursor,corpus.actual.inspection.artifacts_cursor);
  await ctx.close();await ctx.close();
  assert.deepEqual(p.calls,{grant:1,catalogSnapshot:3,artifactSnapshot:2,payload:0,bytes:0,shaCreate:4,shaUpdate:4,shaFinish:4,shaDiscard:0,shaBytes:580,macCreate:1,macSign:2,macVerify:2,macClose:1,macSignedBytes:390,macVerifiedBytes:390});
  assert.deepEqual(p.fingerprintBytes.map(b=>b.length),[144,146,146,144]);assert.equal(p.liveHashes.size,0);assert.equal(p.liveMacs.size,0);
 }
});
test('cross-operation forged MAC invalid differs from valid MAC stale and retains usable context',async()=>{
 const p=ports(),ctx=await openAgentDataMetadataSession(p.source,p.sha,p.mac),first=await ctx.catalog(catPage);
 const [body,sig]=first.nextCursor.split('.'),changed=Buffer.from(sig,'base64url');changed[0]^=1;
 await assert.rejects(ctx.artifacts({...artPage,cursor:body+'.'+changed.toString('base64url')}),qError('healthmd_agent_cursor_invalid'));
 await assert.rejects(ctx.artifacts({...artPage,cursor:first.nextCursor}),qError('healthmd_agent_cursor_stale'));
 assert.equal((await ctx.catalog({...catPage,cursor:first.nextCursor})).nextCursor,null);await ctx.close();
});
test('closed methods reject without reads; invalid pages precede reads; failed eager admission creates no MAC',async()=>{
 const p=ports(),ctx=await openAgentDataMetadataSession(p.source,p.sha,p.mac);
 await assert.rejects(ctx.catalog({...catPage,maxItems:0}),qError('query_arguments'));assert.equal(p.calls.catalogSnapshot,1);
 await ctx.close();await assert.rejects(ctx.catalog(catPage),qError('healthmd_agent_query_failed'));await assert.rejects(ctx.artifacts(artPage),qError('healthmd_agent_query_failed'));assert.equal(p.calls.catalogSnapshot,1);assert.equal(p.calls.artifactSnapshot,0);
 for(const stage of ['grant','index']){
  const a=ports();if(stage==='grant')a.source.loadGrant=async()=>{throw Error('synthetic');};else a.source.loadSnapshot=async()=>{throw Error('synthetic');};
  await assert.rejects(openAgentDataMetadataSession(a.source,a.sha,a.mac),e=>e.phase==='open');assert.equal(a.calls.macCreate,0);
 }
});
