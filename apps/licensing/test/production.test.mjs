import {test} from 'node:test';
import {request as nodeRequest} from 'node:http';

function httpFetch(url,options={}) {
  return new Promise((resolve,reject)=>{
    const req=nodeRequest(url,{method:options.method||'GET',headers:options.headers},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:res.headers})));
    });
    req.on('error',reject);req.end(options.body);
  });
}
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LicensingService,downgradeSchemaToV1} from '../src/service.mjs';
import {createHandler} from '../src/http.mjs';
import {createRuntime} from '../src/runtime.mjs';
import {DatabaseSync} from 'node:sqlite';
import {readConfiguration} from '../src/server.mjs';
import {RequestLimiter} from '../src/security.mjs';
import {encryptedBackup,restoreBackup} from '../src/backup.mjs';

function setup(databasePath=':memory:') {
  const privateKey=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({type:'pkcs8',format:'pem'});
  let now=1000000;
  const options={databasePath,privateKey,keyID:'test',issuer:'https://license.clinic.example/',now:()=>now};
  const service=new LicensingService(options);
  const clinic=service.provisionClinic({name:'Synthetic clinic',endpoint:'https://intake.clinic.example/upload',paidThroughMilliseconds:now+3*86400000});
  service.setup(clinic.adminToken,{policy:{refreshRequests:false},usualRequest:{types:['steps'],sendAt:'07:00'}});
  const {invitationCode}=service.createInvitation(clinic.adminToken);
  const request={invitationCode,installationID:'fictional-installation',enrollmentSecret:'p'.repeat(43)};
  return {service,clinic,request,options,setTime:value=>{now=value;}};
}

test('lost response recovery is installation AND secret bound, bounded, and cannot resurrect revocation',()=>{
  const {service,clinic,request,setTime}=setup();
  try {
    const first=service.redeem(request);
    assert.equal(first.refreshToken,undefined);
    assert.equal(service.redeem(request).sponsorshipID,first.sponsorshipID);
    assert.equal(service.db.prepare('SELECT count(*) AS n FROM sponsorships').get().n,1);
    for(const changed of [{installationID:'another-installation'},{enrollmentSecret:'x'.repeat(43)}]) {
      assert.throws(()=>service.redeem({...request,...changed}),/invitation_unavailable/);
    }
    service.db.prepare('UPDATE invitations SET expires_at=0').run();
    assert.equal(service.redeem(request).sponsorshipID,first.sponsorshipID); // Already redeemed; proof-bound recovery window.
    setTime(1000000+86400000);
    assert.throws(()=>service.redeem(request),/invitation_unavailable/);
    setTime(1000000);
    service.revoke(clinic.adminToken,first.sponsorshipID);
    assert.throws(()=>service.redeem(request),/invitation_unavailable/);
    const stored=JSON.stringify(service.db.prepare('SELECT * FROM sponsorships').all());
    assert.equal(stored.includes(request.enrollmentSecret),false);
  } finally {service.close();}
});

test('control plane is absent on public handler and operator/admin rotation preserves tenant authority',async()=>{
  const {service,clinic}=setup();
  const operator='o'.repeat(43),previous='z'.repeat(43);
  const pub=createHandler(service,{operatorTokens:[operator,previous],surface:'public'});
  const control=createHandler(service,{operatorTokens:[operator,previous],surface:'control'});
  const post=(handler,path,body,token)=>handler(new Request('https://license.clinic.example'+path,{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify(body)}));
  try {
    assert.equal((await post(pub,'/v1/operator/activate',{clinicID:clinic.clinicID,paidThroughMilliseconds:9e9},operator)).status,404);
    assert.equal((await post(control,'/v2/invitations/redeem',{},operator)).status,404);
    assert.equal((await post(control,'/v1/operator/activate',{clinicID:clinic.clinicID,paidThroughMilliseconds:9e9},previous)).status,200);
    const rotated=await (await post(control,'/v1/operator/rotate-admin',{clinicID:clinic.clinicID},operator)).json();
    assert.throws(()=>service.createInvitation(clinic.adminToken),/unauthorized/);
    assert.ok(service.createInvitation(rotated.adminToken).invitationCode);
    assert.equal((await post(control,'/v1/operator/suspend',{clinicID:clinic.clinicID},operator)).status,200);
    assert.throws(()=>service.createInvitation(rotated.adminToken),/clinic_suspended/);
    assert.equal((await post(control,'/v1/operator/erase',{clinicID:clinic.clinicID},operator)).status,200);
    assert.equal(service.db.prepare('SELECT count(*) AS n FROM clinics').get().n,0);
  } finally{service.close();}
});

