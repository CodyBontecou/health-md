import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { publishedLocales } from "../i18n/locales.mjs";
import { routePath } from "../i18n/routes.mjs";
import { expectedVercelConfig } from "../scripts/build-vercel-config.mjs";

const configSource = await readFile(new URL("../vercel.json", import.meta.url), "utf8");
const config = JSON.parse(configSource);

test("Vercel deploys owner-approved main while keeping preview branches disabled", () => {
  assert.deepEqual(config.git.deploymentEnabled, { "**": false, main: true });
});

test("Vercel config is generated from the locale manifest", async () => {
  assert.equal(configSource, await expectedVercelConfig());
});

test("Vercel applies security headers to extensionless and directory routes", () => {
  const globalHeaders = config.headers.find((entry) => entry.source === "/(.*)");
  assert.ok(globalHeaders, "global headers must use Vercel's all-route pattern");

  const headers = new Map(
    globalHeaders.headers.map(({ key, value }) => [key.toLowerCase(), value]),
  );
  for (const required of [
    "content-security-policy",
    "permissions-policy",
    "referrer-policy",
    "x-content-type-options",
    "x-frame-options",
  ]) {
    assert.ok(headers.has(required), `missing ${required}`);
  }
});

test("Vercel normalizes duplicate directory and index.html routes", () => {
  assert.equal(config.trailingSlash, true);

  assert.deepEqual(config.redirects.find((entry) => entry.source === "/index.html"), {
    source: "/index.html",
    destination: "/",
    permanent: true,
  });

  assert.deepEqual(config.redirects.find((entry) => entry.source === "/:path*/index.html"), {
    source: "/:path*/index.html",
    destination: "/:path*/",
    permanent: true,
  });
});

test("Vercel redirects dashboard and login entry points to the isolated account origin", () => {
  for (const route of ["dashboard", "login"]) {
    for (const source of [`/${route}`, `/${route}/`]) {
      assert.deepEqual(config.redirects.filter((entry) => entry.source === source), [{
        source,
        destination: `https://account.healthmd.app/${route}`,
        permanent: false,
      }], `missing or duplicate account redirect for ${source}`);
    }
  }
});

test("Vercel redirects both legacy MCP routes to the AI marketing page", () => {
  for (const source of ["/mcp", "/mcp/"]) {
    assert.deepEqual(config.redirects.filter((entry) => entry.source === source), [{
      source,
      destination: "/health-data-for-ai/",
      permanent: true,
    }], `missing, duplicate, or incorrect MCP marketing redirect for ${source}`);
  }
});

test("Vercel redirects clean legal URLs to the canonical html routes", () => {
  for (const locale of publishedLocales('legal')) {
    for (const routeId of ['privacy', 'terms']) {
      const destination = routePath(routeId, locale.code);
      const cleanPath = destination.replace(/\.html$/, '');
      for (const source of [cleanPath, `${cleanPath}/`]) {
        assert.deepEqual(config.redirects.find((entry) => entry.source === source), {
          source,
          destination,
          permanent: true,
        }, `missing legal redirect for ${source}`);
      }
    }
  }
});

test("Vercel preserves canonical directory redirects and immutable docs assets", () => {
  const localizedRoutes = publishedLocales('redirect').flatMap(({ code, surfaces }) => [
    routePath('home', code).replace(/\/$/, ''),
    ...(surfaces.docs ? [routePath('docsHome', code).replace(/\/$/, '')] : []),
  ]);
  for (const route of ["/docs", ...localizedRoutes, "/blog", "/visualizations"]) {
    const redirect = config.redirects.find((entry) => entry.source === route);
    assert.deepEqual(redirect, {
      source: route,
      destination: `${route}/`,
      permanent: true,
    });
  }

  for (const source of ["/docs/data-reference", "/docs/data-reference/"]) {
    assert.deepEqual(config.redirects.find((entry) => entry.source === source), {
      source,
      destination: "/docs/reference/",
      permanent: true,
    });
  }

  const astroAssets = config.headers.find(
    (entry) => entry.source === "/_astro/(.*)",
  );
  assert.deepEqual(astroAssets?.headers, [
    {
      key: "Cache-Control",
      value: "public, max-age=31536000, immutable",
    },
  ]);
});

test("Vercel sends docs URLs of locales without translated docs to the English docs", () => {
  for (const { code } of publishedLocales('landing').filter(({ surfaces }) => !surfaces.docs)) {
    const source = routePath('docsHome', code).replace(/\/$/, '');
    for (const entry of [source, `${source}/`]) {
      assert.deepEqual(config.redirects.find((redirect) => redirect.source === entry), {
        source: entry, destination: '/docs/', permanent: false,
      });
    }
  }
});

test("Vercel redirects the retired guides index to each locale's docs home", () => {
  for (const { code } of publishedLocales('docs')) {
    const destination = routePath('docsHome', code);
    for (const source of [`${destination}guides`, `${destination}guides/`]) {
      assert.deepEqual(config.redirects.filter((entry) => entry.source === source), [{
        source,
        destination,
        permanent: true,
      }], `missing, duplicate, or incorrect guides redirect for ${source}`);
    }
  }
  for (const code of ['fr', 'ja', 'es', 'it', 'nl', 'pt-br']) {
    assert.ok(config.redirects.some((entry) => entry.source === `/${code}/docs/guides/`), code);
  }
});

test("Vercel serves app-link association files without any redirect", () => {
  // trailingSlash: true would redirect extensionless paths, but Vercel's routing exempts
  // ^/\.well-known(?:/.*)?$ from that redirect (@vercel/routing-utils convertTrailingSlash).
  // Apple and Android refuse association files behind a redirect, so no configured redirect may
  // match them either: every catch-all redirect must be limited to another host.
  for (const entry of config.redirects) {
    assert.ok(!entry.source.startsWith("/.well-known"), `redirect on ${entry.source}`);
    if (["/:path*", "/(.*)", "/:path(.*)"].includes(entry.source)) {
      assert.ok(entry.has?.some((c) => c.type === "host" && c.value !== "healthmd.app"),
        `catch-all redirect ${entry.source} must be limited to another host`);
    }
  }
  for (const file of ["apple-app-site-association", "assetlinks.json"]) {
    const rule = config.headers.find((entry) => entry.source === `/.well-known/${file}`);
    assert.equal(rule?.headers.find((h) => h.key === "Content-Type")?.value, "application/json", file);
  }
});
