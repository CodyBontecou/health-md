import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addAppBanner, APP_BANNER } from '../scripts/add-app-banner.mjs';

test('each page with a head gets one App Store banner, and only once', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'healthmd-banner-'));
  try {
    await fs.mkdir(path.join(root, 'blog/post'), { recursive: true });
    await fs.writeFile(path.join(root, 'index.html'), '<html><head><title>Home</title></head><body></body></html>');
    await fs.writeFile(path.join(root, 'blog/post/index.html'), '<html><head></head><body></body></html>');
    await fs.writeFile(path.join(root, 'fragment.html'), '<p>No head</p>');
    assert.equal(await addAppBanner(root), 2);
    assert.equal(await addAppBanner(root), 0);
    assert.equal(await fs.readFile(path.join(root, 'index.html'), 'utf8'), `<html><head><title>Home</title>${APP_BANNER}</head><body></body></html>`);
    assert.equal(await fs.readFile(path.join(root, 'fragment.html'), 'utf8'), '<p>No head</p>');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
