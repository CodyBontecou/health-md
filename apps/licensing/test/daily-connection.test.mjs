import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { LicensingService } from '../src/service.mjs';
import { createHandler } from '../src/http.mjs';
import { loadClinicWeb } from '../src/clinic-web.mjs';
import { createFlyIngress, PATIENT_ROUTES, HEALTH_ROUTES, CLINIC_PAGES, CLINIC_ROUTES } from '../src/fly-ingress.mjs';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createClinicServer, wakeRequest } from '../../../packages/contracts/clinic-sponsorship/v1/example-clinic-server.mjs';

const DAY = 86_400_000, HOUR = 3_600_000;
const POLICY = { refreshRequests: true }, USUAL = { types: ['steps', 'sleep_total'], sendAt: '07:00' };
const SETUP = { policy: POLICY, usualRequest: USUAL }, API = 'https://intake.clinic.example/healthmd/';
function setup(start = 10 * DAY, { withPolicy = true } = {}) {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  let now = start;
  const service = new LicensingService({ databasePath: ':memory:', privateKey, keyID: 'test', issuer: 'https://licensing.healthmd.example', now: () => now });
  const clinic = service.provisionClinic({ name: 'Fictional clinic', endpoint: 'https://intake.clinic.example/upload', paidThroughMilliseconds: start + 100 * DAY });
  if (withPolicy) service.setup(clinic.adminToken, SETUP);
  return { service, clinic, privateKey, setNow: v => { now = v; }, now: () => now };
}
const secret = c => c.repeat(43);
function verifyPolicy(token, privateKey) {
  const parts = token.split('.');
  assert.equal(parts[0], 'p2');
  assert.equal(verify('sha256', Buffer.from(parts.slice(0, 3).join('.')), { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[3], 'base64url')), true);
  return JSON.parse(Buffer.from(parts[2], 'base64url'));
}

test('preview shows the clinic and its signed policy without creating a membership', () => {
  const { service, clinic, privateKey } = setup(10 * DAY, { withPolicy: false });
  try {
    assert.throws(() => service.createInvitation(clinic.adminToken), /policy_required/, 'no invitation before a policy');
    service.setup(clinic.adminToken, SETUP);
    const { invitationCode, handle, link } = service.createInvitation(clinic.adminToken);
    assert.match(handle, /^[A-HJ-NP-TV-Z2-9]{4}-[A-HJ-NP-TV-Z2-9]{4}$/);
    assert.equal(link, `https://healthmd.app/c/#${invitationCode}`);
    const preview = service.preview({ invitationCode });
    assert.equal(preview.clinicName, 'Fictional clinic');
    assert.equal(preview.endpointHost, 'intake.clinic.example');
    const claims = verifyPolicy(preview.policy, privateKey);
    assert.deepEqual(Object.keys(claims).sort(), ['audience', 'clinicID', 'destinationID', 'issuer', 'policyVersion', 'refreshRequests']);
    assert.equal(claims.audience, 'healthmd-clinic-policy');
    assert.deepEqual(preview.request, { revision: 1, types: ['sleep_total', 'steps'], sendAt: '07:00' }, 'the usual request, in catalogue order');
    assert.equal(claims.policyVersion, 2);
    assert.equal(service.db.prepare('SELECT COUNT(*) AS n FROM sponsorships').get().n, 0);
  } finally { service.close(); }
});

test('preview tells used and expired links apart; a suspended clinic reads as unavailable', () => {
  const { service, clinic, setNow, now } = setup();
  try {
    const used = service.createInvitation(clinic.adminToken);
    service.redeem({ invitationCode: used.invitationCode, installationID: 'fictional-installation', enrollmentSecret: secret('a') });
    assert.throws(() => service.preview({ invitationCode: used.invitationCode }), /invitation_used/);
    const old = service.createInvitation(clinic.adminToken);
    setNow(now() + DAY + 1);
    assert.throws(() => service.preview({ invitationCode: old.invitationCode }), /invitation_unavailable/);
    assert.throws(() => service.preview({ invitationCode: 'x'.repeat(43) }), /invitation_unavailable/);
    const fresh = service.createInvitation(clinic.adminToken);
    service.suspendClinic(clinic.clinicID);
    assert.throws(() => service.preview({ invitationCode: fresh.invitationCode }), /sponsorship_inactive/);
  } finally { service.close(); }
});

