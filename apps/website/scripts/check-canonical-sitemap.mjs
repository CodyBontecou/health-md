#!/usr/bin/env node
// Verifies the built site's canonical, hreflang and sitemap signals against the
// files Vercel serves with HTTP 200 and the redirects in vercel.json.
//
// Rules (see SEO.md, "Canonical URLs and sitemaps"):
// - Every indexable page declares exactly one absolute https://healthmd.app canonical.
//   A noindex page may declare none (the 404 page) or one.
// - A canonical resolves to a built page that Vercel serves directly: not a redirect
//   source, not a path Vercel's trailingSlash rule would redirect, and not noindex.
//   Its target page is self-canonical, so there are no canonical chains.
// - hreflang alternates (HTML and sitemap) point at self-canonical indexable pages.
// - Every sitemap URL is served with 200 and equals its page's own canonical; no URL
//   appears twice across sitemaps; robots.txt only names sitemaps that exist.
// - Internal <a> links do not point at URLs that Vercel redirects.
// - No page links Cloudflare's /cdn-cgi/l/email-protection, and every email address
//   or mailto: link sits inside <!--email_off-->...<!--/email_off--> so Cloudflare's
//   Email Address Obfuscation leaves it alone (it otherwise links that 404ing path).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const VERCEL_CONFIG = path.join(ROOT, 'vercel.json');
export const CANONICAL_ORIGIN = 'https://healthmd.app';
const SITE_ORIGINS = new Set([CANONICAL_ORIGIN, 'http://healthmd.app', 'https://www.healthmd.app', 'http://www.healthmd.app']);

async function walk(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(absolute));
    else if (entry.isFile()) files.push(absolute);
  }
  return files;
}

function attribute(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

function decodeEntities(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(Number(decimal)));
}

const EMAIL_OFF_REGION = /<!--\s*email_off\s*-->[\s\S]*?<!--\s*\/email_off\s*-->/gi;
const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;

