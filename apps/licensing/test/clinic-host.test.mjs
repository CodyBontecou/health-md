// The public clinic host: ingress routing by Host, the clinic listener's surface and Origin rules, and the
// failed sign-in lockout. Fictional data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { LicensingService } from '../src/service.mjs';
import { createHandler } from '../src/http.mjs';
import { createRuntime } from '../src/runtime.mjs';
import { loadClinicWeb } from '../src/clinic-web.mjs';
import { createFlyIngress } from '../src/fly-ingress.mjs';
import { SignInThrottle } from '../src/security.mjs';

const DAY = 86_400_000;
const CLINIC_HOST = 'clinics.healthmd.example', ORIGIN = `https://${CLINIC_HOST}`, ISSUER = 'https://licensing.healthmd.example/';
const operatorTokens = ['o'.repeat(43)];
function setup() {
  const privateKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  let now = 10 * DAY;
  const service = new LicensingService({ databasePath: ':memory:', privateKey, keyID: 'test', issuer: ISSUER, now: () => now });
  const clinic = service.provisionClinic({ name: 'Example Clinic', endpoint: 'https://intake.clinic.example/upload', paidThroughMilliseconds: now + 100 * DAY });
  return { service, clinic, setNow: v => { now = v; }, now: () => now };
}
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const close = server => new Promise(r => server.close(r));
const admin = (handler, { token, origin, path = '/v1/admin/clinic', identity = '198.51.100.7' } = {}) => handler(new Request(`http://localhost${path}`, {
  method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(origin ? { Origin: origin } : {}) } }),
  { clientIdentity: identity });

test('ingress routes by Host: the clinic host reaches only clinic paths, every other host only patient paths', async () => {
  const seen = { patient: [], clinic: [] };
  const backend = name => createServer((req, res) => { seen[name].push({ path: req.url, method: req.method, headers: req.headers }); req.resume(); req.on('end', () => res.end('{"ok":true}')); });
  const patient = backend('patient'), clinicBackend = backend('clinic');
  const [patientPort, clinicPort] = [await listen(patient), await listen(clinicBackend)];
  const ingress = createFlyIngress({ issuer: ISSUER, ingressKey: 'i'.repeat(43), backendPort: patientPort, clinicHost: CLINIC_HOST, clinicBackendPort: clinicPort });
  const port = await listen(ingress);
  // node:http lets us set Host; fetch does not.
  const send = (host, method, path, headers = {}) => new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers: { Host: host, 'Fly-Client-IP': '203.0.113.9', 'Content-Type': 'application/json', ...headers } },
      res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', reject); r.end(method === 'POST' ? '{}' : undefined);
  });
  try {
    // Clinic host: pages, health and clinic-admin routes only.
    for (const path of ['/', '/clinic/', '/clinic/app.js', '/clinic/styles.css', '/clinic/vendor/toqr.mjs', '/clinic/fonts/atkinson-next.woff2', '/clinic/fonts/OFL.txt', '/readyz'])
      assert.equal(await send(CLINIC_HOST, 'GET', path), 200, path);
    assert.equal(await send(CLINIC_HOST, 'POST', '/v1/admin/invitations', { Authorization: 'Bearer ' + 'k'.repeat(43), Origin: ORIGIN, 'X-Forwarded-For': '192.0.2.1' }), 200);
    const forwarded = seen.clinic.at(-1).headers;
    assert.equal(forwarded.host, CLINIC_HOST);
    assert.equal(forwarded.authorization, 'Bearer ' + 'k'.repeat(43));
    assert.equal(forwarded.origin, ORIGIN);
    assert.equal(forwarded['x-licensing-client-ip'], '203.0.113.9', 'Fly-Client-IP, never X-Forwarded-For');
    assert.equal(forwarded['x-forwarded-for'], undefined);
    assert.equal(forwarded['x-licensing-ingress-key'], 'i'.repeat(43));
    for (const [method, path] of [['POST', '/v2/invitations/redeem'], ['POST', '/v1/sponsorship/refresh'], ['POST', '/v1/operator/clinics'],
      ['POST', '/v1/operator/rotate-admin'], ['GET', '/v1/admin/clinic'], ['POST', '/clinic/'], ['GET', '/clinic/?token=x'], ['GET', '/ops/health'], ['GET', '/clinic/missing.js']])
      assert.equal(await send(CLINIC_HOST, method, path), 404, `${method} ${path} on the clinic host`);
    // Patient host (and any other Host): unchanged patient-only allowlist; no bearer is passed on.
    const clinicCalls = seen.clinic.length;
    for (const host of ['licensing.healthmd.example', 'other.example']) {
      for (const [method, path] of [['GET', '/'], ['GET', '/clinic/'], ['POST', '/v1/admin/clinic'], ['POST', '/v1/admin/invitations'], ['POST', '/v1/operator/clinics']])
        assert.equal(await send(host, method, path), 404, `${method} ${path} on ${host}`);
    }
    assert.equal(await send('licensing.healthmd.example', 'POST', '/v2/invitations/redeem', { Authorization: 'Bearer ' + 'k'.repeat(43) }), 200);
    assert.equal(seen.patient.at(-1).headers.host, 'licensing.healthmd.example');
    assert.equal(seen.patient.at(-1).headers.authorization, undefined);
    assert.equal(seen.clinic.length, clinicCalls, 'nothing else reached the clinic listener');
    assert.ok(seen.patient.every(r => !r.path.startsWith('/v1/admin/') && !r.path.startsWith('/v1/operator/')));
    // Missing Fly client address is refused on the clinic host too.
    const status = await new Promise(resolve => request({ host: '127.0.0.1', port, path: '/clinic/', headers: { Host: CLINIC_HOST } }, res => { res.resume(); resolve(res.statusCode); }).end());
    assert.equal(status, 403);
  } finally { await Promise.all([close(ingress), close(patient), close(clinicBackend)]); }
});

