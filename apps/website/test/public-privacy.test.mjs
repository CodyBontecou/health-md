import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { marked } from 'marked';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultLocale, publishedLocales } from '../i18n/locales.mjs';
import { routePath } from '../i18n/routes.mjs';
import { buildBlog } from '../scripts/build-blog.mjs';
import { buildLocalizedLanding, loadCatalog, renderLanding } from '../scripts/build-localized-pages.mjs';
import { buildLocalizedLegalPages, renderLegalPage } from '../scripts/build-localized-legal-pages.mjs';
import { renderLocalizedSitemap } from '../scripts/build-localized-sitemap.mjs';
import {
  assertCloudBoundaries,
  assertNoRetiredPilot,
  assertPublicPrivacyCopy,
  checkBuiltPublicPrivacy,
  publicPrivacyPages,
} from '../scripts/check-public-privacy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFile(path.join(ROOT, file), 'utf8');
const source = await read('index.html');
const english = await loadCatalog(defaultLocale);

for (const file of publicPrivacyPages) {
  test(`${file}: default/local privacy and optional Health.md Cloud beta are consistent, including FAQs`, async () => {
    const html = await read(file);
    assertPublicPrivacyCopy(html, file);
    assertCloudBoundaries(html, file);
    assert.match(html, /by default/i);
    assert.match(html, /optional/i);
    assert.match(html, /href="\/privacy-policy\.html(?:#retention|#cloud)?"/);
  });
}

for (const { code, path: localePath, surfaces } of publishedLocales('landing')) {
  test(`${code}: landing and both authored guides disclose the Health.md Cloud beta in the reader's language`, async () => {
    const catalog = await loadCatalog(code);
    const html = renderLanding(source, code, english, catalog);
    assertPublicPrivacyCopy(html, code);
    assertCloudBoundaries(html, `landing/${code}`);
    for (const file of surfaces.docs ? ['android.md', 'guides/platform-features.md'] : []) {
      const guide = await read(path.join('docs-src/src/content/docs', localePath, file));
      assertPublicPrivacyCopy(guide, `${code}/${file}`);
      assertCloudBoundaries(guide, `${code}/${file}`);
      assert.match(guide, /\]\(\/privacy-policy\.html\)/);
    }
  });
}

test('local blog workflows and canonical CLI agent index do not deny optional Health.md Cloud', async () => {
  for (const file of [
    'content/blog/export-apple-health-data-to-obsidian.md',
    'content/blog/local-first-health-data-architecture.md',
    'docs-src/agent-docs/cli-llms.txt',
  ]) {
    const copy = await read(file);
    assertPublicPrivacyCopy(copy, file);
    assertCloudBoundaries(copy, file);
  }
});

