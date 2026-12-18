import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../content/blog/fitbit-to-health-connect.md', import.meta.url), 'utf8');

test('Fitbit Health Connect guide marks scores not listed and promises no backfill', () => {
  assert.match(page, /Sleep Score[^\n]*\*\*not listed\*\*/);
  assert.doesNotMatch(page, /\bblocked\b[^\n]*Sleep Score|Sleep Score[^\n]*\bis blocked/i);
  assert.match(page, /don't count on a backfill/);
});

test('Fitbit Health Connect guide links to its sources and sibling guides', () => {
  for (const href of [
    '/blog/fitbit-to-apple-health/',
    '/blog/export-fitbit-data/#section-what-changed-in-2026',
    'https://support.google.com/googlehealth/answer/14506680?hl=en',
    'https://play.google.com/store/apps/details?id=com.healthmd.android',
  ]) assert.ok(page.includes(href), href);
});