test('redeem and refresh carry a policy bound to the grant; a change bumps the version', () => {
  const { service, clinic, privateKey } = setup();
  try {
    const { invitationCode } = service.createInvitation(clinic.adminToken);
    const reply = service.redeem({ invitationCode, installationID: 'fictional-installation', enrollmentSecret: secret('b') });
    const grant = JSON.parse(Buffer.from(reply.grant.split('.')[2], 'base64url'));
    const policy = verifyPolicy(reply.policy, privateKey);
    for (const k of ['clinicID', 'destinationID', 'policyVersion']) assert.equal(policy[k], grant[k]);
    assert.equal(service.setup(clinic.adminToken, SETUP).changed, false, 'same policy keeps the version');
    const usual = service.setup(clinic.adminToken, { ...SETUP, usualRequest: { types: ['weight'], sendAt: '08:00' } });
    assert.deepEqual([usual.changed, usual.policyChanged, usual.policyVersion], [true, false, 2], 'the usual request asks nobody again');
    const changed = service.setup(clinic.adminToken, { ...SETUP, policy: { refreshRequests: false } });
    assert.equal(changed.policyVersion, 3);
    const refreshed = service.refresh({ refreshToken: secret('b'), installationID: 'fictional-installation' });
    assert.equal(JSON.parse(Buffer.from(refreshed.grant.split('.')[2], 'base64url')).policyVersion, 3);
    assert.equal(verifyPolicy(refreshed.policy, privateKey).policyVersion, 3);
  } finally { service.close(); }
});

test('an optional return link is canonicalized and signed into the policy', () => {
  const { service, clinic } = setup();
  try {
    const saved = service.setup(clinic.adminToken, { ...SETUP, policy: { ...POLICY, returnURL: 'https://Portal.Clinic.example/patients', api: 'https://Intake.Clinic.example/healthmd' } });
    assert.equal(saved.policy.returnURL, 'https://portal.clinic.example/patients');
    assert.equal(saved.policy.api, API, 'the API base always ends in a slash');
    assert.deepEqual(service.setup(clinic.adminToken, { ...SETUP, policy: { ...POLICY, returnURL: '', api: '' } }).policy, POLICY, 'empty clears them');
  } finally { service.close(); }
});

test('policy validation rejects anything outside the contract', () => {
  const { service, clinic } = setup();
  try {
    const refuse = body => assert.throws(() => service.setup(clinic.adminToken, body), /invalid_request/, JSON.stringify(body));
    for (const policy of [null, [], { ...POLICY, extra: 1 }, { refreshRequests: 'yes' }, {}, { ...POLICY, returnURL: 'http://portal.clinic.example/' },
      { ...POLICY, returnURL: 'https://portal.clinic.example/?x=1' }, { ...POLICY, api: 'http://intake.clinic.example/' }, { ...POLICY, api: 'https://u@intake.clinic.example/' }]) refuse({ ...SETUP, policy });
    for (const usualRequest of [null, { ...USUAL, types: [] }, { ...USUAL, types: ['heart_rate'] }, { ...USUAL, types: ['steps', 'steps'] }, { ...USUAL, sendAt: '7:00' },
      { ...USUAL, sendAt: '24:00' }, { ...USUAL, revision: 3 }, { types: ['steps'] }]) refuse({ ...SETUP, usualRequest });
    for (const recordURL of ['https://records.clinic.example/', 'http://records.clinic.example/{recordID}', 'https://{recordID}.example/', 'https://u:p@records.clinic.example/{recordID}',
      'javascript:alert({recordID})', 'https://records.clinic.example/{recordID}/{recordID}', 7]) refuse({ ...SETUP, recordURL });
    const recordURL = 'https://records.clinic.example/open?patient={recordID}';
    assert.equal(service.setup(clinic.adminToken, { ...SETUP, recordURL }).recordURL, recordURL);
  } finally { service.close(); }
});

