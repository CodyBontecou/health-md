import { readFileSync, writeFileSync } from 'node:fs';

const [mode, input, ...extra] = process.argv.slice(2);
if (!['--write', '--check'].includes(mode) || !input || extra.length !== 0) {
  throw Error('Usage: generate-desktop-path-unicode.mjs --write|--check <generated-file-paths oracle JSON>');
}
const oracle = JSON.parse(readFileSync(input, 'utf8'));
if (JSON.stringify(oracle.normalization_unicode_version) !== '[17,0,0]' ||
    JSON.stringify(oracle.casefold_unicode_version) !== '[9,0,0]' ||
    !/^[0-9a-f]{64}$/u.test(oracle.scalar_digest) ||
    !Array.isArray(oracle.canonical_decompositions)) {
  throw Error('Unexpected native generated-file Unicode policy');
}
const source = '// Generated from migration_unicode_oracle --generated-file-paths. Do not edit.\n' +
  'export const desktopPathCanonicalDecompositions: readonly (readonly [number, readonly number[]])[] = ' +
  JSON.stringify(oracle.canonical_decompositions) + ';\n' +
  'export const desktopPathScalarDigest = ' + JSON.stringify(oracle.scalar_digest) + ';\n';
const output = new URL('../src/generated/desktop-path-unicode.ts', import.meta.url);
if (mode === '--write') writeFileSync(output, source);
else if (readFileSync(output, 'utf8') !== source) throw Error('Desktop path Unicode table drift');
