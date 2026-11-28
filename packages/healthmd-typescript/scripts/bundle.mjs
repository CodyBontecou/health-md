import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

// The generated Shared Setup case-fold table ships in dist on every desktop target.
const notices = new URL('../dist/licenses/', import.meta.url);
mkdirSync(notices, { recursive: true });
copyFileSync(
  new URL('../../contracts/shared-setup/v2/UNICODE-LICENSE.txt', import.meta.url),
  new URL('UNICODE-LICENSE.md', notices),
);

// A single self-contained host artifact, with no eval/import/network/Metro at runtime.
const data = readFileSync(new URL('../dist/generated/registry.js', import.meta.url), 'utf8').replace('export const inventories', 'const inventories');
const operation = readFileSync(new URL('../dist/domain/registry.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/m, '').replace('export function executeRegistryRequest', 'function executeRegistryRequest');
writeFileSync(new URL('../dist/registry-host.js', import.meta.url),
  'globalThis.HealthMdRegistryHost = (() => {\n"use strict";\n' + data + operation + '\nreturn Object.freeze({execute: executeRegistryRequest});\n})();\n');

for (const file of ['private-direct-v2-runner.mjs', 'raw-snapshot-replay.mjs', 'private-agent-data-runner.mjs', 'private-export-result-runner.mjs', 'export-result-replay.mjs', 'private-json-frames.mjs', 'direct-trust-result-replay.mjs', 'direct-command-result-replay.mjs',
  'local-read-only-metadata-replay.mjs',
  'scoped-note-stream.mjs', 'generated-path-admission.mjs', 'generated-file-stage-replay.mjs',
  'direct-export-invocation-runner.mjs', 'direct-v1-raw-response-replay.mjs', 'direct-v1-file-receipt-replay.mjs', 'direct-v2-manifest-admission-replay.mjs', 'direct-v2-session-binding-replay.mjs', 'direct-v3-query-request-replay.mjs', 'direct-cli-hello-replay.mjs',
  'private-agent-data-import-main.mjs', 'private-agent-data-ingest-main.mjs', 'private-agent-data-filesystem-cli.mjs',
  'agent-data-import-filesystem.mjs', 'agent-data-directory-index.mjs', 'agent-data-directory-bytes.mjs',
  'agent-data-ndjson-stream.mjs',
  'agent-data-directory-cache.mjs', 'agent-data-external-cache.mjs', 'agent-data-external-index.mjs',
  'agent-data-external-read.mjs', 'agent-data-object-read.mjs', 'agent-data-directory-read.mjs', 'agent-data-filesystem.mjs', 'agent-data-ingest-socket.mjs',
  'private-agent-data-ingest-serve-main.mjs', 'private-agent-data-sqlite-serve-main.mjs',
  'private-agent-data-directory-serve-main.mjs', 'private-agent-data-object-serve-main.mjs', 'agent-data-object-requests.mjs', 'agent-data-object-transport.mjs',
  'agent-data-http-policy.mjs', 'agent-data-http-listener.mjs', 'private-agent-data-serve-cli.mjs',
  'oauth-jwks-verifier.mjs', 'oauth-http-listener.mjs', 'oauth-native-read-bridge.mjs', 'remote-mcp-session.mjs',
  'private-oauth-http-main.mjs', 'metric-chart-observer.mjs', 'query-result-replay.mjs', 'query-plan-replay.mjs', 'direct-query-replay.mjs']) {
  copyFileSync(
    new URL(`../src/desktop/internal/${file}`, import.meta.url),
    new URL(`../dist/desktop/internal/${file}`, import.meta.url),
  );
}