test('clinic surface: pages and clinic-admin routes only, its own https origin, HSTS and no framing', async () => {
  const { service, clinic } = setup();
  try {
    const handler = createHandler(service, { operatorTokens, surface: 'clinic', clinicWeb: loadClinicWeb(), clinicWebOrigin: ORIGIN });
    const page = await handler(new Request('http://localhost/clinic/'));
    assert.equal(page.status, 200);
    assert.match(page.headers.get('strict-transport-security'), /max-age=31536000/);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    const root = await handler(new Request('http://localhost/'));
    assert.equal(root.status, 302); assert.equal(root.headers.get('location'), '/clinic/');
    const ok = await admin(handler, { token: clinic.adminToken, origin: ORIGIN });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('strict-transport-security'), /max-age/);
    assert.match(ok.headers.get('content-security-policy'), /default-src 'none'; frame-ancestors 'none'/);
    assert.equal(ok.headers.get('x-frame-options'), 'DENY');
    assert.equal((await admin(handler, { token: clinic.adminToken })).status, 200, 'a clinic app without a browser Origin may call');
    for (const origin of ['http://clinics.healthmd.example', 'https://evil.example', 'http://127.0.0.1:8793', 'null'])
      assert.equal((await admin(handler, { token: clinic.adminToken, origin })).status, 403, origin);
    for (const path of ['/v1/operator/clinics', '/v1/operator/rotate-admin', '/v2/invitations/redeem', '/v2/invitations/preview', '/v1/sponsorship/refresh'])
      assert.equal((await admin(handler, { token: operatorTokens[0], path })).status, 404, path);
    assert.throws(() => createHandler(service, { operatorTokens, surface: 'clinic', clinicWeb: loadClinicWeb() }), /origin/);
    // The loopback control surface keeps its own origin and still serves operator routes.
    const control = createHandler(service, { operatorTokens, surface: 'control', clinicWeb: loadClinicWeb(), clinicWebOrigin: 'http://127.0.0.1:8793' });
    assert.equal((await admin(control, { token: clinic.adminToken, origin: 'http://127.0.0.1:8793' })).status, 200);
    assert.equal((await admin(control, { token: clinic.adminToken, origin: ORIGIN })).status, 403);
    assert.equal((await control(new Request('http://localhost/clinic/'))).headers.get('strict-transport-security'), null);
  } finally { service.close(); }
});