test('rate limiter has independent client limits, bounded storage and minute expiry',()=>{
  let now=0;
  const limiter=new RequestLimiter({now:()=>now,globalLimit:5,clientLimit:2,maximumClients:2});
  assert.ok(limiter.allow('first'));assert.ok(limiter.allow('first'));assert.equal(limiter.allow('first'),false);
  assert.ok(limiter.allow('second'));assert.equal(limiter.allow('third'),false);
  assert.equal(limiter.allow('second'),false);
  now=60000;assert.ok(limiter.allow('third'));assert.equal(limiter.clients.size,1);
  assert.equal(JSON.stringify([...limiter.clients.keys()]).includes('third'),false);
});

test('production HTTP boundary requires trusted ingress, rejects header spoofing and hides admin routes',async()=>{
  const {service,request}=setup();
  const summaries=[];
  const ingress='i'.repeat(43);
  const runtime=createRuntime(service,{operatorTokens:['o'.repeat(43)],production:true,ingressKey:ingress,
    issuer:'https://license.clinic.example/',publicPort:0,controlPort:0,onSummary:x=>summaries.push(x)});
  try {
    await runtime.start();
    const base=`http://127.0.0.1:${runtime.publicServer.address().port}`;
    const headers={'Content-Type':'application/json',Host:'license.clinic.example','X-Licensing-Ingress-Key':ingress,'X-Licensing-Client-IP':'synthetic-address'};
    assert.equal((await httpFetch(base+'/readyz')).status,403);
    assert.equal((await httpFetch(base+'/readyz',{headers})).status,200);
    assert.equal((await httpFetch(base+'/v1/operator/clinics',{method:'POST',headers,body:'{}'})).status,404);
    const response=await httpFetch(base+'/v2/invitations/redeem',{method:'POST',headers,body:JSON.stringify(request)});
    assert.equal(response.status,200);
    const control=`http://127.0.0.1:${runtime.controlServer.address().port}`;
    assert.equal((await httpFetch(control+'/v1/admin/memberships',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"after":""}'})).status,401);
  } finally{await runtime.close();service.close();}
  const summary=JSON.stringify(summaries);
  for(const secret of [ingress,request.enrollmentSecret,request.invitationCode,'synthetic-address','license.clinic.example'])assert.equal(summary.includes(secret),false);
});

test('encrypted backup restores a WAL snapshot, recovery and revocation; tampering never publishes plaintext',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'licensing-production-'));
  const {service,clinic,request,options}=setup(join(dir,'source.sqlite'));
  const key=join(dir,'backup.key'),archive=join(dir,'snapshot.hmlb'),restored=join(dir,'restored.sqlite');
  writeFileSync(key,randomBytes(32).toString('hex'),{mode:0o600});
  let reopened;
  try {
    const first=service.redeem(request);
    await encryptedBackup(options.databasePath,archive,key);
    assert.equal(readFileSync(archive).includes(Buffer.from('SQLite format')),false);
    await restoreBackup(archive,restored,key);
    reopened=new LicensingService({...options,databasePath:restored});
    assert.throws(()=>reopened.redeem(request),/invitation_unavailable/);
    assert.throws(()=>reopened.refresh({refreshToken:request.enrollmentSecret,installationID:request.installationID}),/sponsorship_inactive/);
    assert.throws(()=>reopened.createInvitation(clinic.adminToken),/unauthorized/);
    const freshAdmin=reopened.rotateAdmin(clinic.clinicID).adminToken;
    const freshInvite=reopened.createInvitation(freshAdmin).invitationCode;
    assert.notEqual(reopened.redeem({...request,invitationCode:freshInvite,enrollmentSecret:'n'.repeat(43)}).sponsorshipID,first.sponsorshipID);
    await assert.rejects(restoreBackup(archive,restored,key),/new database path/);
    const altered=readFileSync(archive);altered[20]^=1;writeFileSync(join(dir,'bad.hmlb'),altered);
    const badDestination=join(dir,'bad.sqlite');
    await assert.rejects(restoreBackup(join(dir,'bad.hmlb'),badDestination,key));
    assert.equal(existsSync(badDestination),false);
  } finally{reopened?.close();service.close();rmSync(dir,{recursive:true,force:true});}
});

