import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
// A single self-contained host artifact, with no eval/import/network/Metro at runtime.
const data = readFileSync(new URL('../dist/generated/registry.js', import.meta.url), 'utf8').replace('export const inventories', 'const inventories');
const operation = readFileSync(new URL('../dist/domain/registry.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/m, '').replace('export function executeRegistryRequest', 'function executeRegistryRequest');
writeFileSync(new URL('../dist/registry-host.js', import.meta.url),
  'globalThis.HealthMdRegistryHost = (() => {\n"use strict";\n' + data + operation + '\nreturn Object.freeze({execute: executeRegistryRequest});\n})();\n');

copyFileSync(
  new URL('../src/desktop/internal/private-direct-v2-runner.mjs', import.meta.url),
  new URL('../dist/desktop/internal/private-direct-v2-runner.mjs', import.meta.url),
);
copyFileSync(
  new URL('../src/desktop/internal/private-agent-data-runner.mjs', import.meta.url),
  new URL('../dist/desktop/internal/private-agent-data-runner.mjs', import.meta.url),
);
