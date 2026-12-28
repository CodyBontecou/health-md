import { readFileSync } from 'node:fs';

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
const FILES = { '/clinic/': 'index.html', '/clinic/index.html': 'index.html', '/clinic/app.js': 'app.js',
  '/clinic/styles.css': 'styles.css', '/clinic/vendor/toqr.mjs': 'vendor/toqr.mjs' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The clinic admin pages: a fixed set of static files, read once at startup. Control surface only. */
export function loadClinicWeb(root = new URL('../clinic-web/', import.meta.url)) {
  const bodies = new Map(Object.entries(FILES).map(([path, file]) => [path, readFileSync(new URL(file, root))]));
  return {
    has: path => bodies.has(path),
    serve(path) {
      const file = FILES[path];
      return new Response(bodies.get(path), { status: 200, headers: {
        'Content-Type': TYPES[file.split('.').pop()], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': CSP, 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
        'Cross-Origin-Opener-Policy': 'same-origin' } });
    },
  };
}
