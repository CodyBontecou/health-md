// Stops the local licensing service started by clinic-web-start.mjs (its temp database is deleted on exit).
import { readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
const file = resolve(tmpdir(), `healthmd-clinic-web-${process.env.CLINIC_WEB_PORT || '8793'}.pid`);
try { process.kill(Number(readFileSync(file, 'utf8')), 'SIGTERM'); } catch {}
rmSync(file, { force: true });
