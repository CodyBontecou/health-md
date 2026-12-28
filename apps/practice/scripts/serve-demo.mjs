// Serves the sales demo (demo/) on this computer. PRACTICE_DEMO_HOST=0.0.0.0 also opens it to the local network.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../demo");
const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/chart.js", ["chart.js", "text/javascript; charset=utf-8"]],
  ["/model.js", ["model.js", "text/javascript; charset=utf-8"]],
  ["/catalog.js", ["catalog.js", "text/javascript; charset=utf-8"]],
  ["/dom.js", ["dom.js", "text/javascript; charset=utf-8"]],
  ["/explore.js", ["explore.js", "text/javascript; charset=utf-8"]],
  ["/picker.js", ["picker.js", "text/javascript; charset=utf-8"]],
  ["/routes.js", ["routes.js", "text/javascript; charset=utf-8"]],
  ["/report.js", ["report.js", "text/javascript; charset=utf-8"]],
  ["/welcome.js", ["welcome.js", "text/javascript; charset=utf-8"]],
  ["/brand/clinician-report.webp", ["brand/clinician-report.webp", "image/webp"]],
  ["/brand/app-store.svg", ["brand/app-store.svg", "image/svg+xml"]],
  ["/brand/google-play.png", ["brand/google-play.png", "image/png"]],
  ["/brand/share.png", ["brand/share.png", "image/png"]],
  ["/brand/mark.png", ["brand/mark.png", "image/png"]],
  ["/brand/icon-32.png", ["brand/icon-32.png", "image/png"]],
  ["/brand/icon-180.png", ["brand/icon-180.png", "image/png"]],
  ["/fonts/atkinson-next.woff2", ["fonts/atkinson-next.woff2", "font/woff2"]],
  ["/fonts/atkinson-next-ext.woff2", ["fonts/atkinson-next-ext.woff2", "font/woff2"]],
]);
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" };
const port = Number(process.env.PRACTICE_DEMO_PORT ?? "8797");
const host = process.env.PRACTICE_DEMO_HOST ?? "127.0.0.1";

createServer(async (request, response) => {
  const path = (request.url ?? "/").split("?", 1)[0];
  // Like the host: an address that isn't a file is one of the demo's pages.
  const file = files.get(path) ?? (/\.[a-z0-9]+$/.test(path) ? undefined : files.get("/"));
  if (!file || !["GET", "HEAD"].includes(request.method ?? "")) { response.writeHead(404, headers).end("Not found"); return; }
  const body = await readFile(resolve(root, file[0]));
  response.writeHead(200, { ...headers, "Content-Type": file[1] }).end(request.method === "HEAD" ? undefined : body);
}).listen(port, host, () => console.log(`Practice demo is on port ${port} (${host}).`));
