import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  authoredDocSlugs,
  defaultLocale,
  publishedLocales,
} from '../i18n/locales.mjs';
import {
  docsEntryId,
  docsPathForSlug,
  hasDocTranslation,
  routePath,
  translatedLocalesForDoc,
} from '../i18n/routes.mjs';
import { assertCatalogParity, hasCatalog, loadCatalog, renderLanding } from '../scripts/build-localized-pages.mjs';
import { renderLegalPage } from '../scripts/build-localized-legal-pages.mjs';
import { expectedVercelConfig } from '../scripts/build-vercel-config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const landingLocales = publishedLocales('landing');
const translatedLocales = landingLocales.filter(({ code, pendingTranslation }) => code !== defaultLocale && !pendingTranslation);
const pendingLocales = landingLocales.filter(({ pendingTranslation }) => pendingTranslation);
const [source, english, ...translations] = await Promise.all([
  readFile(path.join(ROOT, 'index.html'), 'utf8'),
  loadCatalog(defaultLocale),
  ...translatedLocales.map(({ code }) => loadCatalog(code)),
]);

for (const [index, locale] of translatedLocales.entries()) {
  const translation = translations[index];
  test(`${locale.label} catalog renders a localized landing route`, () => {
    assert.doesNotThrow(() => assertCatalogParity(english, translation));
    const html = renderLanding(source, locale.code, english, translation);
    const expectedUrl = `https://healthmd.app/${locale.path}/`;
    const legalLocale = locale.surfaces.legal ? locale.code : defaultLocale;
    assert.match(html, new RegExp(`<html lang="${locale.lang}" dir="${locale.dir}">`));
    assert.ok(html.includes(`<link rel="canonical" href="${expectedUrl}">`));
    assert.ok(html.includes(`href="${docsPathForSlug('', locale.code)}"`));
    assert.equal(html.split(locale.assets.appStoreBadge).length - 1, 2);
    assert.equal(html.split(locale.assets.playStoreBadge).length - 1, 2);
    assert.equal(html.split(`aria-label="${locale.ui.languageSelector}"`).length - 1, 2);
    assert.equal(html.split(`aria-current="page" lang="${locale.lang}">${locale.label}</span>`).length - 1, 1);
    assert.equal((html.match(/class="language-menu/g) ?? []).length, 1);
    assert.ok(html.includes(translation.landing.static.downloadTitle));
    assert.ok(html.includes(translation.landing.static.downloadOffer));
    assert.ok(html.includes(`href="/about/">${translation.landing.static.about}</a>`));
    assert.ok(html.includes(`href="${routePath('privacy', legalLocale)}">${translation.landing.static.privacy}</a>`));
    assert.ok(html.includes(`href="${routePath('terms', legalLocale)}">${translation.landing.static.terms}</a>`));
    assert.ok(html.includes('class="language-menu footer-language-menu"'));
    for (const alternate of landingLocales) {
      const alternatePath = alternate.path ? `/${alternate.path}/` : '/';
      assert.ok(html.includes(`hreflang="${alternate.lang}" href="https://healthmd.app${alternatePath}"`));
    }
    const schema = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    const runtime = JSON.parse(html.match(/<script id="healthmd-landing-messages" type="application\/json">([\s\S]*?)<\/script>/)[1]);
    assert.equal(schema.inLanguage, locale.lang);
    assert.equal(schema.url, expectedUrl);
    assert.equal(runtime.intlLocale, locale.intlLocale);
    assert.ok(html.includes(`href="${runtime.sampleMarkdownHref}" download data-sample-download`));
    assert.doesNotMatch(html, /Export your<br>health data\.|Your data\. Your rules\./);
  });
}

for (const locale of pendingLocales) {
  test(`${locale.label} serves its delivered catalog, or English until the translation lands`, async () => {
    const catalog = await loadCatalog(locale.code);
    assert.equal(catalog.locale, locale.code);
    if (!(await hasCatalog(locale.code))) assert.deepEqual(catalog.landing, english.landing);
    assert.doesNotThrow(() => assertCatalogParity(english, catalog));
    const html = renderLanding(source, locale.code, english, catalog);
    const expectedUrl = `https://healthmd.app/${locale.path}/`;
    assert.match(html, new RegExp(`<html lang="${locale.lang}" dir="${locale.dir}">`));
    assert.ok(html.includes(`<link rel="canonical" href="${expectedUrl}">`));
    assert.ok(html.includes(`aria-current="page" lang="${locale.lang}">${locale.label}</span>`));
    assert.ok(html.includes(`<meta property="og:locale" content="${locale.ogLocale}">`));
    // No docs or legal pages exist for it yet, so landing links go to the English ones.
    assert.ok(html.includes(`href="${docsPathForSlug('', defaultLocale)}`));
    assert.ok(!html.includes(`href="/${locale.path}/docs/`));
    assert.ok(html.includes(`href="${routePath('privacy', defaultLocale)}"`));
    for (const alternate of landingLocales) {
      const alternatePath = alternate.path ? `/${alternate.path}/` : '/';
      assert.ok(html.includes(`hreflang="${alternate.lang}" href="https://healthmd.app${alternatePath}"`));
    }
  });
}

test('a delivered catalog replaces the English fallback, whatever the filename case', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'healthmd-messages-'));
  try {
    const englishCopy = JSON.parse(JSON.stringify(english));
    await writeFile(path.join(dir, 'en.json'), JSON.stringify(englishCopy));
    // Pending locale with no file falls back to English; a non-pending locale must not.
    assert.deepEqual((await loadCatalog('zh-hant', dir)).landing, english.landing);
    await assert.rejects(loadCatalog('es', dir), /Missing translation catalog for es/);

    const translated = { ...englishCopy, locale: 'zh-Hant' };
    translated.landing = { ...englishCopy.landing, static: { ...englishCopy.landing.static, heroTitle: 'translated' } };
    await writeFile(path.join(dir, 'zh-Hant.json'), JSON.stringify(translated));
    const loaded = await loadCatalog('zh-hant', dir);
    assert.equal(loaded.landing.static.heroTitle, 'translated');
    assert.doesNotThrow(() => assertCatalogParity(english, loaded));

    await writeFile(path.join(dir, 'tr.json'), JSON.stringify({ ...englishCopy, locale: 'vi' }));
    await assert.rejects(loadCatalog('tr', dir), /declares locale vi/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('only Arabic, Hebrew and Urdu among the published locales are right-to-left', () => {
  assert.deepEqual(landingLocales.filter(({ dir }) => dir === 'rtl').map(({ code }) => code).sort(), ['ar', 'he', 'ur']);
});

const addedLocaleCodes = ['ar', 'bn', 'da', 'fi', 'he', 'hi', 'hu', 'id', 'nb', 'pl', 'ru', 'sv', 'ta', 'th', 'tr', 'uk', 'ur', 'vi', 'zh-hant'];

test('all 19 added locales are pending landing locales with redirects, sitemap hreflang and the right direction', async () => {
  assert.deepEqual(pendingLocales.map(({ code }) => code).sort(), [...addedLocaleCodes].sort());
  const vercel = JSON.parse(await expectedVercelConfig());
  const sitemap = await readFile(path.join(ROOT, 'sitemap.xml'), 'utf8');
  for (const code of addedLocaleCodes) {
    const locale = pendingLocales.find((candidate) => candidate.code === code);
    assert.equal(locale.dir, ['ar', 'he', 'ur'].includes(code) ? 'rtl' : 'ltr', code);
    assert.ok(vercel.redirects.some(({ source }) => source === `/${locale.path}`), `${code} landing redirect`);
    assert.ok(sitemap.includes(`<loc>https://healthmd.app/${locale.path}/</loc>`), `${code} sitemap entry`);
    assert.ok(sitemap.includes(`hreflang="${locale.lang}" href="https://healthmd.app/${locale.path}/"`), `${code} sitemap hreflang`);
    const html = renderLanding(source, code, english, await loadCatalog(code));
    assert.ok(html.includes(`<html lang="${locale.lang}" dir="${locale.dir}"`), `${code} lang and dir`);
  }
});

test('a pending locale without a catalog falls back to English', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'healthmd-messages-'));
  try {
    await writeFile(path.join(dir, 'en.json'), JSON.stringify(english));
    for (const code of addedLocaleCodes) assert.deepEqual((await loadCatalog(code, dir)).landing, english.landing, code);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('unreviewed legal translations are unpublished and redirect to the updated English terms', async () => {
  assert.deepEqual(publishedLocales('legal').map(({ code }) => code), [defaultLocale]);
  const config = JSON.parse(await expectedVercelConfig());
  for (const locale of publishedLocales('landing').filter(({ surfaces }) => !surfaces.legal)) {
    for (const routeId of ['privacy', 'terms']) {
      const localized = routePath(routeId, locale.code);
      const cleanPath = localized.replace(/\.html$/, '');
      for (const source of [localized, cleanPath, `${cleanPath}/`]) {
        assert.deepEqual(config.redirects.find((entry) => entry.source === source), {
          source, destination: routePath(routeId, defaultLocale), permanent: false,
        });
      }
    }
  }
});

test('published legal pages derive reciprocal metadata and language navigation from the manifest', async () => {
  for (const route of [
    { id: 'privacy', filename: 'privacy-policy.html' },
    { id: 'terms', filename: 'terms-of-service.html' },
  ]) {
    for (const locale of publishedLocales('legal')) {
      const sourcePath = locale.code === defaultLocale
        ? path.join(ROOT, route.filename)
        : path.join(ROOT, locale.path, route.filename);
      const html = renderLegalPage(await readFile(sourcePath, 'utf8'), route.id, locale.code);
      assert.match(html, new RegExp(`<html lang="${locale.lang}" dir="${locale.dir}">`));
      assert.ok(html.includes('<meta name="robots" content="index,follow">'));
      assert.ok(html.includes(`aria-label="${locale.ui.languageSelector}"`));
      assert.ok(html.includes(`aria-current="page" lang="${locale.lang}">${locale.label}</span>`));
      const renderedHeader = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
      const renderedFooter = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
      assert.doesNotMatch(renderedHeader, /class="language-selector"/);
      assert.match(renderedFooter, /class="language-selector"/);
      for (const alternate of publishedLocales('legal')) {
        const pathname = alternate.code === defaultLocale
          ? `/${route.filename}`
          : `/${alternate.path}/${route.filename}`;
        assert.ok(html.includes(`hreflang="${alternate.lang}" href="https://healthmd.app${pathname}"`));
      }
    }
  }
});

test('unpublished Spanish legal drafts preserve review and licensing notices with the current free allowance', async () => {
  const [privacy, terms] = await Promise.all([
    readFile(path.join(ROOT, 'es/privacy-policy.html'), 'utf8'),
    readFile(path.join(ROOT, 'es/terms-of-service.html'), 'utf8'),
  ]);

  assert.match(privacy, /Aviso sobre la traducción/);
  assert.match(privacy, /href="\.\.\/privacy-policy\.html" hreflang="en"/);
  assert.match(privacy, /ayudantes CLI y MCP incluidos con Mac y las herramientas portátiles cuando estén disponibles/);
  assert.match(privacy, /<a class="brand" href="\.\.\/es\/"/);
  assert.match(terms, /Aviso sobre la traducción/);
  assert.match(terms, /AGPL-3\.0-only/);
  assert.match(terms, /código fuente del sitio web se distribuye bajo la Licencia MIT/);
  assert.match(terms, /href="\.\.\/terms-of-service\.html" hreflang="en"/);
  // Same offer as the English terms: weekly or yearly subscriptions renew; Lifetime is charged once.
  assert.match(terms, /una suscripción semanal o anual, o una compra única Lifetime/);
  assert.match(terms, /Las suscripciones se renuevan automáticamente/);
  assert.match(terms, /Lifetime se cobra una sola vez, no tiene prueba y no se renueva/);
  assert.doesNotMatch(terms, /No es una suscripción/);
});

test('docs IDs place every configured locale before the docs segment', () => {
  assert.equal(docsEntryId('index.md'), 'docs');
  assert.equal(docsEntryId('configuration.md'), 'docs/configuration');
  assert.equal(docsEntryId('reference/generated/index.md'), 'docs/reference/generated');
  for (const locale of translatedLocales) {
    assert.equal(docsEntryId(`${locale.path}/index.md`), `${locale.path}/docs`);
    assert.equal(
      docsEntryId(`${locale.path}/configuration.md`),
      `${locale.path}/docs/configuration`,
    );
  }
});

test('all authored docs are translated and generated references remain protected fallbacks', () => {
  const allDocsLocales = publishedLocales('docs').map(({ code }) => code);
  for (const locale of translatedLocales) {
    for (const slug of authoredDocSlugs) {
      const pathname = docsPathForSlug(slug, locale.code);
      assert.equal(hasDocTranslation(pathname, locale.code), true, pathname);
      assert.deepEqual(translatedLocalesForDoc(pathname), allDocsLocales, pathname);
    }
    const fallback = docsPathForSlug('reference', locale.code);
    assert.equal(hasDocTranslation(fallback, locale.code), false, fallback);
    assert.deepEqual(translatedLocalesForDoc(fallback), [defaultLocale]);
  }
});

test('all authored translations preserve fenced and inline technical literals', async () => {
  const filenames = authoredDocSlugs.map((slug) => (
    slug === 'docs' ? 'index.md' : `${slug.replace(/^docs\//, '')}.md`
  ));
  const fencedBlocks = (markdown) => [...markdown.matchAll(/```[^\n]*\n[\s\S]*?```/g)].map((match) => match[0]);
  const inlineCode = (markdown) => [...markdown.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g)].map((match) => match[1]);

  for (const locale of translatedLocales) {
    for (const filename of filenames) {
      const [englishDoc, translation] = await Promise.all([
        readFile(path.join(ROOT, 'docs-src/src/content/docs', filename), 'utf8'),
        readFile(path.join(ROOT, 'docs-src/src/content/docs', locale.path, filename), 'utf8'),
      ]);
      assert.deepEqual(
        fencedBlocks(translation),
        fencedBlocks(englishDoc),
        `${locale.code}/${filename} must preserve fenced technical examples`,
      );
      assert.deepEqual(
        inlineCode(translation),
        inlineCode(englishDoc),
        `${locale.code}/${filename} must preserve inline technical literals`,
      );
    }
  }
});
