// Registry ownership stays in Rust during coexistence. Never regenerate oracle expectations.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadDataCatalogInput } from './data-catalog-input.mjs';
import { loadUnicodeRenderPolicy } from './unicode-render-input.mjs';
const root = new URL('../../../', import.meta.url);
const inventories = [
  ['metric-registry-pre-v8-c77024b.json', 'b988fa9a0fea4cf3a0768ee6ad89251a15386c87eb929ce1e46b136fd33b1f4b'],
  ['metric-registry-v1.json', '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99'],
  ['metric-registry-v2.json', '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78'],
  ['metric-registry-v3.json', '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337'],
];
function emit(path, content) {
  const dest = new URL('../src/generated/' + path, import.meta.url);
  if (process.argv.includes('--check')) {
    if (readFileSync(dest, 'utf8') !== content) throw Error('generated asset drift: ' + path);
  } else { mkdirSync(new URL('.', dest), { recursive: true }); writeFileSync(dest, content); }
}
const documents = inventories.map(([name, sha256]) => {
  const bytes = readFileSync(new URL('packages/healthmd-core-rust/crates/healthmd-core/registry/' + name, root));
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw Error('registry authority drift');
  return { sha256, document: JSON.parse(bytes) };
});
emit('registry.ts', '// Generated from retained immutable Rust inventories; scripts/generate.mjs.\nexport const inventories = ' + JSON.stringify(documents) + ';\n');
const catalog = readFileSync(new URL('apps/cli/crates/healthmd-mcp/assets/mcp-tools-v1.json', root));
if (createHash('sha256').update(catalog).digest('hex') !== '31377cf8ac0494d8410a2bd9cf69be0c65d1f0394517730e960f0f9a9016f52d') throw Error('catalog authority drift');
emit('direct-catalog.ts', '// Generated from the incumbent packaged MCP catalog.\nexport const directCatalog = ' + JSON.stringify(JSON.parse(catalog)) + ';\n');

const localDirectAppAssets = [
  ['query-visualization', 'localDirectQueryVisualizationHtml', 'query visualization', 'ef9549f9df2dd39b138b36e7f950bb6802c1c256e52747f0e8963a345ed512cd'],
  ['pairing-qr', 'localDirectPairingQrHtml', 'pairing QR', 'be88ccb345466968749d461530b8d854f33dd05fe634fc6192f7ab090cf8daaa'],
];
for (const [name, exportName, description, sha256] of localDirectAppAssets) {
  const bytes = readFileSync(new URL(`apps/cli/crates/healthmd-mcp/assets/${name}-v1.html`, root));
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw Error(`${description} asset drift`);
  const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  emit(`localdirect-${name}.ts`, `// Generated from the incumbent packaged LocalDirect ${description}.\n` +
    `export const ${exportName}: string = ${JSON.stringify(html)};\n`);
}

// Separate reviewed build input; immutable subprocess transcripts are tests only.
const { input: dataInput } = loadDataCatalogInput(root);
emit('data-catalog.ts', '// Generated from the separately reviewed incumbent Agent Data catalog input.\nexport const dataCatalog = ' + JSON.stringify(dataInput.tools) + ';\n');

const unicodeRenderPolicy = loadUnicodeRenderPolicy(root);
emit('unicode-render-policy.ts', '// Generated from locked incumbent Unicode and domain policy APIs; never use ambient ICU.\nimport type { UnicodeRenderPolicy } from \"../render/unicode.types.js\";\nexport const unicodeRenderPolicy: UnicodeRenderPolicy = ' + JSON.stringify(unicodeRenderPolicy) + ';\n');

const shadowDomainPolicy = { semantic_result_core_api_version: unicodeRenderPolicy.semantic_result_core_api_version, accepted_time_zone_labels: unicodeRenderPolicy.accepted_time_zone_labels, limits: Object.fromEntries(Object.entries(unicodeRenderPolicy.limits).filter(([key]) => key.startsWith('semantic_'))) };
emit('shadow-domain-policy.ts', '// Generated from the incumbent domain policy APIs.\nimport type { ShadowDomainPolicy } from \"../domain/android-frozen-sdk.types.js\";\nexport const shadowDomainPolicy: ShadowDomainPolicy = ' + JSON.stringify(shadowDomainPolicy) + ';\n');
