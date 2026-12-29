import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PAGES = [
  {
    dir: 'apple-health-export',
    url: 'https://healthmd.app/apple-health-export/',
    title: 'Export Apple Health Data to CSV &amp; More | Health.md',
    minDescriptionLength: 120,
    h1: 'How to export Apple Health data',
    minFaqs: 5,
  },
  {
    dir: 'health-data-for-ai',
    url: 'https://healthmd.app/health-data-for-ai/',
    title: 'Use Apple Health with Claude, ChatGPT &amp; Codex | Health.md',
    h1: 'Put your health data to work with AI.',
    minFaqs: 4,
  },
  {
    dir: 'apple-health-to-csv',
    url: 'https://healthmd.app/apple-health-to-csv/',
    title: 'Export Apple Health to CSV for Excel and Google Sheets | Health.md',
    h1: 'Export Apple Health to CSV',
    minFaqs: 4,
  },
];

const sources = {};
for (const page of PAGES) {
  sources[page.dir] = await readFile(path.join(ROOT, page.dir, 'index.html'), 'utf8');
}
const index = await readFile(path.join(ROOT, 'index.html'), 'utf8');
const buildScript = await readFile(path.join(ROOT, 'scripts/build-site.mjs'), 'utf8');
const sitemap = await readFile(path.join(ROOT, 'sitemap.xml'), 'utf8');
const vercelTemplate = await readFile(path.join(ROOT, 'vercel.template.json'), 'utf8');

for (const page of PAGES) {
  const html = sources[page.dir];

  test(`${page.dir}: head metadata is exact and complete`, () => {
    assert.ok(html.includes(`<title>${page.title}</title>`), 'exact title');
    assert.ok(html.includes(`<link rel="canonical" href="${page.url}">`), 'canonical');
    assert.ok(html.includes(`<meta property="og:url" content="${page.url}">`), 'og:url');
    assert.ok(html.includes('<meta property="og:type" content="website">'), 'og:type');
    assert.ok(html.includes('<meta name="robots" content="index,follow">'), 'robots');
  });

  const minDescriptionLength = page.minDescriptionLength ?? 150;
  test(`${page.dir}: meta description is SEO-length (${minDescriptionLength}-160 chars)`, () => {
    const match = html.match(/<meta name="description" content="([^"]+)">/);
    assert.ok(match, 'meta description exists');
    const length = match[1].length;
    assert.ok(
      length >= minDescriptionLength && length <= 160,
      `meta description is ${length} chars, expected ${minDescriptionLength}-160`,
    );
  });

  test(`${page.dir}: exactly one H1 with the approved headline`, () => {
    const h1s = html.match(/<h1\b[^>]*>/g) ?? [];
    assert.equal(h1s.length, 1, 'exactly one H1');
    assert.ok(html.includes(`>${page.h1}</h1>`), 'H1 headline matches');
  });

  test(`${page.dir}: JSON-LD FAQ questions all appear in visible content`, () => {
    const jsonLd = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(jsonLd, 'JSON-LD block exists');
    const graph = JSON.parse(jsonLd[1])['@graph'];
    assert.ok(graph, 'JSON-LD @graph exists');
    const faq = graph.find((node) => node['@type'] === 'FAQPage');
    assert.ok(faq, 'FAQPage entity exists');
    const questions = faq.mainEntity.map((entity) => {
      assert.equal(entity['@type'], 'Question');
      return entity.name;
    });
    assert.ok(questions.length >= page.minFaqs, `at least ${page.minFaqs} FAQs, found ${questions.length}`);
    const body = html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '');
    for (const question of questions) {
      assert.ok(body.includes(question), `FAQ question visible: ${question}`);
    }
    assert.ok(graph.some((node) => node['@type'] === 'WebPage'), 'WebPage entity');
  });

  test(`${page.dir}: App Store CTA uses the exact badge markup`, () => {
    assert.ok(
      html.includes('class="hero-store-badge hero-store-badge-apple"'),
      'badge classes',
    );
    assert.ok(
      html.includes('href="https://apps.apple.com/us/app/health-md/id6757763969"'),
      'badge URL',
    );
    assert.ok(
      html.includes('/assets/store-badges/download-on-app-store.svg'),
      'badge image',
    );
  });
}

test('landing pages are copied into dist by the build script', () => {
  for (const page of PAGES) {
    assert.ok(buildScript.includes(`'${page.dir}'`), `${page.dir} in STATIC_DIRECTORIES`);
  }
});

test('landing pages are listed in sitemap.xml', () => {
  for (const page of PAGES) {
    assert.ok(sitemap.includes(`<loc>${page.url}</loc>`), `${page.url} in sitemap`);
  }
});

test('/mcp redirects to the AI landing page', () => {
  assert.ok(vercelTemplate.includes('{ "source": "/mcp"'), '/mcp redirect exists');
  // With trailingSlash:true Vercel normalizes /mcp -> /mcp/ before matching,
  // so the trailing-slash variant must be registered too (see legal redirects).
  assert.ok(vercelTemplate.includes('{ "source": "/mcp/"'), '/mcp/ redirect exists');
  assert.ok(vercelTemplate.includes('"destination": "/health-data-for-ai/"'), 'redirect target');
});

test('homepage footer links the landing pages', () => {
  for (const page of PAGES) {
    assert.ok(index.includes(`href="${page.dir}/"`), `footer link to ${page.dir}`);
  }
});

test('CSV hero explains the trial, subscriptions and Lifetime before the download CTA', () => {
  const hero = sources['apple-health-to-csv'].match(/<section class="about-hero"[\s\S]*?<\/section>/)?.[0];
  assert.ok(hero, 'hero exists');
  const beforeCta = hero.slice(0, hero.indexOf('class="hero-actions"'));
  assert.match(beforeCta, /7-day free trial/);
  assert.match(beforeCta, /weekly or yearly subscription/i);
  assert.match(beforeCta, /one-time Lifetime purchase/i);
});