test('privacy policy keeps the Health.md Cloud retention, deletion, family, AI-provider, and analytics boundaries', async () => {
  const privacy = renderLegalPage(await read('privacy-policy.html'), 'privacy', defaultLocale);
  assertPublicPrivacyCopy(privacy, 'privacy');
  assertCloudBoundaries(privacy, 'privacy');
  assert.match(privacy, /No cloud copy is created by default/);
  assert.doesNotMatch(privacy, /single-owner|cloud pilot|EXE\.dev/i);
  assert.match(privacy, /On <code>cloud\.healthmd\.app<\/code> you sign in with Apple or Google/);
  assert.doesNotMatch(privacy, /operated by Cody Bontecou/);
  assert.match(privacy, /Each complete upload of a day is kept as a revision/);
  assert.match(privacy, /partial upload[\s\S]*is not kept as a revision/);
  assert.match(privacy, /clinic[\s\S]*reports no health values/);
  assert.match(privacy, /EU or EEA country[\s\S]*your uploaded data, its index, and your day notes are kept in the EU/);
  assert.match(privacy, /Eastern North America[\s\S]*your day notes are not pinned to a region[\s\S]*which may be outside the EU/);
  assert.match(privacy, /sign-in sessions are kept in a database held in the EU, for every account/);
  assert.doesNotMatch(privacy, /otherwise the US/);
  assert.match(privacy, /Family, sharing, and the account directory[\s\S]*not pinned to a region[\s\S]*currently keeps them in Western Europe/);
  assert.doesNotMatch(privacy, /stored in the EU for every account/);
  assert.match(privacy, /under 13, or under the national age of digital consent in an EU or EEA country/);
  assert.match(privacy, /16 in any other country/);
  assert.match(privacy, /read-only on health data/);
  assert.match(privacy, /cannot share more, edit your export profiles or schedules, change where your exports go, delete data or your account, connect or disconnect a phone or watch/);
  assert.match(privacy, /Stripe runs in test mode/);
  assert.match(privacy, /point-in-time recovery copies[\s\S]*about 30 days/);
  assert.match(privacy, /stops accepting new uploads[\s\S]*your shares keep working/);
  assert.match(privacy, /refresh tokens of connected apps and assistants only as hashes/);
  assert.match(privacy, /Google Gmail/);
  assert.match(privacy, /App Store Server API and Google Play’s Developer API/);
  assert.match(privacy, /Anthropic’s Claude, but it is switched off/);
  assert.match(privacy, /the day you joined[\s\S]*fresh data[\s\S]*free access ends[\s\S]*return link/);
  assert.match(privacy, /<strong>Clinics:<\/strong>/);
  assert.match(privacy, /Paired-computer notifications[\s\S]*push token[\s\S]*never receives health data/);
  assert.match(privacy, /Clinic access:<\/strong>[\s\S]*Fly\.io in the United States[\s\S]*never receives your health data or name[\s\S]*deleted after 30 days/);
  assert.match(privacy, /Firebase Cloud Messaging for clinic requests on Android/);
  assert.match(privacy, /sign-in session cookie[\s\S]*short-lived cookies/);
  assert.match(privacy, /Day notes:<\/strong>[\s\S]*never part of anything you share[\s\S]*can read them but cannot write/);
  assert.match(privacy, /Day notes and pinned metrics need only a signed-in account/);
  assert.match(privacy, /keeps your day notes; deleting everything removes them/);
  assert.match(privacy, /Other users can’t see your uploads unless you share them/);
  assert.doesNotMatch(privacy, /Only you see it|suggest export settings/);
  assert.match(privacy, /January 31, 2027/);
  assert.match(privacy, /notices about the child’s access go to the guardian/);
  assert.match(privacy, /covered by that app’s own privacy policy/);
  assert.match(privacy, /Effective: December 29, 2026/);
  assert.doesNotMatch(privacy, /does not operate a health-data upload server|retained API exports|stores only hashes of credentials/);
  assert.match(privacy, /may keep it in conversations, logs, or other storage under its own terms/);
  assert.match(privacy, /nothing from the child’s apps is stored, no day notes can be saved, and nothing of theirs is shared until a guardian gives verified consent/);
  assert.match(privacy, /stay until you delete them or delete your account/);
  assert.match(privacy, /removes your account key at once[\s\S]*deletion status stays available for 7 days/);
  assert.match(privacy, /not end-to-end encryption/);
  assert.match(privacy, /support@healthmd\.app/);
  assert.match(privacy, /view and download your cloud data[^.]*for at least 90 days[\s\S]*reminder before we delete it[\s\S]*no sooner than 90 days after your access ended/);
  assert.doesNotMatch(privacy, /after the 90 days we delete/);
  assert.match(privacy, /has no usage analytics/);
  assert.match(privacy, /web sign-in session ends after 30 days without use/);
  assert.match(privacy, /access log \(“Who looked at my data”\) is kept for 1 year/);
  assert.match(privacy, /Isotech LLC/);
  assert.match(privacy, /health records and exported content cannot be represented in an analytics payload/);
  const description = privacy.match(/<meta name="description" content="([^"]+)"/)[1];
  assert.match(description, /Optional Health\.md Cloud, in beta/);
});

test('generated source sitemap is deterministic and dates track page revisions', async () => {
  const sitemap = await read('sitemap.xml');
  assert.equal(renderLocalizedSitemap(sitemap), sitemap, 'Regenerate with npm run i18n:sitemap');
  const entries = new Map([...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(([, entry]) => [
    entry.match(/<loc>([^<]+)<\/loc>/)[1], entry.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1],
  ]));
  for (const { code } of publishedLocales('landing')) {
    assert.equal(entries.get(`https://healthmd.app${routePath('home', code)}`), '2026-10-27');
  }
  for (const [route, file] of [['privacy', 'privacy-policy.html'], ['terms', 'terms-of-service.html']]) {
    const html = await read(file);
    const visibleDate = html.match(/Last updated: ([^<]+)</)[1];
    const date = new Date(`${visibleDate} UTC`).toISOString().slice(0, 10);
    assert.equal(entries.get(`https://healthmd.app${routePath(route, defaultLocale)}`), date);
  }
  for (const file of publicPrivacyPages) {
    const updated = file === 'health-connect-export/index.html' ? '2026-10-30'
      : file === 'apple-health-to-csv/index.html' ? '2026-10-27'
      : file === 'health-data-for-ai/index.html' ? '2026-10-26'
      : ['apple-health-export/index.html'].includes(file) ? '2026-10-30' : '2026-10-04';
    assert.equal(entries.get(`https://healthmd.app/${file.replace(/index\.html$/, '')}`), updated);
  }
});

