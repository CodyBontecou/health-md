import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
import { assertCatalogParity, loadCatalog, renderLanding } from '../scripts/build-localized-pages.mjs';
import { renderLegalPage } from '../scripts/build-localized-legal-pages.mjs';
import { expectedVercelConfig } from '../scripts/build-vercel-config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const landingLocales = publishedLocales('landing');
const nonDefaultLocales = landingLocales.filter(({ code }) => code !== defaultLocale);
const translatedLocales = nonDefaultLocales.filter(({ pending }) => !pending);
const pendingLocales = nonDefaultLocales.filter(({ pending }) => pending);
const [source, english, ...translations] = await Promise.all([
  readFile(path.join(ROOT, 'index.html'), 'utf8'),
  loadCatalog(defaultLocale),
  ...nonDefaultLocales.map(({ code }) => loadCatalog(code)),
]);

for (const [index, locale] of nonDefaultLocales.entries()) {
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
    if (!locale.pending) assert.doesNotMatch(html, /Export your<br>health data\.|Your data\. Your rules\./);
  });
}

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
  assert.match(terms, /No es una suscripción y no se renueva/);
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
  const allDocsLocales = publishedLocales('docs').filter(({ pending }) => !pending).map(({ code }) => code);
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

test('pending locales are served as English chrome with a switcher, hreflang and the right direction', () => {
  assert.equal(pendingLocales.length, 19);
  assert.deepEqual(
    pendingLocales.filter(({ dir }) => dir === 'rtl').map(({ code }) => code),
    ['ar', 'he', 'ur'],
  );
  for (const locale of pendingLocales) {
    assert.equal(locale.surfaces.legal, false, locale.code);
    assert.deepEqual(locale.translatedDocSlugs, [], locale.code);
    for (const slug of authoredDocSlugs) {
      const pathname = docsPathForSlug(slug, locale.code);
      assert.equal(hasDocTranslation(pathname, locale.code), false, pathname);
      assert.deepEqual(translatedLocalesForDoc(pathname).includes(locale.code), false, pathname);
    }
  }
});

test('a pending locale without a message file serves the English catalog under its own code', async () => {
  const { locales } = await import('../i18n/locales.mjs');
  const { hasCatalog } = await import('../scripts/build-localized-pages.mjs');
  const pending = Object.values(locales).filter(l => l.pending);
  const missing = [];
  for (const l of pending) if (!(await hasCatalog(l.code))) missing.push(l.code);
  for (const code of missing) {
    const catalog = await loadCatalog(code);
    assert.equal(catalog.locale, code);
    assert.equal(catalog.landing.runtime.intlLocale, locales[code].intlLocale);
    assert.deepEqual(catalog.landing.static, english.landing.static);
    assert.equal(catalog.landing.runtime.sampleMarkdownHref, english.landing.runtime.sampleMarkdownHref);
  }
  // Delivered catalogs (the train has filled every file) load under their own code.
  for (const l of pending.filter(l => !missing.includes(l.code))) {
    const catalog = await loadCatalog(l.code);
    assert.equal(catalog.locale, l.code);
    assert.equal(catalog.landing.runtime.intlLocale, l.intlLocale);
  }
  await assert.rejects(loadCatalog('xx'), /Unsupported website locale/);
});

test('a pending locale catalog that lags English falls back to English for missing keys', async () => {
  const catalog = await loadCatalog('ar');
  assert.equal(catalog.locale, 'ar');
  assert.doesNotThrow(() => assertCatalogParity(english, catalog));
  assert.equal(catalog.landing.runtime.sampleMarkdownHref, english.landing.runtime.sampleMarkdownHref);
});

test('pending locales keep landing links on English legal pages and render their own direction and canonical', async () => {
  for (const locale of pendingLocales) {
    const html = renderLanding(source, locale.code, english, await loadCatalog(locale.code));
    assert.ok(html.includes(`href="${routePath('privacy', defaultLocale)}"`), locale.code);
    assert.ok(html.includes(`<html lang="${locale.lang}" dir="${locale.dir}">`), locale.code);
    assert.ok(html.includes(`<link rel="canonical" href="https://healthmd.app/${locale.path}/">`), locale.code);
  }
});