test('CSV comparison distinguishes XML conversion from finished App Store exporters', () => {
  const html = sources['apple-health-to-csv'];
  assert.doesNotMatch(html, /Most CSV tools ask you to build|The well-known Apple Health CSV exporters are open-source/);
  const comparison = html.match(/<section[^>]+id="status-quo"[\s\S]*?<\/section>/)?.[0];
  assert.ok(comparison, 'workflow comparison exists');
  assert.match(comparison, /XML/);
  assert.match(comparison, /Other App Store apps also offer CSV export/);
  assert.match(comparison, /preview/);
  assert.match(comparison, /folder/);
});

test('CSV preview is an explicitly synthetic, ordered excerpt of the production-generated fixture', async () => {
  const html = sources['apple-health-to-csv'];
  const fixturePath = 'reference/generated/core/summary-day.csv';
  const [published, producer] = await Promise.all([
    readFile(path.join(ROOT, 'docs-src/public', fixturePath), 'utf8'),
    readFile(path.join(ROOT, '../apple/docs', fixturePath), 'utf8'),
  ]);
  assert.equal(published, producer, 'download matches the Apple generated reference');
  assert.ok(html.includes(`href="/docs/${fixturePath}" download`), 'download uses the existing generated artifact');
  assert.match(html, /id="csv-example-caption"[^>]*>[\s\S]*?Synthetic example \(selected rows\)/);
  assert.match(html, /role="region"[^>]*aria-labelledby="csv-example-caption"[^>]*tabindex="0"/);
  const excerpt = html.match(/<code class="language-csv">([\s\S]*?)<\/code>/)?.[1];
  assert.ok(excerpt, 'inline CSV excerpt exists');
  const lines = excerpt.trim().split('\n');
  assert.equal(lines[0], 'Date,Category,Metric,Value,Unit,Timestamp');
  assert.ok(lines.some((line) => line.includes(',Metadata,schema_version,13,,')), 'Apple v13 identified');
  const original = published.trim().split('\n');
  let previous = -1;
  for (const line of lines) {
    const position = original.indexOf(line, previous + 1);
    assert.ok(position > previous, `exact generated row in source order: ${line}`);
    previous = position;
  }
  assert.ok(lines.some((line) => line.split(',').length === 5), 'compatibility aggregate width is not padded');
  assert.ok(lines.some((line) => line.split(',').length === 6), 'metadata retains all six fields');
});

test('CSV hero table stays consistent with the downloadable producer fixture', async () => {
  const html = sources['apple-health-to-csv'];
  const hero = html.match(/<aside class="csv-sample-card"[\s\S]*?<\/aside>/)?.[0];
  assert.ok(hero, 'sample card exists');
  const fixture = await readFile(path.join(ROOT, 'docs-src/public/reference/generated/core/summary-day.csv'), 'utf8');
  const displayed = [...hero.matchAll(/<tr><th scope="row">([^<]+)<\/th><td>([^<]+)<\/td><td>([^<]+)<\/td><\/tr>/g)];
  assert.equal(displayed.length, 3, 'all three visible rows are checked');
  for (const [, label, value, unit] of displayed) {
    // These are plain numeric summary rows, not quoted source-record JSON cells.
    const metric = label.replace(/ \(sleep\)$/, '');
    assert.ok(Number.isFinite(Number(value)), `${label}: numeric preview`);
    const row = fixture.split('\n').find(line => {
      const fields = line.split(',');
      return fields[2] === metric && (label.endsWith(' (sleep)') ? fields[1] === 'Sleep' : true);
    });
    assert.ok(row, `${label}: metric exists in the downloaded fixture`);
    const [date, , , expectedValue, expectedUnit] = row.split(',');
    assert.equal(value, expectedValue, `${label}: producer value`);
    assert.equal(unit, expectedUnit, `${label}: producer unit`);
    const displayedDate = new Intl.DateTimeFormat('en-US', {
      year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC',
    }).format(new Date(`${date}T00:00:00Z`));
    assert.ok(hero.includes(displayedDate), `${label}: sample date`);
  }
});

test('CSV guide uses a standalone article column rather than the shared sidebar layout', async () => {
  assert.ok(sources['apple-health-to-csv'].includes('class="about-layout csv-layout"'));
  const styles = await readFile(path.join(ROOT, 'assets/about.css'), 'utf8');
  const layout = styles.match(/\.csv-layout\s*\{([^}]+)\}/)?.[1];
  assert.ok(layout, 'page-scoped layout exists');
  assert.match(layout, /grid-template-columns:\s*minmax\(0,\s*[^)]+\)\s*;/, 'one flexible article column');
  assert.match(styles, /\.csv-layout p code\s*\{\s*overflow-wrap: anywhere;/, 'long inline headers wrap on narrow screens');
});

test('CSV FAQ answers match structured data and explain the paid offer', () => {
  const html = sources['apple-health-to-csv'];
  const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
  const faq = graph.find((entry) => entry['@type'] === 'FAQPage');
  const visible = html.slice(html.indexOf('<div class="faq-list">'));
  for (const question of faq.mainEntity) {
    assert.ok(visible.includes(`<p>${question.acceptedAnswer.text}</p>`), `visible answer matches: ${question.name}`);
  }
  const pricing = faq.mainEntity.find((entry) => entry.name === 'Is it free?').acceptedAnswer.text;
  assert.match(pricing, /7-day free trial/);
  assert.match(pricing, /Lifetime has no trial/);
});
