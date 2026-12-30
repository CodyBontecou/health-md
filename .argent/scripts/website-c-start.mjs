// Serves apps/website/c and its icon on 127.0.0.1 for the invitation-link page e2e test. Local only.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const port = process.env.WEBSITE_C_PORT || '8798';
const server = `
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const site=${JSON.stringify(resolve(root, 'apps/website'))};
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.png':'image/png'};
http.createServer((req,res)=>{
  let p=decodeURIComponent(new URL(req.url,'http://x').pathname); if(p.endsWith('/'))p+='index.html';
  const file=path.join(site,p);
  if(!(p.startsWith('/c/')||p.startsWith('/assets/app-icon/'))||!file.startsWith(site)||!fs.existsSync(file)){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  fs.createReadStream(file).pipe(res);
}).listen(${Number(port)},'127.0.0.1');`;
const child = spawn(process.execPath, ['-e', server], { detached: true, stdio: 'ignore' });
child.unref();
writeFileSync(resolve(tmpdir(), `healthmd-website-c-${port}.pid`), String(child.pid));
let ready = false;
for (let i = 0; i < 50 && !ready; i++) {
  try { const r = await fetch(`http://127.0.0.1:${port}/c/`); ready = r.ok && (await r.text()).includes('join.js'); } catch {}
  if (!ready) await new Promise(r => setTimeout(r, 100));
}
if (!ready) throw new Error(`Invitation page did not start on port ${port}; is the port in use?`);
globalThis.output.base = `http://127.0.0.1:${port}`;