test('retention removes expired recovery material and revoked memberships without reviving access',()=>{
  const {service,clinic,request,setTime}=setup();
  try {
    const first=service.redeem(request);
    service.revoke(clinic.adminToken,first.sponsorshipID);
    setTime(1000000+31*86400000);service.maintain();
    assert.equal(service.db.prepare('SELECT count(*) AS n FROM invitations').get().n,0);
    assert.equal(service.db.prepare('SELECT count(*) AS n FROM sponsorships').get().n,0);
    assert.throws(()=>service.refresh({refreshToken:request.enrollmentSecret,installationID:request.installationID}),/unauthorized/);
  } finally{service.close();}
});


test('legacy database migration preserves existing grants and refuses future formats',()=>{
  const dir=mkdtempSync(join(tmpdir(),'licensing-migration-'));
  const path=join(dir,'legacy.sqlite');
  const {service,options,clinic,request}=setup(path);
  const first=service.redeem(request);service.close();
  const db=new DatabaseSync(path);
  db.exec(`DROP TRIGGER policy_change_bumps_version; DROP INDEX sponsorship_invitation; DROP TABLE audit;
    ALTER TABLE sponsorships DROP COLUMN enrollment_invitation_hash;
    ALTER TABLE sponsorships DROP COLUMN recovery_until;
    ALTER TABLE sponsorships DROP COLUMN revoked_at;
    ALTER TABLE clinics DROP COLUMN policy_json; ALTER TABLE invitations DROP COLUMN handle;
    ALTER TABLE invitations DROP COLUMN created_at; ALTER TABLE sponsorships DROP COLUMN handle;
    ALTER TABLE sponsorships DROP COLUMN last_seen_day; ALTER TABLE sponsorships DROP COLUMN revoked_by;
    ALTER TABLE clinics DROP COLUMN usual_request_json; ALTER TABLE clinics DROP COLUMN record_url;
    ALTER TABLE invitations DROP COLUMN request_json; ALTER TABLE sponsorships DROP COLUMN request_json;
    ALTER TABLE sponsorships DROP COLUMN selection_json;
    PRAGMA user_version=0;`);db.close();
  let migrated;
  try {
    migrated=new LicensingService(options);
    assert.equal(migrated.refresh({refreshToken:request.enrollmentSecret,installationID:request.installationID}).sponsorshipID,first.sponsorshipID);
    assert.throws(()=>migrated.createInvitation(clinic.adminToken),/policy_required/,'a migrated clinic chooses a policy before inviting');
    migrated.setup(clinic.adminToken,{policy:{refreshRequests:false},usualRequest:{types:['steps'],sendAt:'07:00'}});
    assert.ok(migrated.createInvitation(clinic.adminToken).invitationCode);
    assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version,3);
    migrated.db.exec('PRAGMA user_version=99');migrated.close();migrated=null;
    assert.throws(()=>new LicensingService(options),/unsupported_database_version/);
    const future=new DatabaseSync(path);assert.equal(future.prepare('PRAGMA user_version').get().user_version,99);future.close();
  } finally {migrated?.close();rmSync(dir,{recursive:true,force:true});}
});