test('memberships show handle and a derived status only; last seen is kept by day and never shown', () => {
  const { service, clinic, setNow, now } = setup();
  try {
    const start = now();
    const make = c => { const inv = service.createInvitation(clinic.adminToken); return { inv, ...service.redeem({ invitationCode: inv.invitationCode, installationID: `fictional-${c}`.padEnd(16, 'x'), enrollmentSecret: secret(c) }) }; };
    const a = make('a'), b = make('b'), c = make('c'), d = make('d');
    setNow(start + 5 * DAY + 13 * HOUR + 25 * 60_000);
    service.refresh({ refreshToken: secret('a'), installationID: 'fictional-a'.padEnd(16, 'x') });
    assert.equal(service.db.prepare('SELECT last_seen_day FROM sponsorships WHERE id=?').get(a.sponsorshipID).last_seen_day,
      start + 5 * DAY, 'stored at the start of the UTC day');
    service.disconnect({ refreshToken: secret('c'), installationID: 'fictional-c'.padEnd(16, 'x') });
    service.revoke(clinic.adminToken, d.sponsorshipID);
    const reply = service.memberships(clinic.adminToken);
    const rows = Object.fromEntries(reply.memberships.map(m => [m.sponsorshipID, m]));
    for (const m of reply.memberships) {
      assert.deepEqual(Object.keys(m).sort(), ['createdAtMilliseconds', 'endedAtMilliseconds', 'handle', 'request', 'revoked', 'selection', 'sponsorshipID', 'status']);
      if (m.endedAtMilliseconds !== null) assert.equal(m.endedAtMilliseconds % DAY, 0, 'end date by day');
    }
    assert.equal(rows[a.sponsorshipID].status, 'connected');
    assert.equal(rows[a.sponsorshipID].handle, a.inv.handle);
    assert.equal(rows[b.sponsorshipID].status, 'not_checking_in');
    assert.equal(rows[c.sponsorshipID].status, 'left');
    assert.equal(rows[d.sponsorshipID].status, 'removed');
    service.createInvitation(clinic.adminToken);
    setNow(now() - 2 * DAY); service.createInvitation(clinic.adminToken); setNow(start + 5 * DAY + 25 * 60_000);
    const list = service.invitations(clinic.adminToken).invitations.map(x => x.status).sort();
    assert.deepEqual(list, ['expired', 'waiting']);
    const summary = service.clinicSummary(clinic.adminToken);
    assert.equal(summary.connectedCount, 2);
    assert.equal(JSON.stringify(summary).includes('fictional-a'), false, 'installation IDs never reach the clinic');
  } finally { service.close(); }
});

test('removing a patient again keeps the first end time, so the 30-day deletion clock never restarts', () => {
  const { service, clinic, setNow, now } = setup();
  try {
    const start = now();
    const join = c => { const inv = service.createInvitation(clinic.adminToken);
      return service.redeem({ invitationCode: inv.invitationCode, installationID: `fictional-${c}`.padEnd(16, 'x'), enrollmentSecret: secret(c) }); };
    const removed = join('r'), left = join('l');
    service.revoke(clinic.adminToken, removed.sponsorshipID);
    service.disconnect({ refreshToken: secret('l'), installationID: 'fictional-l'.padEnd(16, 'x') });
    const endedAt = id => service.db.prepare('SELECT revoked_at, revoked_by FROM sponsorships WHERE id=?').get(id);
    setNow(start + 20 * DAY);
    service.revoke(clinic.adminToken, removed.sponsorshipID);
    service.revoke(clinic.adminToken, left.sponsorshipID);
    assert.deepEqual({ ...endedAt(removed.sponsorshipID) }, { revoked_at: start, revoked_by: 'clinic' });
    assert.deepEqual({ ...endedAt(left.sponsorshipID) }, { revoked_at: start, revoked_by: 'patient' });
    assert.throws(() => service.revoke(clinic.adminToken, 'unknown-sponsorship-id'), /not_found/);
    setNow(start + 30 * DAY + 1);
    service.maintain();
    assert.equal(service.db.prepare('SELECT COUNT(*) AS n FROM sponsorships').get().n, 0, 'deleted 30 days after the first end');
  } finally { service.close(); }
});

test('invitation links use the configured base', () => {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const options = { databasePath: ':memory:', privateKey, keyID: 'test', issuer: 'https://licensing.healthmd.example', now: () => 10 * DAY };
  for (const bad of ['http://staging.healthmd.example/c/', 'https://staging.healthmd.example/c', 'https://staging.healthmd.example/c/?x=1'])
    assert.throws(() => new LicensingService({ ...options, invitationBaseURL: bad }), /invalid_request/, bad);
  const service = new LicensingService({ ...options, invitationBaseURL: 'https://staging.healthmd.example/c/' });
  try {
    const clinic = service.provisionClinic({ name: 'Fictional clinic', endpoint: 'https://intake.clinic.example/upload', paidThroughMilliseconds: 100 * DAY });
    service.setup(clinic.adminToken, SETUP);
    const { link, invitationCode } = service.createInvitation(clinic.adminToken);
    assert.equal(link, `https://staging.healthmd.example/c/#${invitationCode}`);
  } finally { service.close(); }
});