test('guard rejects each prior blanket promise in body, metadata, and JSON-LD separately', () => {
  for (const promise of [
    'Health.md never stores your health data.',
    'Health.md does not keep a server-side health corpus.',
    'Health.md does not store your health data.',
    'There is no Health.md health-data cloud.',
    'There is no Health.md health-data cloud in the loop.',
    'Health.md keeps no health-data cloud.',
    'Health.md cloud copies None',
    'Health.md does not provide a health-data cloud.',
    'There is no Health.md cloud account for your health archive.',
    'Health.md betreibt keine Cloud für Gesundheitsdaten.',
    'Health.md no opera una nube de datos de salud.',
    'Health.md n’exploite pas de cloud pour les données de santé.',
    'Health.md n’exploite aucun cloud de données de santé.',
    'Health.md non gestisce alcun cloud di dati sanitari.',
    'Health.md beheert geen cloud voor gezondheidsgegevens.',
    'O Health.md não opera uma nuvem de dados de saúde.',
    'Health.mdはヘルスデータ用クラウドを運用していません。',
    'Health.md는 건강 데이터 클라우드를 운영하지 않습니다.',
    'Health.md 不运营任何健康数据云端。',
    '✓ no Health.md health-data cloud',
    '✓ keine Health.md-Cloud für Gesundheitsdaten',
    '✓ sin nube de datos de salud de Health.md',
    '✓ aucun cloud de données de santé Health.md',
    '✓ nessun cloud di dati sanitari di Health.md',
    '✓ geen Health.md-cloud voor gezondheidsgegevens',
    '✓ sem nuvem de dados de saúde do Health.md',
    '✓ Health.mdのヘルスデータクラウドなし',
    '✓ Health.md 건강 데이터 클라우드 없음',
    '✓ 无 Health.md 健康数据云端',
  ]) {
    for (const html of [
      `<p>${promise}</p>`,
      `<meta name="description" content="${promise}">`,
      `<script type="application/ld+json">${JSON.stringify({ '@type': 'WebPage', description: promise })}</script>`,
    ]) assert.throws(() => assertPublicPrivacyCopy(html, 'regression'), /unqualified no-cloud promise/);
  }
  assert.doesNotThrow(() => assertPublicPrivacyCopy('<p>Health.md does not store your health data by default. Direct CLI requests do not use a Health.md health-data cloud. There is no Health.md health-data cloud hop or account in this direct workflow.</p>', 'local scope'));
});

test('built guard independently verifies translated Markdown and rendered blog disclosures', async () => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'healthmd-public-privacy-'));
  const stage = async (file, content) => {
    await mkdir(path.dirname(path.join(output, file)), { recursive: true });
    await writeFile(path.join(output, file), content);
  };
  try {
    await buildLocalizedLegalPages(output);
    await buildBlog({ outputRoot: output });
    for (const file of publicPrivacyPages) await stage(file, await read(file));
    await stage('docs/cli/llms.txt', await read('docs-src/agent-docs/cli-llms.txt'));
    for (const { code, path: localePath, surfaces } of publishedLocales('landing')) {
      await buildLocalizedLanding({ outputRoot: output, locale: code });
      for (const slug of surfaces.docs ? ['android', 'guides/platform-features'] : []) {
        const markdown = await read(path.join('docs-src/src/content/docs', localePath, `${slug}.md`));
        await stage(path.join(localePath, 'docs', slug, 'index.md'), markdown);
        await stage(path.join(localePath, 'docs', slug, 'index.html'), marked.parse(markdown));
      }
    }
    await checkBuiltPublicPrivacy(output);
    const file = 'de/docs/android/index.md';
    const markdown = await readFile(path.join(output, file), 'utf8');
    await stage(file, markdown.replaceAll('Health.md Cloud', 'die Cloud'));
    await assert.rejects(checkBuiltPublicPrivacy(output), /index\.md: missing Health\.md Cloud beta disclosure/);
    await stage(file, markdown);
    const blog = 'blog/local-first-health-data-architecture/index.html';
    const html = await readFile(path.join(output, blog), 'utf8');
    await stage(blog, html.replace('Health.md Cloud beta', 'single-owner Health.md Cloud beta'));
    await assert.rejects(checkBuiltPublicPrivacy(output), /index\.html: still describes the retired single-owner cloud pilot/);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});

test('guard rejects the retired pilot wording in every language it was published in', () => {
  for (const claim of ['The single-owner Health.md Cloud pilot', 'no public signup', 'keine öffentliche Registrierung', '一般公開の登録はありません']) {
    assert.throws(() => assertNoRetiredPilot(`<p>${claim}</p>`, 'regression'), /retired single-owner cloud pilot/);
    assert.throws(() => assertPublicPrivacyCopy(`<p>${claim}</p>`, 'regression'), /retired single-owner cloud pilot/);
  }
});

test('guard rejects JSON-LD/visible answer divergence even when both mention the pilot', () => {
  const html = `<h3>Cloud?</h3><p>Only intentional uploads.</p><script type="application/ld+json">${JSON.stringify({
    '@type': 'FAQPage', mainEntity: [{ name: 'Cloud?', acceptedAnswer: { text: 'Pilot uploads are stored forever.' } }],
  })}</script>`;
  assert.throws(() => assertPublicPrivacyCopy(html, 'FAQ regression'), /visible and JSON-LD answers differ/);
});
