import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { LicensingService } from '../src/service.mjs';
import { createHandler } from '../src/http.mjs';
import { loadClinicWeb } from '../src/clinic-web.mjs';
import { createFlyIngress, PATIENT_ROUTES, HEALTH_ROUTES, CLINIC_PAGES, CLINIC_ROUTES } from '../src/fly-ingress.mjs';
import { readFileSync } from 'node:fs';

const DAY = 86_400_000, HOUR = 3_600_000;
const POLICY = { data: ['steps', 'sleep'], sendAt: '07:00', patientMayChange: false, refreshRequests: true, locale: 'pt-BR' };
function setup(start = 10 * DAY, { withPolicy = true } = {}) {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  let now = start;
  const service = new LicensingService({ databasePath: ':memory:', privateKey, keyID: 'test', issuer: 'https://licensing.healthmd.example', now: () => now });
  const clinic = service.provisionClinic({ name: 'Fictional clinic', endpoint: 'https://intake.clinic.example/upload', paidThroughMilliseconds: start + 100 * DAY });
  if (withPolicy) service.setPolicy(clinic.adminToken, POLICY);
  return { service, clinic, privateKey, setNow: v => { now = v; }, now: () => now };
}
const secret = c => c.repeat(43);
function verifyPolicy(token, privateKey) {
  const parts = token.split('.');
  assert.equal(parts[0], 'p1');
  assert.equal(verify('sha256', Buffer.from(parts.slice(0, 3).join('.')), { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[3], 'base64url')), true);
  return JSON.parse(Buffer.from(parts[2], 'base64url'));
}

test('preview shows the clinic and its signed policy without creating a membership', () => {
  const { service, clinic, privateKey } = setup(10 * DAY, { withPolicy: false });
  try {
    assert.throws(() => service.createInvitation(clinic.adminToken), /policy_required/, 'no invitation before a policy');
    service.setPolicy(clinic.adminToken, POLICY);
    const { invitationCode, handle, link } = service.createInvitation(clinic.adminToken);
    assert.match(handle, /^[A-HJ-NP-TV-Z2-9]{4}-[A-HJ-NP-TV-Z2-9]{4}$/);
    assert.equal(link, `https://healthmd.app/c/#${invitationCode}`);
    const preview = service.preview({ invitationCode });
    assert.equal(preview.clinicName, 'Fictional clinic');
    assert.equal(preview.endpointHost, 'intake.clinic.example');
    const claims = verifyPolicy(preview.policy, privateKey);
    assert.deepEqual(Object.keys(claims).sort(), ['audience', 'clinicID', 'data', 'destinationID', 'issuer', 'locale', 'patientMayChange', 'policyVersion', 'refreshRequests', 'sendAt']);
    assert.equal(claims.audience, 'healthmd-clinic-policy');
    assert.deepEqual(claims.data, ['sleep', 'steps'], 'canonical order');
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
    assert.equal(service.setPolicy(clinic.adminToken, POLICY).changed, false, 'same policy keeps the version');
    const changed = service.setPolicy(clinic.adminToken, { ...POLICY, data: ['steps', 'sleep', 'workouts'] });
    assert.equal(changed.policyVersion, 3);
    const refreshed = service.refresh({ refreshToken: secret('b'), installationID: 'fictional-installation' });
    assert.equal(JSON.parse(Buffer.from(refreshed.grant.split('.')[2], 'base64url')).policyVersion, 3);
    assert.equal(verifyPolicy(refreshed.policy, privateKey).policyVersion, 3);
  } finally { service.close(); }
});

test('an optional return link is canonicalized and signed into the policy', () => {
  const { service, clinic } = setup();
  try {
    const saved = service.setPolicy(clinic.adminToken, { ...POLICY, returnURL: 'https://Portal.Clinic.example/patients' });
    assert.equal(saved.policy.returnURL, 'https://portal.clinic.example/patients');
    assert.equal(service.setPolicy(clinic.adminToken, { ...POLICY, returnURL: '' }).policy.returnURL, undefined, 'empty clears it');
  } finally { service.close(); }
});

test('policy validation rejects anything outside the contract', () => {
  const { service, clinic } = setup();
  try {
    for (const bad of [null, [], { ...POLICY, extra: 1 }, { ...POLICY, data: [] }, { ...POLICY, data: ['blood_glucose'] },
      { ...POLICY, data: ['steps', 'steps'] }, { ...POLICY, sendAt: '7:00' }, { ...POLICY, sendAt: '24:00' },
      { ...POLICY, patientMayChange: 'yes' }, { ...POLICY, locale: 'fr' }, { ...POLICY, returnURL: 'http://portal.clinic.example/' },
      { ...POLICY, returnURL: 'https://portal.clinic.example/?x=1' }, { ...POLICY, returnURL: 'https://u@portal.clinic.example/' }]) {
      assert.throws(() => service.setPolicy(clinic.adminToken, bad), /invalid_request/, JSON.stringify(bad));
    }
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
      assert.deepEqual(Object.keys(m).sort(), ['createdAtMilliseconds', 'endedAtMilliseconds', 'handle', 'revoked', 'sponsorshipID', 'status']);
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
    service.setPolicy(clinic.adminToken, POLICY);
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
    service.setPolicy(clinic.adminToken, { ...POLICY, data: ['steps', 'sleep', 'heart_rate'] });
    const request = { invitationCode, installationID: 'fictional-installation', enrollmentSecret: secret('e'), expectedPolicyVersion: previewed.policyVersion };
    const refused = await post(request);
    assert.equal(refused.status, 409);
    const body = await refused.json();
    assert.equal(body.error, 'policy_changed');
    const current = verifyPolicy(body.policy, privateKey);
    assert.equal(current.policyVersion, previewed.policyVersion + 1);
    assert.deepEqual(current.data, ['sleep', 'heart_rate', 'steps']);
    assert.equal(service.db.prepare('SELECT COUNT(*) AS n FROM sponsorships').get().n, 0, 'no membership');
    assert.equal(service.preview({ invitationCode }).clinicName, 'Fictional clinic', 'the link still works');
    for (const bad of [0, -1, 1.5, '3', null]) assert.equal((await post({ ...request, expectedPolicyVersion: bad })).status, 400, String(bad));
    // The patient reviews again and agrees to the current version.
    const accepted = await post({ ...request, expectedPolicyVersion: current.policyVersion });
    assert.equal(accepted.status, 200);
    // Recovery with the same proof is checked the same way.
    service.setPolicy(clinic.adminToken, POLICY);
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
      .run(JSON.stringify({ ...POLICY, sendAt: '08:00' }), clinic.clinicID), /policy_version_required/);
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
  assert.deepEqual(paths('pages'), [...CLINIC_PAGES, ...HEALTH_ROUTES].sort());
  assert.deepEqual(paths('admin'), [...CLINIC_ROUTES].sort());
});