test('clinic pages are control-only, CSP-locked, and only their own origin may call admin routes', async () => {
  const { service, clinic } = setup();
  const operatorTokens = ['o'.repeat(43)];
  const origin = 'http://127.0.0.1:8793';
  try {
    const control = createHandler(service, { operatorTokens, surface: 'control', clinicWeb: loadClinicWeb(), clinicWebOrigin: origin });
    const pub = createHandler(service, { operatorTokens, surface: 'public', clinicWeb: loadClinicWeb(), clinicWebOrigin: origin });
    const page = await control(new Request('http://localhost/clinic/'));
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal((await pub(new Request('http://localhost/clinic/'))).status, 404);
    const call = (handler, o) => handler(new Request('http://localhost/v1/admin/clinic', { method: 'POST', body: '{}',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clinic.adminToken}`, ...(o ? { Origin: o } : {}) } }));
    assert.equal((await call(control, origin)).status, 200);
    assert.equal((await call(control, 'https://evil.example')).status, 403);
    assert.equal((await call(pub, origin)).status, 403);
    assert.equal((await call(pub)).status, 404);
    const preview = await pub(new Request('http://localhost/v2/invitations/preview', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invitationCode: 'x'.repeat(43) }) }));
    assert.equal(preview.status, 403);
  } finally { service.close(); }
});

test('the public ingress forwards preview but no admin route', async () => {
  const ingress = createFlyIngress({ issuer: 'https://licensing.healthmd.example/', ingressKey: 'i'.repeat(43), backendPort: 1 });
  await new Promise(r => ingress.listen(0, '127.0.0.1', r));
  try {
    const port = ingress.address().port;
    const post = path => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    assert.equal((await post('/v1/admin/clinic')).status, 404);
    assert.equal((await post('/v2/invitations/preview')).status, 403, 'known patient route, refused only for the missing Fly client IP');
  } finally { ingress.close(); }
});

test('redeem with expectedPolicyVersion refuses a policy changed after the preview, and creates nothing', async () => {
  const { service, clinic, privateKey } = setup();
  const handler = createHandler(service, { operatorTokens: ['o'.repeat(43)], surface: 'public' });
  const post = body => handler(new Request('http://localhost/v2/invitations/redeem', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  try {
    const { invitationCode } = service.createInvitation(clinic.adminToken);
    const previewed = verifyPolicy(service.preview({ invitationCode }).policy, privateKey);
    service.setup(clinic.adminToken, { ...SETUP, policy: { ...POLICY, api: API } });
    const request = { invitationCode, installationID: 'fictional-installation', enrollmentSecret: secret('e'), expectedPolicyVersion: previewed.policyVersion };
    const refused = await post(request);
    assert.equal(refused.status, 409);
    const body = await refused.json();
    assert.equal(body.error, 'policy_changed');
    const current = verifyPolicy(body.policy, privateKey);
    assert.equal(current.policyVersion, previewed.policyVersion + 1);
    assert.equal(current.api, API);
    assert.equal(service.db.prepare('SELECT COUNT(*) AS n FROM sponsorships').get().n, 0, 'no membership');
    assert.equal(service.preview({ invitationCode }).clinicName, 'Fictional clinic', 'the link still works');
    for (const bad of [0, -1, 1.5, '3', null]) assert.equal((await post({ ...request, expectedPolicyVersion: bad })).status, 400, String(bad));
    // The patient reviews again and agrees to the current version.
    const accepted = await post({ ...request, expectedPolicyVersion: current.policyVersion });
    assert.equal(accepted.status, 200);
    // Recovery with the same proof is checked the same way.
    service.setup(clinic.adminToken, SETUP);
    assert.equal((await post({ ...request, expectedPolicyVersion: current.policyVersion })).status, 409);
    // Phones from before revision 2 omit the field and still redeem.
    const older = service.createInvitation(clinic.adminToken);
    const { expectedPolicyVersion, ...legacy } = { ...request, invitationCode: older.invitationCode, enrollmentSecret: secret('f') };
    assert.equal((await post(legacy)).status, 200);
  } finally { service.close(); }
});

test('the database refuses a policy content change that keeps the version', () => {
  const { service, clinic } = setup();
  try {
    assert.throws(() => service.db.prepare('UPDATE clinics SET policy_json=? WHERE id=?')
      .run(JSON.stringify({ refreshRequests: false }), clinic.clinicID), /policy_version_required/);
  } finally { service.close(); }
});

test('the Caddy ingress forwards exactly the paths the Fly ingress forwards', () => {
  const caddy = readFileSync(new URL('../deploy/Caddyfile', import.meta.url), 'utf8');
  const matchers = [...caddy.matchAll(/^\s*@public\s+path\s+(.+)$/gm)];
  assert.equal(matchers.length, 1, 'one @public matcher');
  assert.deepEqual(matchers[0][1].trim().split(/\s+/).sort(), [...PATIENT_ROUTES, ...HEALTH_ROUTES].sort());
  // The clinic host site: GET pages + health, POST clinic-admin routes, same as the Fly ingress.
  const block = name => new RegExp(`@${name}\\s*\\{([^}]*)\\}`).exec(caddy)?.[1] ?? '';
  const paths = name => /path\s+(.+)/.exec(block(name))[1].trim().split(/\s+/).sort();
  assert.match(block('pages'), /method GET/); assert.match(block('admin'), /method POST/);
  assert.deepEqual(paths('pages'), [...CLINIC_PAGES, '/clinic/c/*', ...HEALTH_ROUTES].sort());
  assert.deepEqual(paths('admin'), [...CLINIC_ROUTES].sort());
});

test('a request per patient: changes reach that phone only, and the clinic sees what the patient chose', () => {
  const { service, clinic } = setup();
  try {
    const install = c => `fictional-${c}`.padEnd(16, 'x');
    const join = (c, request) => { const inv = service.createInvitation(clinic.adminToken, request ? { request } : {});
      return { ...inv, reply: service.redeem({ invitationCode: inv.invitationCode, installationID: install(c), enrollmentSecret: secret(c) }) }; };
    const a = join('a'), b = join('b', { types: ['weight'], sendAt: '09:15' });
    assert.deepEqual(a.reply.request, { revision: 1, types: ['sleep_total', 'steps'], sendAt: '07:00' });
    assert.deepEqual(b.reply.request, { revision: 1, types: ['weight'], sendAt: '09:15' });
    const auth = c => ({ refreshToken: secret(c), installationID: install(c) });
    const version = service.clinicSummary(clinic.adminToken).policyVersion;
    const next = { types: ['steps', 'sleep_total', 'blood_glucose'], sendAt: '07:00' };
    assert.deepEqual(service.setRequest(clinic.adminToken, { reference: a.handle, request: next }),
      { changed: true, request: { revision: 2, types: ['sleep_total', 'steps', 'blood_glucose'], sendAt: '07:00' } });
    assert.equal(service.setRequest(clinic.adminToken, { reference: a.handle, request: next }).changed, false);
    assert.equal(service.refresh(auth('a')).request.revision, 2);
    assert.equal(service.refresh(auth('b')).request.revision, 1, 'nobody else is touched');
    assert.equal(service.clinicSummary(clinic.adminToken).policyVersion, version, 'consent stays valid');
    // The patient turns steps off and adds weight; reported against the revision they saw.
    service.select({ ...auth('a'), selection: { requestRevision: 1, types: ['weight', 'sleep_total'], declined: ['steps'], sendAt: '08:00', platform: 'ios' } });
    const row = service.memberships(clinic.adminToken).memberships.find(m => m.handle === a.handle);
    assert.deepEqual(row.selection, { requestRevision: 1, types: ['sleep_total', 'weight'], declined: ['steps'], sendAt: '08:00', platform: 'ios' });
    service.select({ ...auth('a'), selection: { requestRevision: 2, types: [], declined: [], sendAt: '08:00', platform: 'ios' } });
    for (const bad of [{ requestRevision: 3, types: [], declined: [], sendAt: '08:00', platform: 'ios' }, { requestRevision: 1, types: ['nope'], declined: [], sendAt: '08:00', platform: 'ios' }, { requestRevision: 1, types: [], declined: [], sendAt: '08:00' }, { requestRevision: 1, types: ['steps'], declined: ['steps'], sendAt: '08:00', platform: 'ios' }])
      assert.throws(() => service.select({ ...auth('a'), selection: bad }), /invalid_request/);
    assert.throws(() => service.select({ refreshToken: secret('b'), installationID: install('a'), selection: row.selection }), /unauthorized/);
    // A waiting invitation can still be changed; another clinic can change nothing.
    const waiting = service.createInvitation(clinic.adminToken);
    service.setRequest(clinic.adminToken, { reference: waiting.handle, request: { types: ['hrv'], sendAt: '07:00' } });
    assert.deepEqual(service.preview(waiting).request.types, ['hrv']);
    const other = service.provisionClinic({ name: 'Other clinic', endpoint: 'https://other.example/', paidThroughMilliseconds: 100 * DAY });
    assert.throws(() => service.setRequest(other.adminToken, { reference: a.handle, request: next }), /not_found/);
    // Ending a connection forgets what was asked and chosen.
    service.disconnect(auth('a'));
    const ended = service.db.prepare('SELECT request_json,selection_json FROM sponsorships WHERE handle=?').get(a.handle);
    assert.deepEqual({ ...ended }, { request_json: null, selection_json: null });
    assert.throws(() => service.setRequest(clinic.adminToken, { reference: a.handle, request: next }), /not_found/);
    assert.throws(() => service.select({ ...auth('a'), selection: row.selection }), /sponsorship_inactive/);
  } finally { service.close(); }
});

test('with a clinic server, licensing holds no request for new patients and keeps serving the old ones', () => {
  const { service, clinic, privateKey } = setup();
  try {
    const before = service.createInvitation(clinic.adminToken);
    const old = service.redeem({ invitationCode: before.invitationCode, installationID: 'fictional-installation', enrollmentSecret: secret('o') });
    service.setup(clinic.adminToken, { ...SETUP, policy: { ...POLICY, api: API } });
    assert.throws(() => service.createInvitation(clinic.adminToken, { request: USUAL }), /request_on_clinic_server/);
    const inv = service.createInvitation(clinic.adminToken), preview = service.preview(inv);
    assert.equal(preview.request, undefined);
    assert.equal(verifyPolicy(preview.policy, privateKey).api, API);
    const auth = { refreshToken: secret('n'), installationID: 'fictional-installation-2' };
    assert.equal(service.redeem({ invitationCode: inv.invitationCode, installationID: auth.installationID, enrollmentSecret: auth.refreshToken }).request, undefined);
    assert.throws(() => service.setRequest(clinic.adminToken, { reference: inv.handle, request: USUAL }), /request_on_clinic_server/);
    assert.throws(() => service.select({ ...auth, selection: { requestRevision: 1, types: [], declined: [], sendAt: '07:00', platform: 'ios' } }), /request_not_held/);
    assert.equal(old.request.revision, 1);
    assert.equal(service.setRequest(clinic.adminToken, { reference: before.handle, request: { types: ['weight'], sendAt: '07:00' } }).request.revision, 2);
  } finally { service.close(); }
});

test('a clinic page may reach its own patient API and no other origin', async () => {
  const { service, clinic } = setup();
  const operatorTokens = ['o'.repeat(43)];
  try {
    const handler = surface => createHandler(service, { operatorTokens, surface, clinicWeb: loadClinicWeb(), clinicWebOrigin: 'https://clinics.healthmd.example' });
    const get = (path, surface = 'clinic') => handler(surface)(new Request(`http://localhost${path}`));
    const connect = async path => /connect-src ([^;]+);/.exec((await get(path)).headers.get('content-security-policy'))[1];
    const page = `/clinic/c/${clinic.clinicID}/`;
    assert.equal(await connect(page), "'self'", 'no clinic server yet');
    service.setup(clinic.adminToken, { ...SETUP, policy: { ...POLICY, api: API } });
    assert.equal(await connect(page), "'self' https://intake.clinic.example");
    assert.equal(await connect('/clinic/'), "'self'", 'the sign-in page reaches nothing else');
    assert.equal((await get('/clinic/c/00000000-0000-0000-0000-000000000000/')).status, 404);
    assert.equal((await get(page, 'public')).status, 404);
    assert.equal((await get('/clinic/data-types.json')).status, 200);
  } finally { service.close(); }
});

test('the example clinic server follows the contract: staff key, phone key, CORS and revisions', async () => {
  const origin = 'https://clinics.healthmd.example', staffKey = 's'.repeat(43);
  const { server, patientForUpload } = createClinicServer({ staffKey, pagesOrigin: origin });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const fixtures = JSON.parse(readFileSync(new URL('../../../packages/contracts/clinic-sponsorship/v1/policy-digest-fixtures.json', import.meta.url)));
  const [phone, stranger] = fixtures.request_keys, [uploader, otherUploader] = fixtures.upload_keys;
  const call = async (method, path, key, body, from) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/healthmd/${path}`, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(from ? { Origin: from } : {}) }, body: body && JSON.stringify(body) });
    return { status: res.status, cors: res.headers.get('access-control-allow-origin'), body: await res.json() };
  };
  try {
    const put = body => call('PUT', 'patients/K7Q2-M4XP', staffKey, body, origin);
    const saved = await put({ name: 'Avery Testa', birthDate: '1968-03-04', recordID: 'EX-10482', request: USUAL, requestKeyHash: phone.requestKeyHash, uploadKeyHash: uploader.uploadKeyHash });
    assert.equal(saved.status, 200); assert.equal(saved.cors, origin);
    assert.equal(saved.body.patient.requestKeyHash, undefined, 'the key hash never comes back');
    assert.equal(saved.body.patient.uploadKeyHash, undefined);
    assert.equal((await call('GET', 'patients', staffKey, undefined, 'https://evil.example')).cors, null);
    assert.equal((await call('GET', 'patients', phone.requestKey)).status, 401, 'a phone cannot list patients');
    assert.deepEqual((await call('GET', 'request', phone.requestKey)).body, { request: { revision: 1, ...USUAL } });
    assert.equal((await call('GET', 'request', stranger.requestKey)).status, 401);
    assert.equal((await put({ request: { ...USUAL, types: [...USUAL.types].reverse() } })).body.patient.request.revision, 1, 'order is not a change');
    assert.equal((await put({ request: { ...USUAL, types: ['weight'] } })).body.patient.request.revision, 2);
    assert.equal((await put({ requestKeyHash: stranger.requestKeyHash })).status, 409, 'a key is set once');
    assert.equal((await call('PUT', 'selection', phone.requestKey, { requestRevision: 3, types: [], declined: [], sendAt: '07:00', platform: 'ios' })).status, 400);
    assert.equal((await call('PUT', 'selection', phone.requestKey, { requestRevision: 2, types: ['weight', 'hrv'], declined: [], sendAt: '07:30', platform: 'ios' })).status, 200);
    const upload = key => fetch(`http://127.0.0.1:${server.address().port}/upload`, { method: 'POST', headers: key ? { Authorization: `Bearer ${key}` } : {}, body: '{"synthetic":true}' }).then(r => r.status);
    assert.equal((await put({ uploadKeyHash: otherUploader.uploadKeyHash })).status, 409, 'an upload key is set once');
    for (const key of [undefined, otherUploader.uploadKey, phone.requestKey]) assert.equal(await upload(key), 401, 'only this patient’s upload key');
    assert.equal((await call('GET', 'request', uploader.uploadKey)).status, 401, 'an upload key reads nothing');
    assert.equal((await call('GET', 'patients', staffKey)).body.patients[0].lastReceivedAt, null);
    assert.equal(patientForUpload(uploader.uploadKey), 'K7Q2-M4XP');
    assert.equal(await upload(uploader.uploadKey), 200);
    const [row] = (await call('GET', 'patients', staffKey)).body.patients;
    assert.deepEqual(row.selection, { requestRevision: 2, types: ['weight', 'hrv'], declined: [], sendAt: '07:30', platform: 'ios' });
    assert.ok(row.lastReceivedAt);
  } finally { server.close(); }
});

