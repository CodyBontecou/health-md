import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCanonicalSitemap, redirectReason, vercelRules } from '../scripts/check-canonical-sitemap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://healthmd.app';
const vercelConfig = {
  trailingSlash: true,
  redirects: [
    { source: '/:path*', has: [{ type: 'host', value: 'www.healthmd.app' }], destination: 'https://healthmd.app/:path*', permanent: true },
    { source: '/:path*/index.html', destination: '/:path*/', permanent: true },
    { source: '/privacy-policy/', destination: '/privacy-policy.html', permanent: true },
  ],
};

function page({ canonical = [], noindex = false, alternates = [], body = '' } = {}) {
  const links = [
    ...[canonical].flat().map((href) => `<link rel="canonical" href="${href}"/>`),
    ...alternates.map(([lang, href]) => `<link rel="alternate" hreflang="${lang}" href="${href}"/>`),
    noindex ? '<meta name="robots" content="noindex,follow"/>' : '',
  ].join('');
  return `<!doctype html><html><head>${links}</head><body>${body}</body></html>`;
}

function sitemap(urls) {
  return `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls
    .map((url) => `<url><loc>${url}</loc></url>`)
    .join('')}</urlset>`;
}

async function fixture(t, files) {
  const dist = await mkdtemp(path.join(os.tmpdir(), 'healthmd-canonical-'));
  t.after(() => rm(dist, { recursive: true, force: true }));
  const defaults = {
    'robots.txt': `Sitemap: ${ORIGIN}/sitemap.xml\n`,
    'index.html': page({ canonical: `${ORIGIN}/`, alternates: [['es', `${ORIGIN}/es/`], ['x-default', `${ORIGIN}/`]] }),
    'es/index.html': page({ canonical: `${ORIGIN}/es/`, alternates: [['en', `${ORIGIN}/`]] }),
    'guide/index.html': page({ canonical: `${ORIGIN}/guide/` }),
    'privacy-policy.html': page({ canonical: `${ORIGIN}/privacy-policy.html` }),
    'viz/chart/ocean-colors/index.html': page({ canonical: `${ORIGIN}/viz/chart/theme-colors/` }),
    'viz/chart/theme-colors/index.html': page({ canonical: `${ORIGIN}/viz/chart/theme-colors/` }),
    '404.html': page({ noindex: true }),
    'sitemap.xml': sitemap([`${ORIGIN}/`, `${ORIGIN}/es/`, `${ORIGIN}/guide/`, `${ORIGIN}/privacy-policy.html`, `${ORIGIN}/viz/chart/theme-colors/`]),
  };
  for (const [relative, content] of Object.entries({ ...defaults, ...files })) {
    if (content === null) continue;
    await mkdir(path.dirname(path.join(dist, relative)), { recursive: true });
    await writeFile(path.join(dist, relative), content);
  }
  return dist;
}

const check = (dist) => checkCanonicalSitemap({ dist, vercelConfig });

test('a consistent site passes, including consolidated variants and a noindex 404 without a canonical', async (t) => {
  const dist = await fixture(t, {});
  const result = await check(dist);
  assert.deepEqual(result.failures, []);
  assert.equal(result.sitemapURLs, 5);
  assert.equal(result.indexable, 6);
});

