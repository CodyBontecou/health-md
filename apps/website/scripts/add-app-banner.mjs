#!/usr/bin/env node
// Safari on iPhone and iPad draws Apple's Smart App Banner from this tag. It runs last in the build, so pages from
// every generator (docs, blog, localized pages, visualizations) get it.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_BANNER = '<meta name="apple-itunes-app" content="app-id=6757763969">';

export async function addAppBanner(root) {
  let count = 0;
  for (const entry of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
    const file = path.join(entry.parentPath, entry.name);
    const html = await fs.readFile(file, 'utf8');
    if (!html.includes('</head>') || html.includes('name="apple-itunes-app"')) continue;
    await fs.writeFile(file, html.replace('</head>', () => `${APP_BANNER}</head>`));
    count += 1;
  }
  return count;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
  const count = await addAppBanner(dist);
  if (!count) throw new Error('No pages got the App Store banner; build the site first');
  console.log(`Added the App Store banner to ${count} pages`);
}
