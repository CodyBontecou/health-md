import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createServer,request as httpRequest} from 'node:http';
import {createFlyIngress} from '../src/fly-ingress.mjs';
import {checkHealth,authorized} from '../ops-worker/src/worker.mjs';

test('Fly ingress isolates control, overwrites trust headers and bounds bodies',async()=>{
 let captured;
 const backend=createServer((req,res)=>{captured=req.headers;req.resume();req.on('end',()=>res.end('{"ok":true}'));});
 await new Promise(resolve=>backend.listen(0,'127.0.0.1',resolve));
 const ingress=createFlyIngress({issuer:'https://licensing.healthmd.app/',ingressKey:'s'.repeat(43),backendPort:backend.address().port,operationalHealth:()=>false});
 await new Promise(resolve=>ingress.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${ingress.address().port}`;
 try{
  assert.equal((await fetch(url+'/v1/operator/clinics',{method:'POST',body:'{}'})).status,404);
  assert.equal((await fetch(url+'/readyz')).status,403);
  assert.equal((await fetch(url+'/ops/health')).status,503);
  const headers={'Fly-Client-IP':'203.0.113.1','X-Licensing-Ingress-Key':'attacker','X-Licensing-Client-IP':'attacker','Content-Type':'application/json'};
  assert.equal((await fetch(url+'/v2/invitations/redeem',{method:'POST',headers,body:'{}'})).status,200);
  assert.equal(captured.host,'licensing.healthmd.app');assert.equal(captured['x-licensing-ingress-key'],'s'.repeat(43));
  assert.equal(captured['x-licensing-client-ip'],'203.0.113.1');
  assert.equal((await fetch(url+'/v2/invitations/redeem',{method:'POST',headers,body:'x'.repeat(16385)})).status,413);
 }finally{await Promise.all([new Promise(resolve=>ingress.close(resolve)),new Promise(resolve=>backend.close(resolve))]);}
});

test('operations credentials are role separated and compared without plaintext equality',async()=>{
 const secret='s'.repeat(43);
 assert.ok(await authorized(new Request('https://ops.example',{headers:{Authorization:'Bearer '+secret}}),secret));
 assert.equal(await authorized(new Request('https://ops.example',{headers:{Authorization:'Bearer '+'n'.repeat(43)}}),secret),false);
 assert.equal(await authorized(new Request('https://ops.example'),undefined),false);
});

test('monitor detects failed service/stale backup, deduplicates, reminds and reports recovery',async()=>{
 let state,latest={uploadedAt:1_000_000,key:'archives/fictional.hmlb'},objectExists=true;
 const messages=[];
 const env={SERVICE_HEALTH_URL:'https://service.clinic.example/ops/health',ALERT_FROM:'ops@clinic.example',ALERT_TO:'operator@clinic.example',
  STATE:{get:async()=>state?JSON.parse(state):null,put:async(_key,value)=>{state=value;}},
  BACKUPS:{get:async()=>latest?{json:async()=>latest}:null,head:async()=>objectExists?{}:null},
  EMAIL:{send:async message=>{messages.push(message);}}};
 let now=1_000_000;
 const failed=async()=>new Response('',{status:503}),ok=async(_url,options)=>{assert.equal(options.redirect,'manual');return new Response('',{status:200});};
 assert.deepEqual(await checkHealth(env,now,ok),{ok:true});
 await checkHealth(env,now,failed);assert.equal(messages.length,0);
 await checkHealth(env,now,failed);assert.equal(messages.length,1);
 await checkHealth(env,now,failed);assert.equal(messages.length,1);
 now+=21600001;latest.uploadedAt=now;
 await checkHealth(env,now,failed);assert.equal(messages.length,2);
 await checkHealth(env,now,ok);assert.equal(messages.length,3);assert.match(messages.at(-1).subject,/Recovered/);
 objectExists=false;
 await checkHealth(env,now,ok);await checkHealth(env,now,ok);assert.match(messages.at(-1).text,/backup_stale/);
 latest={uploadedAt:now+1,key:'archives/fictional.hmlb'};objectExists=true;
 assert.deepEqual(await checkHealth(env,now,ok),{ok:false});
});

test('every file the images copy is let through .dockerignore',()=>{
 const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
 const allowed=new Set(read('.dockerignore').split('\n').filter(line=>line.startsWith('!')).map(line=>line.slice(1)));
 for(const file of ['Dockerfile','deploy/Dockerfile.fly']){
  const sources=read(file).split('\n').filter(line=>line.startsWith('COPY ')).flatMap(line=>line.split(/\s+/).slice(1,-1).filter(part=>!part.startsWith('--')));
  assert.ok(sources.includes('clinic-web'),file);
  for(const source of sources)assert.ok(allowed.has(source)||(allowed.has(source+'/')&&allowed.has(source+'/**')),`${file}: ${source}`);
 }
});

test('a browser request with the headers Fly Proxy adds reaches the clinic pages',async()=>{
 let client;
 const backend=createServer((req,res)=>{client=req.headers['x-licensing-client-ip'];res.end('page');});
 await new Promise(resolve=>backend.listen(0,'127.0.0.1',resolve));
 const ingress=createFlyIngress({issuer:'https://licensing.healthmd.app/',ingressKey:'s'.repeat(43),clinicHost:'clinics.healthmd.app',clinicBackendPort:backend.address().port});
 await new Promise(resolve=>ingress.listen(0,'127.0.0.1',resolve));
 const get=headers=>new Promise((resolve,reject)=>httpRequest({host:'127.0.0.1',port:ingress.address().port,path:'/clinic/',headers},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));}).on('error',reject).end());
 try{
  // 16 browser headers, then the proxy's, with the client address last.
  const many=Object.fromEntries(Array.from({length:32},(_,i)=>[`x-header-${i}`,'1']));
  assert.equal(await get({Host:'clinics.healthmd.app',...many,'Fly-Client-IP':'203.0.113.7'}),200);
  assert.equal(client,'203.0.113.7');
  await assert.rejects(get({Host:'clinics.healthmd.app','Fly-Client-IP':'203.0.113.7','X-Large':'a'.repeat(9000)}));
 }finally{await Promise.all([ingress,backend].map(server=>new Promise(resolve=>server.close(resolve))));}
});
