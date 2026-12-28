// Local QA only: starts the licensing service on loopback with a fictional clinic and fictional
// memberships, then prints a link that signs in to the clinic pages. Nothing touches production.
//   node scripts/clinic-web-local.mjs            -> clinic with patients and its own server (names, record IDs)
//   node scripts/clinic-web-local.mjs --references -> clinic with patients and no server of its own
//   node scripts/clinic-web-local.mjs --empty    -> clinic not set up, no patients
//   CLINIC_WEB_LOCAL_TOKEN=<43 chars> fixes the clinic key so recorded e2e tests can sign in.
//   CLINIC_WEB_INGRESS_PORT=<port> also runs the public clinic host the way Fly does: the ingress on that port
//     (clinic host = 127.0.0.1:<port>) in front of the clinic listener (LICENSING_CLINIC_PORT), with the
//     service in production mode (ingress key + Host checks). Loopback only; the socket address stands in for
//     Fly-Client-IP.
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LicensingService } from '../src/service.mjs';
import { createRuntime } from '../src/runtime.mjs';
import { createFlyIngress } from '../src/fly-ingress.mjs';
import { createClinicServer } from '../../../packages/contracts/clinic-sponsorship/v1/example-clinic-server.mjs';

const DAY = 86_400_000, HOUR = 3_600_000;
const empty = process.argv.includes('--empty'), references = process.argv.includes('--references');
const controlPort = Number(process.env.LICENSING_CONTROL_PORT || 8793), publicPort = Number(process.env.LICENSING_PORT || 8792);
const dir = mkdtempSync(join(tmpdir(), 'healthmd-clinic-web-'));
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const real = Date.now;
const service = new LicensingService({ databasePath: join(dir, 'local.sqlite'), privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  keyID: 'local', issuer: 'https://licensing.local.example/', now: () => real(), loopbackAPI: true });
const clinic = service.provisionClinic({ name: 'Example Clinic', endpoint: 'https://intake.clinic.example/healthmd', paidThroughMilliseconds: real() + 300 * DAY });
const fixed = process.env.CLINIC_WEB_LOCAL_TOKEN;
if (fixed) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(fixed)) throw new Error('CLINIC_WEB_LOCAL_TOKEN must be 43 base64url characters');
  service.db.prepare('UPDATE clinics SET admin_hash=? WHERE id=?').run(createHash('sha256').update(fixed).digest('hex'), clinic.clinicID);
  clinic.adminToken = fixed;
}
const USUAL = { types: ['sleep_total', 'sleep_bedtime', 'sleep_wake', 'sleep_deep', 'sleep_rem', 'sleep_core', 'sleep_awake', 'sleep_in_bed', 'sleep_light',
  'heart_rate_avg', 'heart_rate_min', 'heart_rate_max', 'resting_heart_rate', 'hrv', 'android.hrv_rmssd', 'steps', 'workouts'], sendAt: '07:00' };