// Returns the email addresses and mailto: links Cloudflare would rewrite.
export function unprotectedEmails(html) {
  const exposed = html.replace(EMAIL_OFF_REGION, '');
  const found = [
    ...[...exposed.matchAll(/mailto:[^"'\s>]*/gi)].map(([match]) => match),
    ...[...exposed.matchAll(EMAIL_ADDRESS)].map(([match]) => match),
  ];
  return [...new Set(found)];
}

export function parseHead(html) {
  const head = html.split(/<\/head>/i, 1)[0];
  const links = [...head.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => tag);
  const canonicals = links
    .filter((tag) => /^canonical$/i.test(attribute(tag, 'rel') ?? ''))
    .map((tag) => decodeEntities(attribute(tag, 'href') ?? ''));
  const alternates = links
    .filter((tag) => /^alternate$/i.test(attribute(tag, 'rel') ?? '') && attribute(tag, 'hreflang'))
    .map((tag) => ({ hreflang: attribute(tag, 'hreflang'), href: decodeEntities(attribute(tag, 'href') ?? '') }));
  const robots = [...head.matchAll(/<meta\b[^>]*>/gi)]
    .map(([tag]) => tag)
    .filter((tag) => /^robots$/i.test(attribute(tag, 'name') ?? ''))
    .map((tag) => (attribute(tag, 'content') ?? '').toLowerCase());
  const refresh = [...head.matchAll(/<meta\b[^>]*>/gi)]
    .some(([tag]) => /^refresh$/i.test(attribute(tag, 'http-equiv') ?? ''));
  const anchors = [...html.matchAll(/<a\b[^>]*>/gi)]
    .map(([tag]) => attribute(tag, 'href'))
    .filter(Boolean)
    .map(decodeEntities);
  return { canonicals, alternates, anchors, noindex: robots.some((value) => value.includes('noindex')), refresh };
}

function redirectMatcher(source) {
  // Vercel path-to-regexp subset used in vercel.json: literal segments, :name and :name*.
  let pattern = '';
  for (const part of source.split(/(:[A-Za-z_]\w*\*?)/)) {
    if (!part) continue;
    if (part.startsWith(':')) pattern += part.endsWith('*') ? '.*' : '[^/]+';
    else pattern += part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${pattern}$`);
}

export function vercelRules(config) {
  const redirects = (config.redirects ?? [])
    .filter((redirect) => !redirect.has?.length && !redirect.missing?.length)
    .map((redirect) => ({ source: redirect.source, test: redirectMatcher(redirect.source) }));
  return { redirects, trailingSlash: config.trailingSlash === true };
}

// Returns why Vercel would not answer this pathname with the built file directly.
export function redirectReason(pathname, rules) {
  const redirect = rules.redirects.find(({ test }) => test.test(pathname));
  if (redirect) return `redirected by vercel.json ${redirect.source}`;
  const last = pathname.split('/').pop();
  if (rules.trailingSlash && last && !/\.[A-Za-z0-9]+$/.test(last)) return 'redirected to add a trailing slash';
  return undefined;
}

function pageURL(dist, file) {
  const relative = path.relative(dist, file).split(path.sep).join('/');
  if (relative === 'index.html') return `${CANONICAL_ORIGIN}/`;
  if (relative.endsWith('/index.html')) return `${CANONICAL_ORIGIN}/${relative.slice(0, -'index.html'.length)}`;
  return `${CANONICAL_ORIGIN}/${relative}`;
}

function sitemapLocations(xml) {
  const entries = [];
  for (const [, block] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = block.match(/<loc>\s*([^<]*?)\s*<\/loc>/)?.[1];
    const alternates = [...block.matchAll(/<xhtml:link\b[^>]*>/g)].map(([tag]) => decodeEntities(attribute(tag, 'href') ?? ''));
    if (loc) entries.push({ loc: decodeEntities(loc), alternates });
  }
  return entries;
}

export async function checkCanonicalSitemap({ dist = DIST, vercelConfig } = {}) {
  const config = vercelConfig ?? JSON.parse(await fs.readFile(VERCEL_CONFIG, 'utf8'));
  const rules = vercelRules(config);
  const failures = [];
  const pages = new Map();

  for (const file of (await walk(dist)).filter((candidate) => candidate.endsWith('.html'))) {
    const html = await fs.readFile(file, 'utf8');
    const relative = path.relative(dist, file);
    pages.set(pageURL(dist, file), { file: relative, ...parseHead(html) });
    if (/cdn-cgi\/l\/email-protection/i.test(html)) {
      failures.push(`${relative}: links /cdn-cgi/l/email-protection; wrap the email in <!--email_off--> instead`);
    }
    const emails = unprotectedEmails(html);
    if (emails.length > 0) {
      failures.push(`${relative}: ${emails.join(', ')} outside <!--email_off--> (Cloudflare rewrites it to /cdn-cgi/l/email-protection)`);
    }
  }
  if (pages.size === 0) throw new Error(`No HTML files found in ${dist}`);

  // Pages Vercel serves with 200 at their own URL. index.html files are only reachable
  // through their directory URL (/x/index.html is redirected), so they are keyed by it.
  const served = (url) => {
    const reason = redirectReason(new URL(url).pathname, rules);
    if (reason) return { problem: reason };
    const page = pages.get(url);
    return page ? { page } : { problem: 'no built page' };
  };

  const checkTarget = (label, url, { requireSelfCanonical = true } = {}) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return `${label} is not an absolute URL: ${JSON.stringify(url)}`;
    }
    if (parsed.origin !== CANONICAL_ORIGIN) return `${label} must use ${CANONICAL_ORIGIN}: ${url}`;
    if (parsed.search || parsed.hash || parsed.href !== url) return `${label} must be a normalized URL without query or fragment: ${url}`;
    const { page, problem } = served(url);
    if (problem) return `${label} ${url} does not return 200 (${problem})`;
    if (page.noindex) return `${label} ${url} is noindex`;
    if (page.refresh) return `${label} ${url} is a meta-refresh redirect`;
    if (requireSelfCanonical && (page.canonicals.length !== 1 || page.canonicals[0] !== url)) {
      return `${label} ${url} declares canonical ${page.canonicals.join(', ') || '(none)'}`;
    }
    return undefined;
  };

  let indexable = 0;
  for (const [url, page] of pages) {
    if (page.canonicals.length > 1) failures.push(`${page.file}: ${page.canonicals.length} canonical links`);
    if (!page.noindex) {
      indexable += 1;
      if (page.canonicals.length === 0) failures.push(`${page.file}: indexable page has no canonical link`);
    }
    for (const canonical of page.canonicals.slice(0, 1)) {
      const problem = checkTarget('canonical', canonical);
      if (problem) failures.push(`${page.file}: ${problem}`);
    }
    const redirectedLinks = new Set();
    for (const href of page.anchors) {
      let target;
      try {
        target = new URL(href, url);
      } catch {
        continue;
      }
      if (!SITE_ORIGINS.has(target.origin)) continue;
      const reason = target.origin === CANONICAL_ORIGIN
        ? redirectReason(target.pathname, rules)
        : `redirected from ${target.origin}`;
      if (reason && !redirectedLinks.has(target.pathname)) {
        redirectedLinks.add(target.pathname);
        failures.push(`${page.file}: link ${href} is ${reason}; link the final URL`);
      }
    }
    if (!page.noindex && page.canonicals[0] === url) {
      for (const { hreflang, href } of page.alternates) {
        const problem = checkTarget(`hreflang ${hreflang}`, href);
        if (problem) failures.push(`${page.file}: ${problem}`);
      }
    }
  }

  const sitemapFiles = [];
  const robots = await fs.readFile(path.join(dist, 'robots.txt'), 'utf8').catch(() => '');
  const queue = [...robots.matchAll(/^Sitemap:\s*(\S+)/gim)].map(([, url]) => url);
  if (queue.length === 0) failures.push('robots.txt names no sitemap');
  const visited = new Set();
  const listed = new Map();
  while (queue.length > 0) {
    const sitemapURL = queue.shift();
    if (visited.has(sitemapURL)) continue;
    visited.add(sitemapURL);
    const parsed = new URL(sitemapURL);
    const reason = redirectReason(parsed.pathname, rules);
    if (parsed.origin !== CANONICAL_ORIGIN || reason) {
      failures.push(`sitemap ${sitemapURL} is not served directly from ${CANONICAL_ORIGIN}${reason ? ` (${reason})` : ''}`);
      continue;
    }
    let xml;
    try {
      xml = await fs.readFile(path.join(dist, decodeURIComponent(parsed.pathname)), 'utf8');
    } catch {
      failures.push(`sitemap ${sitemapURL} is not built`);
      continue;
    }
    sitemapFiles.push(parsed.pathname);
    if (/<sitemapindex\b/.test(xml)) {
      queue.push(...[...xml.matchAll(/<sitemap>[\s\S]*?<loc>\s*([^<]*?)\s*<\/loc>/g)].map(([, loc]) => decodeEntities(loc)));
      continue;
    }
    for (const { loc, alternates } of sitemapLocations(xml)) {
      if (listed.has(loc)) failures.push(`${parsed.pathname}: ${loc} is also listed in ${listed.get(loc)}`);
      listed.set(loc, parsed.pathname);
      const problem = checkTarget('sitemap URL', loc);
      if (problem) failures.push(`${parsed.pathname}: ${problem}`);
      for (const href of alternates) {
        const alternateProblem = checkTarget('sitemap hreflang', href);
        if (alternateProblem) failures.push(`${parsed.pathname}: ${loc}: ${alternateProblem}`);
      }
    }
  }

  return { failures, pages: pages.size, indexable, sitemapURLs: listed.size, sitemaps: sitemapFiles };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { failures, pages, indexable, sitemapURLs, sitemaps } = await checkCanonicalSitemap();
  if (failures.length > 0) {
    console.error(`Canonical/sitemap check failed with ${failures.length} issue(s):`);
    for (const failure of failures.slice(0, 200)) console.error(`- ${failure}`);
    if (failures.length > 200) console.error(`- ... ${failures.length - 200} more`);
    process.exitCode = 1;
  } else {
    console.log(`Canonicals valid across ${pages} HTML pages (${indexable} indexable); ${sitemapURLs} URLs in ${sitemaps.join(', ')} are served directly and self-canonical.`);
  }
}
