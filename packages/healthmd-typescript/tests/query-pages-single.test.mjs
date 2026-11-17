import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { executeQueryPages } from '../dist/operations/internal/query-pages.js';
import { AgentDataCatalogFailure } from '../dist/operations/agent-data-catalog.js';
import { losslessJson } from '../dist/encoding/json.js';
const raw=readFileSync(new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/query-pages-single-boundaries-rust-v1.json',import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),'d11badc42c5a2a526de8bda5f71e5fe5499a23044365a2b22ec60e543c05e5d3');
const corpus=JSON.parse(raw),expected=JSON.parse(corpus.actual.stdout_utf8),inputs=JSON.parse(corpus.inputs_json_utf8);
assert.equal(JSON.stringify(expected)+'\n',corpus.actual.stdout_utf8);
assert.equal(corpus.actual.exit,0);assert.equal(corpus.actual.stderr_utf8,'');
const field=(v,k)=>v?.kind==='object'?v.entries.findLast(e=>e.key===k)?.value:undefined;
async function parse(s){const b=Buffer.from(s),r=await losslessJson.parse(b,{maximumBytes:b.length,yieldToHost:async()=>{}});assert.ok(r.ok);return r.value;}
async function canonical(v){const chunks=[];await losslessJson.writeCanonical(v,{async write(b){chunks.push(Buffer.from(b));}},async()=>{});return Buffer.concat(chunks).toString();}
test('actual Rust false traversal: inclusive full-page budget, no page cap/cycle/continuation fetch',async()=>{
 const source=await parse(corpus.inputs_json_utf8);
 for(let i=0;i<inputs.cases.length;i++){
  const input=inputs.cases[i],oracle=expected.cases[i],steps=field(field(source,'cases').items[i],'steps').items;
  assert.equal(input.case_id,oracle.case_id);assert.equal(input.arguments.all_pages,false);assert.equal(input.limits.maximumPages,0);
  const cursors=[];let index=0,result,failure,returned;
  try{result=await executeQueryPages(input.arguments.page.cursor,async cursor=>{cursors.push(cursor);const step=steps[index++];assert.ok(step);returned=field(step,'page');assert.ok(returned,'second scripted step must not be fetched');return returned;},false,input.limits);}catch(e){failure=e;}
  assert.deepEqual(cursors,oracle.backend_requests.map(r=>r.page.cursor));assert.equal(steps.length-index,oracle.remaining_steps);assert.equal(cursors.length,1);
  if('success'in oracle.outcome){assert.equal(failure,undefined);assert.equal(result,returned,'returns original complete backend page, not aggregate');assert.equal(await canonical(result),JSON.stringify(oracle.outcome.success));}
  else{assert.ok(failure instanceof AgentDataCatalogFailure);assert.equal(failure.phase,'query');assert.equal(failure.code,oracle.outcome.error.code);assert.equal(failure.message,oracle.outcome.error.message);assert.equal(oracle.outcome.error.retryable,false);assert.equal(oracle.outcome.error.job_id,null);assert.equal(oracle.outcome.error.wake_window_seconds,null);}
 }
});