test('the example clinic server keeps a phone’s doorbell, rings it and forgets it when revoked', async () => {
  const read = name => JSON.parse(readFileSync(new URL(`../../../packages/contracts/clinic-sponsorship/v1/${name}`, import.meta.url)));
  const doorbells = read('sync-doorbell-fixtures.json'), [uploader, stranger] = read('policy-digest-fixtures.json').upload_keys;
  const { headers, body: enroll } = doorbells.enrollMessage, revoke = doorbells.revokeMessage.body, expected = doorbells.wakeRequest.body;
  assert.deepEqual(wakeRequest(enroll, expected.nonce, expected.timestamp), expected, 'the contract’s signature vector');
  const rings = []; let answer = 200;
  const wake = createServer(async (req, res) => { let text = ''; for await (const c of req) text += c; rings.push([req.method, req.url, JSON.parse(text)]); res.writeHead(answer).end('{}'); });
  await new Promise(r => wake.listen(0, '127.0.0.1', r));
  const wakeService = `http://127.0.0.1:${wake.address().port}`, reference = 'K7Q2-M4XP';
  const { server, save, patients, askForFreshData } = createClinicServer({ staffKey: 's'.repeat(43), wakeService });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const send = (body, key = uploader.uploadKey) => fetch(`http://127.0.0.1:${server.address().port}/upload`, { method: 'POST', headers: { ...headers, Authorization: `Bearer ${key}` }, body: JSON.stringify(body) }).then(r => r.status);
  const on = { ...enroll, wakeService };
  try {
    save(reference, { name: 'Avery Testa', uploadKeyHash: uploader.uploadKeyHash });
    assert.equal(await askForFreshData(reference), false, 'requests start off');
    assert.equal(await send(on, stranger.uploadKey), 401);
    assert.equal(await send({ ...on, wakeService: 'https://evil.example' }), 400, 'never rings an address a message names');
    assert.equal(await send(on), 200);
    assert.equal(patients.get(reference).lastReceivedAt, null, 'a doorbell is not health data');
    assert.equal(await askForFreshData(reference), true);
    const [[method, path, { nonce, timestamp, ...rest }]] = rings;
    assert.deepEqual([method, path], ['POST', '/wake/request']);
    assert.deepEqual({ nonce, timestamp, ...rest }, wakeRequest(enroll, nonce, timestamp));
    answer = 429; await assert.rejects(askForFreshData(reference), /429/);
    assert.equal(await send({ ...revoke, wakeId: 'another' }), 200);
    answer = 200; assert.equal(await askForFreshData(reference), true, 'revoking an older doorbell keeps this one');
    assert.equal(await send(revoke), 200);
    assert.equal(await askForFreshData(reference), false);
    await send(on); answer = 404;
    assert.equal(await askForFreshData(reference), false, 'the wake service no longer knows it');
    const before = rings.length; await askForFreshData(reference);
    assert.equal(rings.length, before, 'a forgotten doorbell is not rung again');
  } finally { server.close(); wake.close(); }
});

