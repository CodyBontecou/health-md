// Local QA only: starts the licensing service on loopback with a fictional clinic and fictional
// memberships, then prints a link that signs in to the clinic pages. Nothing touches production.
//   node scripts/clinic-web-local.mjs            -> clinic with patients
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

const DAY = 86_400_000, HOUR = 3_600_000;
const empty = process.argv.includes('--empty');
const controlPort = Number(process.env.LICENSING_CONTROL_PORT || 8793), publicPort = Number(process.env.LICENSING_PORT || 8792);
const dir = mkdtempSync(join(tmpdir(), 'healthmd-clinic-web-'));
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const real = Date.now;
const service = new LicensingService({ databasePath: join(dir, 'local.sqlite'), privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  keyID: 'local', issuer: 'https://licensing.local.example/', now: () => real() });
const clinic = service.provisionClinic({ name: 'Example Clinic', endpoint: 'https://intake.clinic.example/healthmd', paidThroughMilliseconds: real() + 300 * DAY });
const fixed = process.env.CLINIC_WEB_LOCAL_TOKEN;
if (fixed) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(fixed)) throw new Error('CLINIC_WEB_LOCAL_TOKEN must be 43 base64url characters');
  service.db.prepare('UPDATE clinics SET admin_hash=? WHERE id=?').run(createHash('sha256').update(fixed).digest('hex'), clinic.clinicID);
  clinic.adminToken = fixed;
}
if (!empty) {
  service.setPolicy(clinic.adminToken, { data: ['sleep', 'heart_rate', 'heart_rate_variability', 'steps', 'workouts'], sendAt: '07:00',
    patientMayChange: true, refreshRequests: true, locale: 'pt-BR' });
  const at = (ms, fn) => { service.now = () => ms; try { return fn(); } finally { service.now = () => real(); } };
  const join = (ago, seenAgo) => {
    const start = real() - ago;
    const inv = at(start, () => service.createInvitation(clinic.adminToken));
    const secret = randomBytes(32).toString('base64url'), installationID = `fictional-${randomBytes(8).toString('hex')}`;
    const r = at(start, () => service.redeem({ invitationCode: inv.invitationCode, installationID, enrollmentSecret: secret }));
    if (seenAgo != null) at(real() - seenAgo, () => service.refresh({ refreshToken: secret, installationID }));
    return { ...r, secret, installationID };
  };
  for (const seen of [1 * HOUR, 2 * HOUR, 3 * HOUR, 26 * HOUR, 5 * HOUR, 30 * HOUR]) join(20 * DAY, seen);
  join(30 * DAY, 4 * DAY);                                    // not checking in
  const left = join(40 * DAY, 13 * DAY);                       // patient disconnected
  at(real() - 12 * DAY, () => service.disconnect({ refreshToken: left.secret, installationID: left.installationID }));
  const removed = join(40 * DAY, 10 * DAY);                    // clinic removed
  at(real() - 9 * DAY, () => service.revoke(clinic.adminToken, removed.sponsorshipID));
  service.createInvitation(clinic.adminToken);                 // waiting
  at(real() - 2 * DAY, () => service.createInvitation(clinic.adminToken)); // expired
}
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
process.stdout.write(`Clinic pages: http://127.0.0.1:${controlPort}/clinic/#token=${clinic.adminToken}\n`);
const stop = async () => { ingress?.close(); await runtime.close(); service.close(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