const serverPort = Number(process.env.CLINIC_WEB_SERVER_PORT || controlPort + 1000), serverKey = process.env.CLINIC_WEB_SERVER_KEY || randomBytes(32).toString('base64url');
let clinicServer;
if (!empty) {
  // The clinic's own server, from the contract's example. Every person below is made up.
  if (!references) clinicServer = createClinicServer({ staffKey: serverKey, pagesOrigin: `http://127.0.0.1:${process.env.CLINIC_WEB_INGRESS_PORT || controlPort}` });
  service.setup(clinic.adminToken, { usualRequest: USUAL, policy: { refreshRequests: true, ...(clinicServer ? { api: `http://127.0.0.1:${serverPort}/healthmd/` } : {}) },
    ...(clinicServer ? { recordURL: 'https://records.clinic.example/patients/{recordID}' } : {}) });
  const at = (ms, fn) => { service.now = () => ms; try { return fn(); } finally { service.now = () => real(); } };
  const keyHash = (code, use) => createHash('sha256').update(createHash('sha256').update(`healthmd-clinic-${use}-v1\n${code}`).digest('base64url')).digest('hex');
  // `person`: [name, born, record ID], or none for a phone nobody matched to a record yet.
  const invite = (ago, person, request = USUAL) => {
    const inv = at(real() - ago, () => service.createInvitation(clinic.adminToken, clinicServer ? {} : { request }));
    if (person && clinicServer) clinicServer.save(inv.handle, { name: person[0], birthDate: person[1], recordID: person[2], request, requestKeyHash: keyHash(inv.invitationCode, 'request'), uploadKeyHash: keyHash(inv.invitationCode, 'upload') });
    return inv;
  };
  const join = (ago, seenAgo, person, { request = USUAL, sends, sendAt = request.sendAt, platform = 'ios', next } = {}) => {
    const inv = invite(ago, person, request), secret = randomBytes(32).toString('base64url'), installationID = `fictional-${randomBytes(8).toString('hex')}`;
    const r = at(real() - ago, () => service.redeem({ invitationCode: inv.invitationCode, installationID, enrollmentSecret: secret }));
    const auth = { refreshToken: secret, installationID };
    if (seenAgo != null) at(real() - seenAgo, () => service.refresh(auth));
    const onPhone = request.types.filter(x => platform === 'ios' ? !['android.hrv_rmssd', 'sleep_light'].includes(x) : !['hrv', 'sleep_core', 'sleep_bedtime', 'sleep_wake'].includes(x));
    const selection = { requestRevision: 1, types: sends ?? onPhone, declined: sends ? onPhone.filter(x => !sends.includes(x)) : [], sendAt, platform };
    if (clinicServer && person) Object.assign(clinicServer.patients.get(inv.handle), { selection, lastReceivedAt: new Date(real() - (seenAgo ?? ago)).toISOString() });
    else if (!clinicServer) service.select({ ...auth, selection });
    if (next && clinicServer) clinicServer.save(inv.handle, { request: next }); else if (next) service.setRequest(clinic.adminToken, { reference: inv.handle, request: next });
    return { ...r, ...auth };
  };
  const plus = (...x) => ({ ...USUAL, types: [...USUAL.types, ...x] });
  const iphone = USUAL.types.filter(x => !['android.hrv_rmssd', 'sleep_light'].includes(x));
  join(20 * DAY, 1 * HOUR, ['Avery Testa', '1968-03-04', 'EX-10482'], { sends: [...iphone.filter(x => x !== 'heart_rate_max'), 'blood_glucose'] });
  join(20 * DAY, 2 * HOUR, ['Blake Amostra', '1981-11-19', 'EX-10511'], { platform: 'android' });
  join(19 * DAY, 3 * HOUR, ['Casey Exemplo', '1959-07-30', 'EX-10377'], { next: plus('blood_pressure_systolic', 'blood_pressure_diastolic', 'walking_heart_rate') });
  join(18 * DAY, 26 * HOUR, ['Drew Muster', '1990-01-08', 'EX-10620']);
  join(12 * DAY, 5 * HOUR);                                                            // not matched to a record
  join(30 * DAY, 4 * DAY, ['Emery Sample', '1974-05-23', 'EX-10298']);                 // gone quiet
  const left = join(40 * DAY, 13 * DAY, ['Finley Demo', '1986-09-14', 'EX-10144']);    // patient disconnected
  at(real() - 12 * DAY, () => service.disconnect({ refreshToken: left.refreshToken, installationID: left.installationID }));
  const removed = join(40 * DAY, 10 * DAY, ['Gray Ejemplo', '1963-02-27', 'EX-10102']); // clinic removed
  at(real() - 9 * DAY, () => service.revoke(clinic.adminToken, removed.sponsorshipID));
  invite(HOUR, ['Harper Specimen', '1985-08-22', 'EX-10655']);                         // waiting
  invite(2 * DAY, ['Indigo Modelo', '1977-12-02', 'EX-10633']);                        // expired
}
if (clinicServer) await new Promise((resolve, reject) => { clinicServer.server.once('error', reject); clinicServer.server.listen(serverPort, '127.0.0.1', resolve); });
const ingressPort = process.env.CLINIC_WEB_INGRESS_PORT ? Number(process.env.CLINIC_WEB_INGRESS_PORT) : null;
const clinicPort = Number(process.env.LICENSING_CLINIC_PORT || 8794);
const issuer = 'https://licensing.local.example/', ingressKey = randomBytes(32).toString('base64url');
const clinicHost = ingressPort ? `127.0.0.1:${ingressPort}` : undefined;
const runtime = createRuntime(service, { operatorTokens: [randomBytes(32).toString('base64url')], issuer, publicPort, controlPort,
  ...(ingressPort ? { production: true, ingressKey, clinicHost, clinicPort, clinicOrigin: `http://${clinicHost}` } : {}) });
await runtime.start();
let ingress;
if (ingressPort) {
  ingress = createFlyIngress({ issuer, ingressKey, backendPort: publicPort, clinicHost, clinicBackendPort: clinicPort,
    clientIP: req => req.socket.remoteAddress });
  await new Promise((resolve, reject) => { ingress.once('error', reject); ingress.listen(ingressPort, '127.0.0.1', resolve); });
  process.stdout.write(`Clinic host (sign in with the key): http://${clinicHost}/\n`);
}
process.stdout.write(`Clinic pages: http://127.0.0.1:${controlPort}/clinic/#token=${clinic.adminToken}${clinicServer ? `&server=${serverKey}` : ''}\n`);
const stop = async () => { ingress?.close(); clinicServer?.server.close(); await runtime.close(); service.close(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
