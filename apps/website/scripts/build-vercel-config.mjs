#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultLocale, publishedLocales } from '../i18n/locales.mjs';
import { routePath } from '../i18n/routes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERCEL_TEMPLATE = path.join(ROOT, 'vercel.template.json');
export const VERCEL_CONFIG = path.join(ROOT, 'vercel.json');
const LOCALE_MARKER = '    "__HEALTHMD_LOCALE_REDIRECTS__",';
const LEGAL_MARKER = '    "__HEALTHMD_LEGAL_REDIRECTS__",';

function redirectLine(source) {
  return `    { "source": ${JSON.stringify(source)}, "destination": ${JSON.stringify(`${source}/`)}, "permanent": true },`;
}

// The retired guides index had no page of its own; every locale's docs home
// replaces it. Covers English and each published documentation locale.
function retiredGuidesRedirectLines() {
  return publishedLocales('docs').flatMap(({ code }) => {
    const destination = routePath('docsHome', code);
    const source = `${destination}guides`;
    return [source, `${source}/`].map((path) =>
      `    { "source": ${JSON.stringify(path)}, "destination": ${JSON.stringify(destination)}, "permanent": true },`);
  });
}

// Locales awaiting translated documentation have no docs of their own; send
// their docs URLs to the English documentation instead of a 404.
function docsFallbackRedirectLines() {
  const destination = routePath('docsHome', defaultLocale);
  return publishedLocales('landing').filter(({ surfaces }) => !surfaces.docs)
    .flatMap(({ code }) => {
      const source = routePath('docsHome', code).replace(/\/$/, '');
      return [source, `${source}/`].map((value) =>
        `    { "source": ${JSON.stringify(value)}, "destination": ${JSON.stringify(destination)}, "permanent": false },`);
    });
}

function legalRedirectLines() {
  const published = publishedLocales('legal').flatMap(({ code }) =>
    ['privacy', 'terms'].flatMap((routeId) => {
      const destination = routePath(routeId, code);
      const cleanPath = destination.replace(/\.html$/, '');
      return [
        `    { "source": ${JSON.stringify(cleanPath)}, "destination": ${JSON.stringify(destination)}, "permanent": true },`,
        `    { "source": ${JSON.stringify(`${cleanPath}/`)}, "destination": ${JSON.stringify(destination)}, "permanent": true },`,
      ];
    }),
  );
  // Previously published translations now contradict the opt-in cloud pilot.
  // Do not serve stale legal copy while it awaits qualified translation review.
  const fallback = publishedLocales('landing').filter(({ surfaces }) => !surfaces.legal)
    .flatMap(({ code }) => ['privacy', 'terms'].flatMap((routeId) => {
      const localized = routePath(routeId, code);
      const cleanPath = localized.replace(/\.html$/, '');
      const canonical = routePath(routeId, defaultLocale);
      return [localized, cleanPath, `${cleanPath}/`].map((source) =>
        `    { "source": ${JSON.stringify(source)}, "destination": ${JSON.stringify(canonical)}, "permanent": false },`);
    }));
  return [...published, ...fallback];
}

export function renderVercelConfig(template) {
  for (const [marker, label] of [[LOCALE_MARKER, 'locale redirect'], [LEGAL_MARKER, 'legal redirect']]) {
    const markerCount = template.split(marker).length - 1;
    if (markerCount !== 1) {
      throw new Error(`Vercel template must contain exactly one ${label} marker; found ${markerCount}`);
    }
  }

  const sources = publishedLocales('redirect').flatMap(({ code, path: localePath, surfaces }) => {
    if (!localePath) throw new Error(`${code} enables redirects without a localized path`);
    return [
      routePath('home', code).replace(/\/$/, ''),
      ...(surfaces.docs ? [routePath('docsHome', code).replace(/\/$/, '')] : []),
    ];
  });
  if (new Set(sources).size !== sources.length) {
    throw new Error('Generated Vercel locale redirects must have unique source paths');
  }

  const rendered = template
    .replace(LOCALE_MARKER, [...retiredGuidesRedirectLines(), ...sources.map(redirectLine), ...docsFallbackRedirectLines()].join('\n'))
    .replace(LEGAL_MARKER, legalRedirectLines().join('\n'));
  JSON.parse(rendered);
  return rendered;
}

export async function expectedVercelConfig() {
  return renderVercelConfig(await fs.readFile(VERCEL_TEMPLATE, 'utf8'));
}

export async function writeVercelConfig() {
  const rendered = await expectedVercelConfig();
  await fs.writeFile(VERCEL_CONFIG, rendered);
  return rendered;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const expected = await expectedVercelConfig();
  if (process.argv.includes('--check')) {
    const actual = await fs.readFile(VERCEL_CONFIG, 'utf8');
    if (actual !== expected) {
      throw new Error('vercel.json is stale; run npm run i18n:vercel');
    }
    console.log('Vercel locale redirects match i18n/locales.mjs.');
  } else {
    await fs.writeFile(VERCEL_CONFIG, expected);
    console.log(`Built ${path.relative(ROOT, VERCEL_CONFIG)} from ${path.relative(ROOT, VERCEL_TEMPLATE)}.`);
  }
}
