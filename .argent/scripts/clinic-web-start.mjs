// Starts the local licensing service with fictional clinic data for the clinic-pages e2e tests.
// Loopback only, temporary database, nothing leaves this computer. Env: CLINIC_WEB_MODE=seeded|empty.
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
const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore',
  env: { ...process.env, CLINIC_WEB_LOCAL_TOKEN: token, LICENSING_CONTROL_PORT: port, LICENSING_PORT: String(Number(port) - 1) } });
child.unref();
writeFileSync(resolve(tmpdir(), `healthmd-clinic-web-${port}.pid`), String(child.pid));
let ready = false;
for (let i = 0; i < 50 && !ready; i++) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/clinic/`);
    ready = res.ok && (await res.text()).includes('Health.md for clinics');
  } catch {}
  if (!ready) await new Promise(r => setTimeout(r, 200));
}
// Another program on the port would otherwise be tested by mistake.
if (!ready) throw new Error(`Clinic pages did not start on port ${port}; is the port in use?`);
globalThis.output.clinicUrl = `http://127.0.0.1:${port}/clinic/#token=${token}`;