test('the clinic page makes the same key hashes as the phones', async () => {
  const page = readFileSync(new URL('../clinic-web/app.js', import.meta.url), 'utf8');
  const source = /const sha256 = [\s\S]*?const requestKeyHash = .*\n/.exec(page)[0];
  const hashes = new Function(`${source}; return { requestKeyHash, uploadKeyHash };`)();
  const fixtures = JSON.parse(readFileSync(new URL('../../../packages/contracts/clinic-sponsorship/v1/policy-digest-fixtures.json', import.meta.url)));
  for (const x of fixtures.request_keys) assert.equal(await hashes.requestKeyHash(x.invitationCode), x.requestKeyHash);
  for (const x of fixtures.upload_keys) assert.equal(await hashes.uploadKeyHash(x.invitationCode), x.uploadKeyHash);
});

test('the clinic page never prints an empty count as a stray 0', () => {
  // h() skips null and false children only, so an unguarded `list.length && [...]` shows "0".
  const page = readFileSync(new URL('../clinic-web/app.js', import.meta.url), 'utf8');
  assert.deepEqual(page.match(/\w+\.length && [[`'h(].*/g), null);
});

test('the clinic page shows the UTC day a connection ended, not the local day before', () => {
  const page = readFileSync(new URL('../clinic-web/app.js', import.meta.url), 'utf8');
  const format = /\$\{(\w+)\(p\.ended\)\}/.exec(page)[1], zone = process.env.TZ;
  const source = page.match(/^const (?:utcDay|day)(?:Format)? = .*$/gm).join('\n');
  try {
    process.env.TZ = 'America/Sao_Paulo';
    assert.match(new Function(`${source}; return ${format};`)()(Date.UTC(2026, 11, 29)), /29/);
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});

test('the data type list matches the shared metric registry', () => {
  const run = spawnSync(process.execPath, [new URL('../../../packages/contracts/clinic-sponsorship/v1/generate-data-types.mjs', import.meta.url).pathname, '--check'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('lab results: the fixtures match the reference, and nothing that names a person is sent', () => {
  const run = spawnSync(process.execPath, [new URL('../../../packages/contracts/clinic-sponsorship/v1/lab-results.mjs', import.meta.url).pathname, '--check'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const { cases } = JSON.parse(readFileSync(new URL('../../../packages/contracts/clinic-sponsorship/v1/lab-results-fixtures.json', import.meta.url)));
  assert.doesNotMatch(JSON.stringify(cases.map(x => x.expected)), /Alex|Sample|MRN|Patient|fhir\.example/);
});

test('a clinic can ask for lab results but never for raw medical records', () => {
  const { types, groups } = JSON.parse(readFileSync(new URL('../clinic-web/data-types.json', import.meta.url)));
  assert.deepEqual(types.filter(x => /clinical_|medical_resources|cda_|verifiable/.test(x.id)).map(x => x.id), ['clinical_lab_result_records']);
  assert.equal(groups.find(x => x.id === 'labs').private, true);
});

test('the example server keeps one lab result per id, the newest message winning', async () => {
  const { server, save, labs } = createClinicServer({ staffKey: 's'.repeat(43) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const key = 'u'.repeat(43), id = 'r'.repeat(22);
    save('K7Q2-M4XP', { uploadKeyHash: createHash('sha256').update(key).digest('hex') });
    const send = (exported_at, results, bearer = key) => fetch(`http://127.0.0.1:${server.address().port}/upload`, { method: 'POST',
      headers: { Authorization: `Bearer ${bearer}`, 'X-HealthMd-Message': 'clinic-lab-results.v1' },
      body: JSON.stringify({ type: 'healthmd.clinic_lab_results', version: 1, exported_at, results }) }).then(r => r.status);
    assert.equal(await send('2026-12-30T12:00:00Z', [{ id, value: 2 }]), 200);
    assert.equal(await send('2026-12-29T12:00:00Z', [{ id, value: 1 }]), 200, 'a late older message');
    assert.equal(await send('2026-12-31T12:00:00Z', []), 200, 'absence');
    assert.deepEqual(labs.get('K7Q2-M4XP').get(id).result, { id, value: 2 });
    assert.equal(await send('2026-12-31T12:00:00Z', [{ id: 'short' }]), 400);
    assert.equal(await send('2026-12-31T12:00:00Z', [], 'x'.repeat(43)), 401);
  } finally { server.close(); }
});
