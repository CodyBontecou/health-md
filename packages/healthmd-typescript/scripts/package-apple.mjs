import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const packageRoot = new URL('../../../apps/apple/Packages/HealthMdJavaScriptHost/', import.meta.url);
for (const [source, destination] of [
  ['../dist/registry-host.js', 'Sources/HealthMdJavaScriptHost/Resources/registry-host.js'],
  ['../build/apple-host-conformance/apple-v11-sleep-range-session-callable-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v11-sleep-range-session-callable-host.js'],
  ['../build/apple-host-conformance/apple-v11-sleep-range-combined-plan-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v11-sleep-range-combined-plan-host.js'],
  ['../build/apple-host-conformance/apple-v11-daily-json-plan-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v11-daily-json-plan-host.js'],
  ['../build/apple-host-conformance/apple-v11-mixed-plan-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v11-mixed-plan-host.js'],
  ['../build/apple-host-conformance/apple-file-backed-append-swift-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-file-backed-append-swift-host.js'],
  ['../tests/fixtures/apple-file-backed-append-native-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-file-backed-append-native-v1.json'],
  ['../build/apple-host-conformance/apple-inline-append-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-inline-append-host.js'],
  ['../tests/fixtures/apple-inline-append-native-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-inline-append-native-v1.json'],
  ['../build/apple-host-conformance/apple-markdown-update-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-markdown-update-host.js'],
  ['../tests/fixtures/apple-markdown-document-native-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-markdown-document-native-v1.json'],
  ['../tests/fixtures/apple-markdown-update-native-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-markdown-update-native-v1.json'],
  ['../build/apple-host-conformance/apple-drive-final-bytes-swift-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-drive-final-bytes-swift-host.js'],
  ['../tests/fixtures/apple-drive-final-bytes-native-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-drive-final-bytes-native-v1.json'],
  ['../build/apple-host-conformance/apple-scoped-note-patch-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-scoped-note-patch-host.js'],
  ['../tests/fixtures/apple-scoped-note-patch-native-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-scoped-note-patch-native-v1.json'],
  ['../build/apple-host-conformance/apple-scoped-note-merge-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-scoped-note-merge-host.js'],
  ['../tests/fixtures/apple-scoped-note-merge-native-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-scoped-note-merge-native-v1.json'],
  ['../build/apple-host-conformance/apple-v11-f-full-json-shadow-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v11-f-full-json-shadow-host.js'],
  ['../build/apple-host-conformance/apple-v11-workout-range-semantics-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v11-workout-range-semantics-host.js'],
  ['../dist/apple-v7-maintained-steps-json-plan-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v7-maintained-steps-json-plan-host.js'],
  ['../dist/apple-v7-maintained-steps-json-range-plan-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v7-maintained-steps-json-range-plan-host.js'],
  ['../dist/apple-v8-steps-json-plan-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v8-steps-json-plan-host.js'],
  ['../dist/apple-v8-steps-json-markdown-plan-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v8-steps-json-markdown-plan-host.js'],
  ['../build/apple-host-conformance/apple-v8-saved-bases-overwrite-plan-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v8-saved-bases-overwrite-plan-host.js'],
  ['../build/apple-host-conformance/apple-v8-native-csv-overwrite-plan-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v8-native-csv-overwrite-plan-host.js'],
  ['../tests/fixtures/apple-v8-native-csv-overwrite-oracle-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v8-native-csv-overwrite-oracle-v1.json'],
  ['../build/apple-host-conformance/apple-v8-saved-all-four-overwrite-plan-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v8-saved-all-four-overwrite-plan-host.js'],
  ['../build/apple-host-conformance/apple-v8-saved-all-four-utc-date-overwrite-host.js', 'Sources/HealthMdJavaScriptHost/Resources/apple-v8-saved-all-four-utc-date-overwrite-host.js'],
  ['../tests/fixtures/apple-v8-saved-all-four-overwrite-oracle-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v8-saved-all-four-overwrite-oracle-v1.json'],
  ['../tests/fixtures/registry-oracle-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/registry-oracle-v1.json'],
  ['../dist/apple-v8-daily-json-host.js', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v8-daily-json-host.js'],
  ['../tests/fixtures/apple-v8-daily-json-shadow-oracle-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v8-daily-json-shadow-oracle-v1.json'],
  ['../tests/fixtures/apple-v8-steps-json-plan-oracle-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v8-steps-json-plan-oracle-v1.json'],
  ['../dist/apple-v8-steps-json-markdown-plan-host.js', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v8-steps-json-markdown-plan-host.js'],
  ['../tests/fixtures/apple-v8-steps-json-markdown-plan-oracle-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v8-steps-json-markdown-plan-oracle-v1.json'],
  ['../tests/fixtures/apple-v8-fallback-bases-rust-oracle-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v8-fallback-bases-rust-oracle-v1.json'],
  ['../tests/fixtures/apple-v8-saved-bases-overwrite-oracle-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v8-saved-bases-overwrite-oracle-v1.json'],
  ['../tests/fixtures/apple-v8-saved-all-four-utc-owner-dates-oracle-v1.json', 'Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v8-saved-all-four-utc-owner-dates-oracle-v1.json'],
  ...[
    'apple-v7-historical-four-format-plan-host.js',
    'apple-v7-historical-structural-four-format-plan-host.js',
    'apple-v8-fallback-bases-plan-host.js',
    'apple-v8-saved-all-four-utc-date-overwrite-host.js',
    'apple-v11-f-range-json-shadow-host.js',
    'apple-v11-f-daily-json-shadow-host.js',
    'apple-v11-f-full-json-shadow-host.js',
    'apple-v11-f-sleep-semantics-host.js',
  ].map(name => ['../build/apple-host-conformance/' + name, 'Tests/HealthMdJavaScriptHostTests/Fixtures/' + name]),
]) {
  const bytes = readFileSync(new URL(source, import.meta.url));
  const target = new URL(destination, packageRoot);
  if (process.argv.includes('--check')) {
    if (!bytes.equals(readFileSync(target))) throw Error(`Apple packaged asset drift: ${destination}`);
  } else { mkdirSync(new URL('.', target), {recursive: true}); writeFileSync(target, bytes); }
}
const iosRoot = new URL('../../../apps/apple/TypeScriptRegistryHost/', import.meta.url);
const oracleBytes = readFileSync(new URL('../tests/fixtures/registry-oracle-v1.json', import.meta.url));
const testOracle = new URL('HostConformance/Fixtures/registry-oracle-v1.json', iosRoot);
if (process.argv.includes('--check')) {
  if (!oracleBytes.equals(readFileSync(testOracle))) throw Error('iOS test oracle drift');
} else { mkdirSync(new URL('.', testOracle), {recursive: true}); writeFileSync(testOracle, oracleBytes); }
const iosBytes = Buffer.concat([
  readFileSync(new URL('../dist/registry-host.js', import.meta.url)), Buffer.from('\n'),
  readFileSync(new URL('JavaScript/registry-native-glue.js', iosRoot)),
]);
const iosTarget = new URL('Resources/healthmd-registry.ios.js', iosRoot);
if (process.argv.includes('--check')) {
  if (!iosBytes.equals(readFileSync(iosTarget))) throw Error('iOS packaged registry asset drift');
} else { mkdirSync(new URL('.', iosTarget), {recursive: true}); writeFileSync(iosTarget, iosBytes); }
const iosConformanceAssets = [
  [readFileSync(new URL('../tests/fixtures/apple-v8-daily-json-shadow-oracle-v1.json', import.meta.url)),
    'HostConformance/Fixtures/apple-v8-daily-json-shadow-oracle-v1.json'],
  [Buffer.concat([
    readFileSync(new URL('../dist/apple-v8-daily-json-host.js', import.meta.url)), Buffer.from('\n'),
    readFileSync(new URL('JavaScript/apple-v8-daily-json-native-glue.js', iosRoot)),
  ]), 'HostConformance/Fixtures/healthmd-apple-v8-daily-json.ios.js'],
  [readFileSync(new URL('../tests/fixtures/apple-v8-steps-json-plan-oracle-v1.json', import.meta.url)),
    'HostConformance/Fixtures/apple-v8-steps-json-plan-oracle-v1.json'],
  [Buffer.concat([
    readFileSync(new URL('../dist/apple-v8-steps-json-plan-host.js', import.meta.url)), Buffer.from('\n'),
    readFileSync(new URL('JavaScript/apple-v8-steps-json-plan-native-glue.js', iosRoot)),
  ]), 'HostConformance/Fixtures/healthmd-apple-v8-steps-json-plan.ios.js'],
  [readFileSync(new URL('../tests/fixtures/apple-v8-steps-json-markdown-plan-oracle-v1.json', import.meta.url)),
    'HostConformance/Fixtures/apple-v8-steps-json-markdown-plan-oracle-v1.json'],
  [Buffer.concat([
    readFileSync(new URL('../dist/apple-v8-steps-json-markdown-plan-host.js', import.meta.url)), Buffer.from('\n'),
    readFileSync(new URL('JavaScript/apple-v8-steps-json-markdown-plan-native-glue.js', iosRoot)),
  ]), 'HostConformance/Fixtures/healthmd-apple-v8-steps-json-markdown-plan.ios.js'],
  // The existing sleep-range conformance bundle is a sealed fixture.
  [Buffer.concat([
    readFileSync(new URL('../build/apple-host-conformance/apple-v11-sleep-range-combined-plan-host.js', import.meta.url)),
    Buffer.from('\n'), readFileSync(new URL('JavaScript/apple-v11-sleep-range-native-glue.js', iosRoot)),
  ]), 'HostConformance/Fixtures/healthmd-apple-v11-sleep-range-preview.ios.js'],
  [Buffer.concat([
    readFileSync(new URL('../build/apple-host-conformance/apple-v11-sleep-range-session-callable-host.js', import.meta.url)),
    Buffer.from('\n'), readFileSync(new URL('JavaScript/apple-v11-sleep-semantics-native-glue.js', iosRoot)),
  ]), 'HostConformance/Fixtures/healthmd-apple-v11-sleep-semantics.ios.js'],
  ...['apple', 'android'].map(sender => [
    readFileSync(new URL(`../../contracts/shared-setup/v2/fixtures/${sender}-shared-setup-v2.json`, import.meta.url)),
    `HostConformance/Fixtures/${sender}-shared-setup-v2.json`,
  ]),
  [Buffer.concat([
    readFileSync(new URL('../build/shared-setup-host-conformance/shared-setup-apple-preview-host.js', import.meta.url)), Buffer.from('\n'),
    readFileSync(new URL('JavaScript/shared-setup-preview-native-glue.js', iosRoot)),
  ]), 'HostConformance/Fixtures/healthmd-shared-setup-preview.ios.js'],
  [Buffer.concat([
    readFileSync(new URL('../build/profile-overlap-host-conformance/profile-overlap-host.js', import.meta.url)), Buffer.from('\n'),
    readFileSync(new URL('JavaScript/profile-overlap-native-glue.js', iosRoot)),
  ]), 'HostConformance/Fixtures/healthmd-profile-overlap.ios.js'],
  [readFileSync(new URL('../tests/fixtures/apple-profile-overlap-native-projection-v1.json', import.meta.url)),
    'HostConformance/Fixtures/apple-profile-overlap-native-projection-v1.json'],
  [Buffer.concat([
    readFileSync(new URL('../build/archive-endpoint-attention-host-conformance/archive-endpoint-attention-host.js', import.meta.url)),
    Buffer.from('\n'),
    readFileSync(new URL('JavaScript/archive-endpoint-attention-native-glue.js', iosRoot)),
  ]), 'HostConformance/Fixtures/healthmd-archive-endpoint-attention.ios.js'],
  [Buffer.concat([
    readFileSync(new URL('../build/automation-composer-draft-host-conformance/automation-composer-draft-host.js', import.meta.url)),
    Buffer.from('\n'),
    readFileSync(new URL('JavaScript/automation-composer-draft-native-glue.js', iosRoot)),
  ]), 'HostConformance/Fixtures/healthmd-automation-composer-draft.ios.js'],
  [readFileSync(new URL('../tests/fixtures/automation-composer-draft-native-transitions-v1.json', import.meta.url)),
    'HostConformance/Fixtures/automation-composer-draft-native-transitions-v1.json'],
  [Buffer.concat([
    readFileSync(new URL('../build/automation-sentence-host-conformance/automation-sentence-host.js', import.meta.url)),
    Buffer.from('\n'),
    readFileSync(new URL('JavaScript/automation-sentence-native-glue.js', iosRoot)),
  ]), 'HostConformance/Fixtures/healthmd-automation-sentence.ios.js'],
  [readFileSync(new URL('../tests/fixtures/automation-sentence-native-v1.json', import.meta.url)),
    'HostConformance/Fixtures/automation-sentence-native-v1.json'],
  [readFileSync(new URL('../tests/fixtures/automation-output-choices-native-v1.json', import.meta.url)),
    'HostConformance/Fixtures/automation-output-choices-native-v1.json'],
  [readFileSync(new URL('../tests/fixtures/automation-range-native-v1.json', import.meta.url)),
    'HostConformance/Fixtures/automation-range-native-v1.json'],
  [readFileSync(new URL('../tests/fixtures/automation-timing-native-v1.json', import.meta.url)),
    'HostConformance/Fixtures/automation-timing-native-v1.json'],
];
for (const [bytes, destination] of iosConformanceAssets) {
  const target = new URL(destination, iosRoot);
  if (process.argv.includes('--check')) {
    if (!bytes.equals(readFileSync(target))) throw Error(`iOS conformance asset drift: ${destination}`);
  } else {
    writeFileSync(target, bytes);
  }
}