test('production configuration requires isolated file credentials, root HTTPS identity and separate ports',()=>{
  const dir=mkdtempSync(join(tmpdir(),'licensing-configuration-'));
  try {
    const privatePath=join(dir,'key.pem'),tokensPath=join(dir,'tokens.json'),ingressPath=join(dir,'ingress');
    writeFileSync(privatePath,'fixture-only');writeFileSync(tokensPath,JSON.stringify(['o'.repeat(43)]));writeFileSync(ingressPath,'i'.repeat(43));
    const env={LICENSING_MODE:'production',LICENSING_DATABASE:join(dir,'db.sqlite'),LICENSING_ISSUER:'https://license.clinic.example/',
      LICENSING_PRIVATE_KEY_FILE:privatePath,LICENSING_OPERATOR_TOKENS_FILE:tokensPath,LICENSING_INGRESS_KEY_FILE:ingressPath,LICENSING_KEY_ID:'test'};
    assert.equal(readConfiguration(env).production,true);
    assert.equal(readConfiguration(env).clinicHost,undefined,'no clinic host unless configured');
    const withClinic=readConfiguration({...env,LICENSING_CLINIC_HOST:'clinics.clinic.example'});
    assert.equal(withClinic.clinicHost,'clinics.clinic.example');assert.equal(withClinic.clinicPort,8794);
    for(const patch of [{LICENSING_CLINIC_HOST:'https://clinics.clinic.example'},{LICENSING_CLINIC_HOST:'clinics.clinic.example:8443'},
      {LICENSING_CLINIC_HOST:'Clinics.Clinic.example'},{LICENSING_CLINIC_HOST:'license.clinic.example'},{LICENSING_CLINIC_PORT:'8793'},{LICENSING_CLINIC_PORT:'8792'}]) {
      assert.throws(()=>readConfiguration({...env,...patch}),undefined,JSON.stringify(patch));
    }
    for(const patch of [{LICENSING_MODE:''},{LICENSING_DATABASE:'relative.sqlite'},{LICENSING_ISSUER:'http://license.clinic.example/'},
      {LICENSING_ISSUER:'https://license.clinic.example/nested/'},{LICENSING_KEY_ID:''},{LICENSING_INGRESS_KEY_FILE:''},
      {LICENSING_OPERATOR_TOKENS_FILE:'',LICENSING_OPERATOR_TOKEN:'o'.repeat(43)},{LICENSING_CONTROL_PORT:'8792'},{LICENSING_HOST:'::'}]) {
      assert.throws(()=>readConfiguration({...env,...patch}));
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});

// Schema 1 exactly as the previous (main) image creates it: the rollback target.
const V1_SCHEMA=`PRAGMA foreign_keys=ON;
  CREATE TABLE clinics (id TEXT PRIMARY KEY, name TEXT NOT NULL, endpoint TEXT NOT NULL,
    destination_id TEXT NOT NULL, policy_version INTEGER NOT NULL, paid_through INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0, admin_hash TEXT NOT NULL UNIQUE);
  CREATE TABLE invitations (token_hash TEXT PRIMARY KEY, clinic_id TEXT NOT NULL REFERENCES clinics(id),
    expires_at INTEGER NOT NULL, redeemed INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE sponsorships (id TEXT PRIMARY KEY, clinic_id TEXT NOT NULL REFERENCES clinics(id),
    installation_id TEXT NOT NULL, refresh_hash TEXT NOT NULL UNIQUE, revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
  CREATE INDEX sponsorship_clinic ON sponsorships(clinic_id);
  ALTER TABLE sponsorships ADD COLUMN enrollment_invitation_hash TEXT;
  ALTER TABLE sponsorships ADD COLUMN recovery_until INTEGER;
  ALTER TABLE sponsorships ADD COLUMN revoked_at INTEGER;
  CREATE UNIQUE INDEX sponsorship_invitation ON sponsorships(enrollment_invitation_hash);
  CREATE TABLE audit (action TEXT NOT NULL, clinic_id TEXT NOT NULL, at INTEGER NOT NULL);
  PRAGMA user_version=1;`;
const shape=path=>{const db=new DatabaseSync(path);try{
  const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(x=>x.name);
  return {version:db.prepare('PRAGMA user_version').get().user_version,
    triggers:db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger'").all().map(x=>x.name),
    indexes:db.prepare("SELECT name FROM sqlite_schema WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(x=>x.name),
    columns:Object.fromEntries(tables.map(t=>[t,db.prepare(`PRAGMA table_info(${t})`).all().map(c=>`${c.name} ${c.type} ${c.notnull} ${c.dflt_value} ${c.pk}`)]))};
}finally{db.close();}};

test('a schema-1 production database migrates to schema 3, and rolls back to schema 1 with credentials intact',()=>{
  const dir=mkdtempSync(join(tmpdir(),'licensing-v1-v2-'));
  const path=join(dir,'v1.sqlite'),reference=join(dir,'reference.sqlite');
  const privateKey=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({type:'pkcs8',format:'pem'});
  const now=50*86400000,DAY=86400000;
  const options={databasePath:path,privateKey,keyID:'test',issuer:'https://license.clinic.example/',now:()=>now};
  const sha=value=>createHash('sha256').update(value).digest('hex');
  const admin='a'.repeat(43),pending='p'.repeat(43),refresh='r'.repeat(43);
  try {
    for(const file of [path,reference]){const db=new DatabaseSync(file);db.exec(V1_SCHEMA);db.close();}
    const v1Shape=shape(reference);
    const db=new DatabaseSync(path);
    db.prepare('INSERT INTO clinics VALUES(?,?,?,?,?,?,?,?)').run('fictional-clinic','Example Clinic','https://intake.clinic.example/upload','fictional-destination',1,now+30*DAY,0,sha(admin));
    db.prepare('INSERT INTO invitations VALUES(?,?,?,?)').run(sha(pending),'fictional-clinic',now+DAY/2,0);
    db.prepare('INSERT INTO sponsorships VALUES(?,?,?,?,?,?,?,?,?)').run('fictional-sponsorship-1','fictional-clinic','fictional-installation-1',sha(refresh),0,now-10*DAY,null,null,null);
    db.close();
    let service=new LicensingService(options);
    try {
      assert.equal(service.db.prepare('PRAGMA user_version').get().user_version,3);
      assert.equal(service.refresh({refreshToken:refresh,installationID:'fictional-installation-1'}).sponsorshipID,'fictional-sponsorship-1');
      const [row]=service.memberships(admin).memberships;
      assert.match(row.handle,/^[A-Z2-9]{4}-[A-Z2-9]{4}$/,'v1 memberships get a reference');assert.equal(row.status,'connected');
      assert.equal(service.preview({invitationCode:pending}).policy,undefined,'a v1 invitation still previews, without a policy');
      const joined=service.redeem({invitationCode:pending,installationID:'fictional-installation-2',enrollmentSecret:'s'.repeat(43)});
      assert.match(service.memberships(admin).memberships.find(m=>m.sponsorshipID===joined.sponsorshipID).handle,/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      service.setup(admin,{policy:{refreshRequests:false},usualRequest:{types:['steps'],sendAt:'07:00'}});
      service.createInvitation(admin);
    } finally {service.close();}
    // Rollback: back to the exact schema-1 shape the previous image accepts, credentials kept.
    downgradeSchemaToV1(path);
    assert.deepEqual(shape(path),v1Shape);
    const rolled=new DatabaseSync(path);
    try {
      assert.equal(rolled.prepare('SELECT COUNT(*) AS n FROM sponsorships WHERE revoked=0').get().n,2);
      assert.equal(rolled.prepare('SELECT policy_version FROM clinics').get().policy_version,2,'version kept, so a re-upgrade asks for consent again');
    } finally {rolled.close();}
    assert.throws(()=>downgradeSchemaToV1(path),/unsupported_database_version/);
    service=new LicensingService(options);
    try {
      assert.equal(service.refresh({refreshToken:refresh,installationID:'fictional-installation-1'}).sponsorshipID,'fictional-sponsorship-1','re-upgrade keeps working');
    } finally {service.close();}
  } finally {rmSync(dir,{recursive:true,force:true});}
});
