import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const packageRoot = new URL('../../../apps/apple/Packages/HealthMdJavaScriptHost/', import.meta.url);
for (const [source, destination] of [
  ['../dist/registry-host.js', 'Sources/HealthMdJavaScriptHost/Resources/registry-host.js'],
  ['../tests/fixtures/registry-oracle-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/registry-oracle-v1.json'],
]) {
  const bytes = readFileSync(new URL(source, import.meta.url));
  const target = new URL(destination, packageRoot);
  if (process.argv.includes('--check')) {
    if (!bytes.equals(readFileSync(target))) throw Error('Apple packaged registry asset drift');
  } else { mkdirSync(new URL('.', target), {recursive: true}); writeFileSync(target, bytes); }
}
