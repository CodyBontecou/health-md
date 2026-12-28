// Serves the Practice sales demo on 127.0.0.1:8796 for practice-sales-demo.yaml. Static files, made-up patients.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const child = spawn(process.execPath, [resolve(root, 'apps/practice/scripts/serve-demo.mjs')], { detached: true, stdio: 'ignore', env: { ...process.env, PRACTICE_DEMO_PORT: '8796', PRACTICE_DEMO_HOST: '127.0.0.1' } });
child.unref();
writeFileSync(resolve(tmpdir(), 'healthmd-practice-demo.pid'), String(child.pid));
let ready = false;
for (let i = 0; i < 50 && !ready; i++) {
  try { ready = (await (await fetch('http://127.0.0.1:8796/')).text()).includes('<title>Health.md Practice</title>'); } catch {}
  if (!ready) await new Promise(done => setTimeout(done, 100));
}
if (!ready || child.exitCode !== null) throw new Error('The Practice demo did not start on port 8796; is the port in use?');
globalThis.output.demoUrl = 'http://127.0.0.1:8796/';