test('failed clinic-key sign-ins lock that address out for the window, audited without the key or address', async () => {
  const { service, clinic } = setup();
  let clock = 1_000_000;
  const events = [];
  const throttle = new SignInThrottle({ now: () => clock, maximumFailures: 3, windowMilliseconds: 15 * 60_000 });
  try {
    const handler = createHandler(service, { operatorTokens, surface: 'clinic', clinicWeb: loadClinicWeb(), clinicWebOrigin: ORIGIN,
      signInThrottle: throttle, onSignIn: e => events.push(e) });
    const wrong = 'w'.repeat(43);
    for (let i = 0; i < 3; i++) assert.equal((await admin(handler, { token: wrong, origin: ORIGIN })).status, 401);
    assert.deepEqual(events, ['failed', 'failed', 'failed', 'locked']);
    const locked = await admin(handler, { token: clinic.adminToken, origin: ORIGIN });
    assert.equal(locked.status, 429, 'even the right key waits out the lockout');
    assert.equal((await locked.json()).error, 'sign_in_locked');
    assert.equal(locked.headers.get('retry-after'), '900');
    assert.equal((await admin(handler, { origin: ORIGIN })).status, 429, 'no key: also locked');
    assert.equal((await admin(handler, { token: clinic.adminToken, identity: '198.51.100.8' })).status, 200, 'another address is unaffected');
    const audit = service.db.prepare('SELECT action, clinic_id FROM audit WHERE action LIKE ?').all('clinic_sign_in%');
    assert.deepEqual(audit.map(r => ({ ...r })), [{ action: 'clinic_sign_in_lockout', clinic_id: '' }]);
    assert.equal(JSON.stringify(service.db.prepare('SELECT * FROM audit').all()).includes(wrong), false);
    clock += 15 * 60_000;
    assert.equal((await admin(handler, { token: clinic.adminToken })).status, 200, 'unlocked after the window');
    // A missing bearer counts as a failure; successes do not.
    for (let i = 0; i < 2; i++) await admin(handler, { identity: '192.0.2.50' });
    assert.equal(throttle.lockedFor('192.0.2.50'), 0);
    await admin(handler, { identity: '192.0.2.50' });
    assert.equal(throttle.lockedFor('192.0.2.50'), 900);
  } finally { service.close(); }
});

test('the throttle stays bounded and keys addresses by HMAC', () => {
  const throttle = new SignInThrottle({ maximumFailures: 2, maximumClients: 2 });
  throttle.fail('a'); throttle.fail('b'); throttle.fail('c');
  assert.equal(throttle.clients.size, 2);
  assert.ok([...throttle.clients.keys()].every(k => /^[0-9a-f]{64}$/.test(k)));
});

