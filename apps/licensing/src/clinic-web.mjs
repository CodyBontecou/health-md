import { readFileSync } from 'node:fs';

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8' };
const FILES = { '/clinic/': 'index.html', '/clinic/index.html': 'index.html', '/clinic/app.js': 'app.js',
  '/clinic/styles.css': 'styles.css', '/clinic/vendor/toqr.mjs': 'vendor/toqr.mjs', '/clinic/data-types.json': 'data-types.json',
  '/clinic/fonts/atkinson-next.woff2': 'fonts/atkinson-next.woff2', '/clinic/fonts/atkinson-next-ext.woff2': 'fonts/atkinson-next-ext.woff2', '/clinic/fonts/OFL.txt': 'fonts/OFL.txt' };
/** The pages of one signed-in clinic. Same document; only its CSP differs. */
export const CLINIC_APP_PATH = /^\/clinic\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/$/;
const csp = connectOrigin => "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'" +
  `${connectOrigin ? ` ${connectOrigin}` : ''}; ` +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The clinic admin pages: a fixed set of static files, read once at startup. Control surface only. */
export function loadClinicWeb(root = new URL('../clinic-web/', import.meta.url)) {
  const bodies = new Map(Object.entries(FILES).map(([path, file]) => [path, readFileSync(new URL(file, root))]));
  return {
    has: path => bodies.has(path),
    /** `connectOrigin` is a canonical https origin from the clinic's signed setup, never request input. */
    serve(path, connectOrigin = null) {
      const file = FILES[path];
      return new Response(bodies.get(path), { status: 200, headers: {
        'Content-Type': TYPES[file.split('.').pop()], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': csp(connectOrigin), 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
        'Cross-Origin-Opener-Policy': 'same-origin' } });
    },
  };
}