test('sitemap URLs must be served with 200 and equal their own canonical', async (t) => {
  const dist = await fixture(t, {
    'sitemap.xml': sitemap([
      `${ORIGIN}/`,
      `${ORIGIN}/guide`,
      `${ORIGIN}/privacy-policy/`,
      `${ORIGIN}/viz/chart/ocean-colors/`,
      `${ORIGIN}/missing/`,
      `https://www.healthmd.app/es/`,
      `${ORIGIN}/`,
    ]),
  });
  const { failures } = await check(dist);
  const text = failures.join('\n');
  assert.match(text, /sitemap URL https:\/\/healthmd\.app\/guide does not return 200 \(redirected to add a trailing slash\)/);
  assert.match(text, /sitemap URL https:\/\/healthmd\.app\/privacy-policy\/ does not return 200/);
  assert.match(text, /ocean-colors\/ declares canonical https:\/\/healthmd\.app\/viz\/chart\/theme-colors\//);
  assert.match(text, /missing\/ does not return 200 \(no built page\)/);
  assert.match(text, /sitemap URL must use https:\/\/healthmd\.app: https:\/\/www\.healthmd\.app\/es\//);
  assert.match(text, /https:\/\/healthmd\.app\/ is also listed in \/sitemap\.xml/);
});

test('canonicals must be single, absolute, apex https, served directly and not chained', async (t) => {
  const dist = await fixture(t, {
    'a/index.html': page({ canonical: [`${ORIGIN}/a/`, `${ORIGIN}/guide/`] }),
    'b/index.html': page({ canonical: `http://healthmd.app/b/` }),
    'c/index.html': page({ canonical: `https://www.healthmd.app/c/` }),
    'd/index.html': page({ canonical: '/d/' }),
    'e/index.html': page({ canonical: `${ORIGIN}/viz/chart/ocean-colors/` }),
    'f/index.html': page({ canonical: `${ORIGIN}/404/`, noindex: true }),
    'g/index.html': page({}),
    'h/index.html': page({ canonical: `${ORIGIN}/h/index.html` }),
  });
  const text = (await check(dist)).failures.join('\n');
  assert.match(text, /a\/index\.html: 2 canonical links/);
  assert.match(text, /b\/index\.html: canonical must use https:\/\/healthmd\.app/);
  assert.match(text, /c\/index\.html: canonical must use https:\/\/healthmd\.app/);
  assert.match(text, /d\/index\.html: canonical is not an absolute URL/);
  assert.match(text, /e\/index\.html: canonical .*ocean-colors\/ declares canonical .*theme-colors\//);
  assert.match(text, /f\/index\.html: canonical https:\/\/healthmd\.app\/404\/ does not return 200/);
  assert.match(text, /g\/index\.html: indexable page has no canonical link/);
  assert.match(text, /h\/index\.html: canonical .*\/h\/index\.html does not return 200 \(redirected by vercel\.json/);
});

test('hreflang alternates must point at self-canonical indexable pages', async (t) => {
  const dist = await fixture(t, {
    'index.html': page({ canonical: `${ORIGIN}/`, alternates: [['de', `${ORIGIN}/de/`], ['fr', `${ORIGIN}/fr/`]] }),
    'de/index.html': page({ canonical: `${ORIGIN}/`, noindex: true }),
  });
  const text = (await check(dist)).failures.join('\n');
  assert.match(text, /index\.html: hreflang de https:\/\/healthmd\.app\/de\/ is noindex/);
  assert.match(text, /index\.html: hreflang fr https:\/\/healthmd\.app\/fr\/ does not return 200/);
});

test('sitemap indexes are followed and robots.txt sitemaps must exist', async (t) => {
  const dist = await fixture(t, {
    'robots.txt': `Sitemap: ${ORIGIN}/sitemap.xml\nSitemap: ${ORIGIN}/sitemap-index.xml\nSitemap: ${ORIGIN}/gone.xml\n`,
    'sitemap-index.xml': `<sitemapindex><sitemap><loc>${ORIGIN}/sitemap-0.xml</loc></sitemap></sitemapindex>`,
    'sitemap-0.xml': sitemap([`${ORIGIN}/guide/`, `${ORIGIN}/404.html`]),
  });
  const text = (await check(dist)).failures.join('\n');
  assert.match(text, /\/sitemap-0\.xml: https:\/\/healthmd\.app\/guide\/ is also listed in \/sitemap\.xml/);
  assert.match(text, /\/sitemap-0\.xml: sitemap URL https:\/\/healthmd\.app\/404\.html is noindex/);
  assert.match(text, /sitemap https:\/\/healthmd\.app\/gone\.xml is not built/);
});

test('internal links must not point at redirected URLs', async (t) => {
  const dist = await fixture(t, {
    'guide/index.html': page({
      canonical: `${ORIGIN}/guide/`,
      body: '<a href="/privacy-policy/">Privacy</a><a href="../es">ES</a><a href="https://www.healthmd.app/guide/">www</a><a href="/privacy-policy.html#top">ok</a><a href="https://example.com/x">ext</a>',
    }),
  });
  const failures = (await check(dist)).failures;
  assert.equal(failures.length, 3, failures.join('\n'));
  const text = failures.join('\n');
  assert.match(text, /link \/privacy-policy\/ is redirected by vercel\.json \/privacy-policy\//);
  assert.match(text, /link \.\.\/es is redirected to add a trailing slash/);
  assert.match(text, /link https:\/\/www\.healthmd\.app\/guide\/ is redirected from https:\/\/www\.healthmd\.app/);
});

test('email addresses must be shielded from Cloudflare email obfuscation', async (t) => {
  const dist = await fixture(t, {
    'index.html': page({
      canonical: `${ORIGIN}/`,
      alternates: [['es', `${ORIGIN}/es/`], ['x-default', `${ORIGIN}/`]],
      body: '<!--email_off--><a href="mailto:help@example.com">help@example.com</a><!--/email_off-->',
    }),
    'es/index.html': page({
      canonical: `${ORIGIN}/es/`,
      alternates: [['en', `${ORIGIN}/`]],
      body: '<a href="/cdn-cgi/l/email-protection#abc">[email&#160;protected]</a>',
    }),
    'guide/index.html': page({
      canonical: `${ORIGIN}/guide/`,
      body: '<a href="mailto:help@example.com">Support</a> or write to legal@example.com',
    }),
  });
  const failures = (await check(dist)).failures;
  assert.equal(failures.length, 3, failures.join('\n'));
  assert.match(failures.join('\n'), /es\/index\.html: links \/cdn-cgi\/l\/email-protection/);
  assert.match(failures.join('\n'), /guide\/index\.html: mailto:help@example\.com, help@example\.com, legal@example\.com outside <!--email_off-->/);
});

test('redirect rules mirror the checked-in vercel.json', async () => {
  const rules = vercelRules(JSON.parse(await readFile(path.join(ROOT, 'vercel.json'), 'utf8')));
  assert.equal(rules.trailingSlash, true);
  assert.match(redirectReason('/docs/guides/', rules), /\/docs\/guides\//);
  assert.match(redirectReason('/blog/post/index.html', rules), /\/:path\*\/index\.html/);
  assert.match(redirectReason('/mcp/', rules), /\/mcp\//);
  assert.equal(redirectReason('/docs/', rules), undefined);
  assert.equal(redirectReason('/privacy-policy.html', rules), undefined);
  assert.equal(redirectReason('/sitemap-0.xml', rules), undefined);
});
