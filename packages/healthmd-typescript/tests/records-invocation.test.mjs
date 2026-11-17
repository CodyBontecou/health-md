import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { copyRecordsInvocation, copyRecordsQuery } from '../dist/operations/internal/records.js';
import { losslessJson } from '../dist/encoding/json.js';
const root = new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/', import.meta.url);
const fixture = (name, sha) => { const b=readFileSync(new URL(name,root));assert.equal(createHash('sha256').update(b).digest('hex'),sha);return JSON.parse(b); };
const explicit=fixture('general-records-explicit-rust-v1.json','2646d62405acaf234693deeca1a6ded141dabed7497d890a0fd3f39c546b1081');
const clock=fixture('general-records-date-time-rust-v1.json','e30ec323838995c60a15eb763cd79d33956a4b2157da15ec2f571eb1b6a87e11');
async function parse(s){const b=Buffer.from(s),v=await losslessJson.parse(b,{maximumBytes:b.length,yieldToHost:async()=>{}});assert.ok(v.ok);return v.value;}
async function canonical(v){const parts=[];await losslessJson.writeCanonical(v,{async write(b){parts.push(Buffer.from(b));}},async()=>{});return Buffer.concat(parts).toString();}
function field(v,k){return v.entries.findLast(e=>e.key===k)?.value;}
test('actual Rust five selector invocations: typed bytes preserve vectors and normalize dates/UTC times',async()=>{
 const observed=[];
 for(const corpus of [explicit,clock])for(const c of corpus.cases){
  const expected=await parse(c.inspection.typed_fingerprint_input_utf8);
  const args=await parse(JSON.stringify(c.arguments));args.entries=args.entries.filter(e=>e.key!=='page');
  const oldScope=copyRecordsQuery(args),invocation=copyRecordsInvocation(args);assert.deepEqual(invocation.scope,oldScope);
  args.entries.length=0; // Caller AST cannot mutate the admitted operation.
  expected.entries=expected.entries.map(e=>e.key==='operation'?{key:e.key,value:invocation.operation}:e);
  const bytes=await canonical(expected);assert.equal(bytes,c.inspection.typed_fingerprint_input_utf8,c.case_id);
  assert.equal(Buffer.byteLength(bytes),c.inspection.typed_fingerprint_bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),c.inspection.observed_fingerprint);
  observed.push(bytes);
 }
 assert.equal(new Set(observed.slice(0,3)).size,3,'metric/source input order belongs to typed fingerprint');
 assert.equal(observed[3],observed[4],'accepted relaxed date/offset/fraction canonicalize like actual Rust');
});
test('defaults become explicit all_available and old query validation stays exact',async()=>{
 const q=await parse('{"metrics":{"type":"all_available"},"detail_level":"common"}');
 const invocation=copyRecordsInvocation(q);assert.deepEqual(invocation.scope,copyRecordsQuery(q));
 for(const key of ['metrics','sources','dates','times'])assert.equal(await canonical(field(invocation.operation,key)),'{"type":"all_available"}');
 for(const invalid of ['{}','{"metrics":null,"detail_level":"common"}','{"metrics":{"type":"explicit","metric_ids":[]},"detail_level":"common"}','{"metrics":{"type":"all_available"},"detail_level":"common","sources":null}']){
  const v=await parse(invalid);assert.throws(()=>copyRecordsQuery(v));assert.throws(()=>copyRecordsInvocation(v));
 }
});
