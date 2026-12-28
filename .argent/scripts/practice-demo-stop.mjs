// Stops the server started by practice-demo-start.mjs.
import { readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
const file = resolve(tmpdir(), 'healthmd-practice-demo.pid');
try { process.kill(Number(readFileSync(file, 'utf8')), 'SIGTERM'); } catch {}
rmSync(file, { force: true });