test('runtime: the clinic listener runs only with a clinic host and accepts only the ingress in production', async () => {
  const { service, clinic } = setup();
  const summaries = [];
  const runtime = createRuntime(service, { operatorTokens, production: true, ingressKey: 'i'.repeat(43), issuer: ISSUER, clinicHost: CLINIC_HOST,
    publicPort: 0, controlPort: 0, clinicPort: 0, onSummary: s => summaries.push(s) });
  const plain = createRuntime(service, { operatorTokens, issuer: ISSUER, publicPort: 0, controlPort: 0 });
  assert.equal(plain.clinicServer, null);
  try {
    await runtime.start();
    const port = runtime.clinicServer.address().port;
    const send = (headers, path = '/v1/admin/clinic') => new Promise((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clinic.adminToken}`, ...headers } },
        res => { let body = ''; res.on('data', c => body += c); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body })); });
      r.on('error', reject); r.end('{}');
    });
    const ingress = { Host: CLINIC_HOST, 'X-Licensing-Ingress-Key': 'i'.repeat(43), 'X-Licensing-Client-IP': '203.0.113.20' };
    assert.equal((await send({ ...ingress, Origin: ORIGIN })).status, 200);
    assert.equal((await send({ ...ingress, 'X-Licensing-Ingress-Key': 'x'.repeat(43) })).status, 403);
    assert.equal((await send({ ...ingress, Host: 'licensing.healthmd.example' })).status, 403, 'the patient host is not the clinic listener');
    assert.equal((await send({ ...ingress, Authorization: 'Bearer ' + 'w'.repeat(43) })).status, 401);
    assert.equal((await send(ingress, '/v1/operator/clinics')).status, 404);
    await runtime.close();
    const last = summaries.at(-1);
    assert.equal(last.signInFailed, 1);
    assert.equal(JSON.stringify(summaries).includes('203.0.113.20'), false, 'no address in summaries');
  } finally { await runtime.close(); service.close(); }
});

test('sign-in failures count per IPv6 /64, so rotating addresses inside one network buys no tries', () => {
  const throttle = new SignInThrottle({ maximumFailures: 3 });
  for (const address of ['2001:db8:5:6::1', '2001:db8:5:6:aaaa::2', '2001:DB8:5:6:ffff:ffff:ffff:ffff']) throttle.fail(address);
  assert.ok(throttle.lockedFor('2001:db8:5:6::99') > 0, 'same /64 is locked');
  assert.equal(throttle.lockedFor('2001:db8:5:7::1'), 0, 'the next /64 is not');
  throttle.fail('::ffff:192.0.2.40'); throttle.fail('192.0.2.40'); throttle.fail('::ffff:192.0.2.40');
  assert.ok(throttle.lockedFor('192.0.2.40') > 0, 'IPv4-mapped IPv6 counts as the IPv4 address');
});

test('a flood of new networks cannot evict a lockout; when every slot is locked, newcomers wait', () => {
  let clock = 0;
  const throttle = new SignInThrottle({ now: () => clock, maximumFailures: 2, windowMilliseconds: 60_000, maximumClients: 3 });
  throttle.fail('192.0.2.1'); throttle.fail('192.0.2.1');
  assert.ok(throttle.lockedFor('192.0.2.1') > 0);
  for (let i = 0; i < 50; i++) throttle.fail(`2001:db8:${i.toString(16)}::1`); // one failure each: never locked
  assert.ok(throttle.lockedFor('192.0.2.1') > 0, 'the locked network survives the flood');
  assert.equal(throttle.clients.size, 3);
  // Fill every slot with locked networks: a new network is refused rather than tracked from zero.
  for (const n of ['198.51.100.1', '198.51.100.2']) { throttle.fail(n); throttle.fail(n); }
  assert.equal(throttle.lockedFor('203.0.113.77'), 60, 'refused until the oldest lockout ends');
  assert.equal(throttle.fail('203.0.113.77'), false);
  clock = 60_000;
  assert.equal(throttle.lockedFor('203.0.113.77'), 0, 'room again once lockouts expire');
  assert.equal(throttle.lockedFor('192.0.2.1'), 0);
});

test('a suspended clinic\'s valid key is not a failed sign-in and says suspended', async () => {
  const { service, clinic } = setup();
  const events = [];
  const throttle = new SignInThrottle({ maximumFailures: 2 });
  try {
    const handler = createHandler(service, { operatorTokens, surface: 'clinic', clinicWeb: loadClinicWeb(), clinicWebOrigin: ORIGIN,
      signInThrottle: throttle, onSignIn: e => events.push(e) });
    service.suspendClinic(clinic.clinicID);
    for (let i = 0; i < 3; i++) {
      const reply = await admin(handler, { token: clinic.adminToken, origin: ORIGIN });
      assert.equal(reply.status, 403);
      assert.equal((await reply.json()).error, 'clinic_suspended');
    }
    assert.deepEqual(events, []);
    assert.equal(throttle.lockedFor('198.51.100.7'), 0);
    service.activate(clinic.clinicID, 200 * DAY);
    assert.equal((await admin(handler, { token: clinic.adminToken, origin: ORIGIN })).status, 200);
  } finally { service.close(); }
});
