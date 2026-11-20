import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
const glue = readFileSync(new URL('../../main/js/daily-shadow-native-glue.js', import.meta.url), 'utf8');
function setup(execute, nativeInvoke = async () => 'null') {
  let callable, ports;
  const completed = [], invoked = [];
  const context = {
    Uint8Array,
    HealthMdDailyShadowHost: { createControl(value) { ports = value; return {execute: (...args) => execute(ports, ...args), cancel() { context.cancelled = true; }}; }},
    nativeModuleProxy: { HealthMdDailyShadow: {
      async invoke(...args) { invoked.push(args); return nativeInvoke(...args); },
      complete(...args) { completed.push(args); },
    }},
    RN$registerCallableModule(name, factory) { assert.equal(name, 'DailyShadowCallable'); callable = factory(); },
  };
  runInNewContext(glue, context);
  return {context, callable, completed, invoked, get ports() { return ports; }};
}
async function settle() { for (let i = 0; i < 100; i++) await Promise.resolve(); }
test('current exchange token is rebound for every native callback; domain responses stay exact', async () => {
  const response = '{"ok":false,"error":{"stage":"semantic","code":"invalid_batch","message":"fixed"}}';
  const state = setup(async ports => { await ports.yieldToHost(); return response; });
  for (const token of ['first', 'second']) {
    state.callable.execute(token, '{}', ''); await settle();
    assert.deepEqual(state.completed.at(-1), [token, response]);
    assert.equal(state.invoked.at(-1)[0], token);
    assert.equal(state.invoked.at(-1)[1], 'tick');
  }
  await assert.rejects(state.ports.yieldToHost(), /host_unavailable/);
  assert.equal(state.invoked.length, 2);
});
test('all closed native ports serialize exact argument keys and chunk copies', async () => {
  const state = setup(async p => {
    const h = await p.sha256.create(); await p.sha256.update(h, new Uint8Array([97,98,99]));
    await p.sha256.finish(h); await p.sha256.discard(h);
    const s = await p.spool.begin('artifact','3'); await p.spool.append(s,'0',new Uint8Array([97,98,99]));
    await p.spool.seal(s,{byteCountDecimal:'3',sha256:'a'.repeat(64)});
    assert.deepEqual(await p.spool.read(s,'0',3),new Uint8Array([97,98,99]));
    await p.spool.drop(s); return '{"ok":true,"result":null}';
  }, async (_t, op) => op === 'sha_create' || op === 'spool_begin' ? '"handle"' : op === 'sha_finish' ? '"digest"' : op === 'spool_read' ? '"YWJj"' : 'null');
  state.callable.execute('token','{}',''); await settle(); await settle();
  assert.equal(state.completed.length,1);
  assert.deepEqual(state.invoked.map(x=>x[1]),['sha_create','sha_update','sha_finish','sha_discard','spool_begin','spool_append','spool_seal','spool_read','spool_drop']);
  assert.deepEqual(JSON.parse(state.invoked[6][2]),{handle:'handle',byteCountDecimal:'3',sha256:'a'.repeat(64)});
  assert.equal(state.invoked[1][3],'YWJj');
});
test('bounded canonical base64 result and 64KiB update roundtrip',async()=>{
  const bytes = new Uint8Array(65536); for(let i=0;i<bytes.length;i++)bytes[i]=i;
  const encoded = Buffer.from(bytes).toString('base64');
  const state=setup(async p=>{ await p.sha256.update('h',bytes); assert.deepEqual(await p.spool.read('s','0',65536),bytes); return '{}'; },async()=>JSON.stringify(encoded));
  // sha_update expects null, so return correct per-operation type.
  state.context.nativeModuleProxy.HealthMdDailyShadow.invoke=async(_t,op,_a,chunk)=>{if(op==='sha_update'){assert.equal(chunk,encoded);return 'null';}return JSON.stringify(encoded);};
  state.callable.execute('token','{}','');await settle();assert.equal(state.completed[0][1],'{}');
  for(const bad of ['YR==','YQ==\n','A','éé==',Buffer.alloc(65537).toString('base64')]){
    const s=setup(async p=>{await p.spool.read('s','0',1);return '{}';},async()=>JSON.stringify(bad));
    s.callable.execute('t','{}','');await settle();assert.equal(s.completed[0][1],null);
  }
});
test('fatal/malformed/oversize results are redacted',async()=>{
  for(const value of ['x'.repeat(98305),'😀'.repeat(24577),'\ud800',null]){
    const state=setup(async()=>value);state.callable.execute('t','{}','');await settle();assert.deepEqual(state.completed,[['t',null]]);
  }
  const broken=setup(async()=>{throw Error('synthetic private payload');});broken.callable.execute('t','{}','');await settle();assert.deepEqual(broken.completed,[['t',null]]);
});
test('cancellation accepts only the active exchange token', async () => {
  let unblock;
  const state = setup(() => new Promise(resolve => { unblock = resolve; }));
  state.callable.cancel('first');
  assert.equal(state.context.cancelled, undefined);

  state.callable.execute('first', '{}', '');
  await settle();
  for (const token of [null, undefined, '', 'stale']) state.callable.cancel(token);
  assert.equal(state.context.cancelled, undefined);
  assert.deepEqual(state.completed, []);
  state.callable.cancel('first');
  assert.equal(state.context.cancelled, true);
  unblock('{}');
  await settle();
  assert.deepEqual(state.completed, [['first', '{}']]);

  state.context.cancelled = undefined;
  state.callable.cancel('first');
  assert.equal(state.context.cancelled, undefined);
  state.callable.execute('second', '{}', '');
  await settle();
  state.callable.cancel('first');
  assert.equal(state.context.cancelled, undefined);
  state.callable.cancel('second');
  assert.equal(state.context.cancelled, true);
  unblock('{}');
  await settle();
  assert.deepEqual(state.completed, [['first', '{}'], ['second', '{}']]);
});
test('logger is sealed before registration and no unexpected native package is consulted',()=>{
  const state=setup(async()=> '{}');
  assert.throws(()=>state.context.nativeLoggingHook('private',1),/host_capability_unavailable/);
  assert.equal(Reflect.deleteProperty(state.context,'nativeLoggingHook'),false);
});
