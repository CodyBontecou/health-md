// Stops the static server started by website-c-start.mjs.
import { readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
const file = resolve(tmpdir(), `healthmd-website-c-${process.env.WEBSITE_C_PORT || '8798'}.pid`);
try { process.kill(Number(readFileSync(file, 'utf8')), 'SIGTERM'); } catch {}
rmSync(file, { force: true });
