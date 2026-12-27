// Starts the local licensing service with fictional clinic data for the clinic-pages e2e tests.
// Loopback only, temporary database, nothing leaves this computer. Env: CLINIC_WEB_MODE=seeded|references|empty,
// CLINIC_WEB_PORT (control listener), CLINIC_WEB_INGRESS_PORT + CLINIC_WEB_CLINIC_PORT (public clinic host through a
// local Fly-style ingress; the clinic host is then 127.0.0.1:<ingress port>).
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const port = process.env.CLINIC_WEB_PORT || '8793';
const token = 'e2e-fictional-clinic-key-000000000000000000'.slice(0, 43);
const args = [resolve(root, 'apps/licensing/scripts/clinic-web-local.mjs')];
if (process.env.CLINIC_WEB_MODE === 'empty') args.push('--empty');
if (process.env.CLINIC_WEB_MODE === 'references') args.push('--references');
// The key of the example clinic server (names, record IDs), on port CLINIC_WEB_PORT + 1000.
const serverKey = 'e2e-fictional-server-key-00000000000000000';
const ingressPort = process.env.CLINIC_WEB_INGRESS_PORT;
const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore',
  env: { ...process.env, CLINIC_WEB_LOCAL_TOKEN: token, CLINIC_WEB_SERVER_KEY: serverKey, LICENSING_CONTROL_PORT: port, LICENSING_PORT: String(Number(port) - 1),
    ...(ingressPort ? { CLINIC_WEB_INGRESS_PORT: ingressPort, LICENSING_CLINIC_PORT: process.env.CLINIC_WEB_CLINIC_PORT || String(Number(port) + 1) } : {}) } });
child.unref();
writeFileSync(resolve(tmpdir(), `healthmd-clinic-web-${port}.pid`), String(child.pid));
const pages = ingressPort ? `http://127.0.0.1:${ingressPort}/clinic/` : `http://127.0.0.1:${port}/clinic/`;
let ready = false;
for (let i = 0; i < 50 && !ready; i++) {
  try {
    const res = await fetch(pages);
    ready = res.ok && (await res.text()).includes('Health.md for clinics');
  } catch {}
  if (!ready) await new Promise(r => setTimeout(r, 200));
}
// Another program on the port would otherwise be tested by mistake.
if (!ready) throw new Error(`Clinic pages did not start on port ${port}; is the port in use?`);
globalThis.output.clinicUrl = `http://127.0.0.1:${port}/clinic/#token=${token}`;
// The public clinic host has no key in its link: the clinic types it on the sign-in page.
if (ingressPort) globalThis.output.clinicHostUrl = `http://127.0.0.1:${ingressPort}/`;
