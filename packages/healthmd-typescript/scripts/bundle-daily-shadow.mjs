import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// The pinned compiler emits actual CommonJS exports, including multiple declarations and
// live property references. Static closures replace its loader: no eval/import/Metro/Node
// or ambient native capability is shipped. Build scratch is owned and always removed.
const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'healthmd-shadow-bundle-'));
try {
  cpSync(join(packageRoot, 'src'), join(scratch, 'src'), { recursive: true });
  writeFileSync(join(scratch, 'package.json'), '{"type":"commonjs"}\n');
  const config = JSON.parse(readFileSync(join(packageRoot, 'tsconfig.json'), 'utf8'));
  config.compilerOptions.declaration = false;
  writeFileSync(join(scratch, 'tsconfig.json'), JSON.stringify(config));
  const built = spawnSync(join(packageRoot, 'node_modules/.bin/tsc'), ['-p', join(scratch, 'tsconfig.json')], { encoding: 'utf8' });
  if (built.status !== 0 || built.error) throw Error('Daily shadow CommonJS compilation failed\n' + built.stdout + built.stderr);
  const root = join(scratch, 'dist');
  function closedModules(entries, wrapModule) {
    const modules = new Map();
    const active = new Set();
    function visit(id) {
      if (modules.has(id)) return;
      if (active.has(id)) throw Error('Daily shadow bundle module cycle');
      active.add(id);
      const path = resolve(root, id);
      if (!path.startsWith(root + sep) || !id.endsWith('.js')) throw Error('Daily shadow module outside package');
      const source = readFileSync(path, 'utf8');
      const dependencies = new Map();
      // All requires here are emitted by the pinned compiler from statically checked TS.
      for (const match of source.matchAll(/\brequire\("([^"\n]+)"\)/g)) {
        if (!match[1].startsWith('.')) throw Error('Daily shadow external runtime dependency');
        const target = relative(root, resolve(path, '..', match[1])).split(sep).join('/');
        dependencies.set(match[1], target); visit(target);
      }
      if (/\bimport\s*\(|\bimport\.meta/.test(source)) throw Error('Daily shadow dynamic runtime dependency');
      active.delete(id);
      modules.set(id, wrapModule(id, source, dependencies));
    }
    for (const entry of entries) visit(entry);
    return [...modules.values()].join('');
  }

  function writeBundle(filename, globalName, entries, entrySource, destination = join(packageRoot, 'dist')) {
    const modules = closedModules(entries, (id, source, dependencies) => {
      const imports = [...dependencies].map(([name, target]) => `case ${JSON.stringify(name)}: return modules[${JSON.stringify(target)}];`).join('\n');
      return `modules[${JSON.stringify(id)}] = (() => {\nconst exports = Object.create(null);\n` +
        `function require(name) { switch (name) {\n${imports}\ndefault: throw new Error("host_unavailable");\n} }\n` +
        source + '\nreturn Object.freeze(exports);\n})();\n';
    });
    writeFileSync(join(destination, filename),
      `globalThis.${globalName} = (() => {\n"use strict";\nconst modules = Object.create(null);\n` +
      modules + entrySource + '\n})();\n');
  }

  writeBundle('daily-shadow-host.js', 'HealthMdDailyShadowHost',
    ['operations/android-frozen-daily-shadow.js', 'operations/daily-shadow-control.js'],
    '\nreturn Object.freeze({create: modules["operations/android-frozen-daily-shadow.js"].createAndroidFrozenDailyShadowSession, createControl: modules["operations/daily-shadow-control.js"].createDailyShadowControl});');
  const v5NativeBoundControl = 'operations/android-v5-native-bound-shadow-control.js';
  for (const [filename, factory] of [
    ['v5-four-format-shadow-host.js', 'createV5FourFormatShadowControl'],
    ['v5-rich-pair-shadow-host.js', 'createV5RichPairShadowControl'],
    ['v5-rich-json-shadow-host.js', 'createV5RichJsonShadowControl'],
    ['v5-rich-csv-shadow-host.js', 'createV5RichCsvShadowControl'],
  ]) {
    writeBundle(filename, 'HealthMdDailyShadowHost', [v5NativeBoundControl],
      `\nreturn Object.freeze({createControl: modules[${JSON.stringify(v5NativeBoundControl)}].${factory}});`);
  }

  writeBundle('v5-captured-shadow-host.js', 'HealthMdDailyShadowHost',
    ['operations/android-v5-captured-shadow-control.js'],
    '\nreturn Object.freeze({createControl: modules["operations/android-v5-captured-shadow-control.js"].createV5CapturedShadowControl});');

  writeBundle('v7-body-preview-host.js', 'HealthMdDailyShadowHost',
    ['operations/android-v7-body-preview-control.js'],
    '\nreturn Object.freeze({createControl: modules["operations/android-v7-body-preview-control.js"].createV7BodyPreviewControl});');

  const overlapConformance = join(packageRoot, 'build', 'profile-overlap-host-conformance');
  mkdirSync(overlapConformance, { recursive: true });
  writeBundle('profile-overlap-host.js', 'HealthMdExportProfileOverlapHost',
    ['operations/internal/export-profile-overlap-host.js'],
    '\nreturn Object.freeze({execute: modules["operations/internal/export-profile-overlap-host.js"].compareExportProfileOverlap});',
    overlapConformance);

  const archiveAttentionConformance = join(packageRoot, 'build', 'archive-endpoint-attention-host-conformance');
  mkdirSync(archiveAttentionConformance, { recursive: true });
  writeBundle('archive-endpoint-attention-host.js', 'HealthMdArchiveEndpointAttentionHost',
    ['operations/internal/archive-endpoint-attention-host.js'],
    '\nreturn Object.freeze({execute: modules["operations/internal/archive-endpoint-attention-host.js"].compareArchiveEndpointAttention});',
    archiveAttentionConformance);

  const composerConformance = join(packageRoot, 'build', 'automation-composer-draft-host-conformance');
  mkdirSync(composerConformance, { recursive: true });
  writeBundle('automation-composer-draft-host.js', 'HealthMdAutomationComposerDraftHost',
    ['operations/internal/automation-composer-draft-host.js'],
    '\nreturn Object.freeze({execute: modules["operations/internal/automation-composer-draft-host.js"].compareAutomationComposerDraft});',
    composerConformance);

  const rawIntegrityConformance = join(packageRoot, 'build', 'android-raw-integrity-host-conformance');
  mkdirSync(rawIntegrityConformance, { recursive: true });
  const rawIntegrityModule = 'operations/internal/android-raw-integrity-control.js';
  const rawIntegrityFactory = '\nreturn Object.freeze({createControl: modules["operations/internal/android-raw-integrity-control.js"].createAndroidRawIntegrityControl});';
  writeBundle('android-raw-integrity-host.js', 'HealthMdDailyShadowHost',
    [rawIntegrityModule], rawIntegrityFactory, rawIntegrityConformance);
  writeBundle('android-raw-integrity-embedded.js', 'HealthMdAndroidRawIntegrityHost',
    [rawIntegrityModule], rawIntegrityFactory, rawIntegrityConformance);

  const sentenceConformance = join(packageRoot, 'build', 'automation-sentence-host-conformance');
  mkdirSync(sentenceConformance, { recursive: true });
  const sentenceModule = 'operations/internal/automation-sentence.js';
  const outputChoicesModule = 'operations/internal/automation-output-choices.js';
  const rangeModule = 'operations/internal/automation-range-presentation.js';
  const sentenceFixture = readFileSync(join(packageRoot, 'tests/fixtures/automation-sentence-native-v1.json'));
  const { cases: sentenceCases, periods: sentencePeriods } = JSON.parse(sentenceFixture);
  const outputFixture = JSON.parse(readFileSync(join(packageRoot, 'tests/fixtures/automation-output-choices-native-v1.json')));
  const rangeFixture = JSON.parse(readFileSync(join(packageRoot, 'tests/fixtures/automation-range-native-v1.json')));
  // Bundle inputs alone. Expected output is read independently by the native tests.
  const inputs = sentenceCases.map(({ template, values, emphasis }) => [template, values, emphasis]);
  writeBundle('automation-sentence-host.js', 'HealthMdAutomationSentenceHost', [sentenceModule, outputChoicesModule, rangeModule], `
const inputs = ${JSON.stringify(inputs)};
const hours = ${JSON.stringify(sentencePeriods.map(([hour]) => hour))};
const outputInputs = ${JSON.stringify(outputFixture.cases.map(row => row.slice(0, 4)))};
const rangeInputs = ${JSON.stringify(rangeFixture.cases.map(row => row.slice(0, 5)))};
const availableMetrics = ${JSON.stringify(outputFixture.available_metrics)};
const {projectAutomationSentence, automationDayPeriod} = modules[${JSON.stringify(sentenceModule)}];
const {projectAutomationOutputChoices} = modules[${JSON.stringify(outputChoicesModule)}];
const {projectAutomationRange} = modules[${JSON.stringify(rangeModule)}];
const formatIds = ['markdown', 'obsidian_bases', 'json', 'csv'];
function outputChoices(style, mask, selectedMetrics, dailyNoteEnabled, basesName, mode = 'formatted') {
  const choices = projectAutomationOutputChoices({
    mode, style, selectedMetrics, availableMetrics, dailyNoteEnabled,
    formats: formatIds.filter((_, index) => mask & (1 << index)).reverse(),
    labels: {metrics: selectedMetrics + ' metrics', noteUpdate: 'update my daily note',
      noteLeave: 'leave daily notes alone',
      formats: {markdown: 'Markdown', obsidian_bases: basesName, json: 'JSON', csv: 'CSV'}},
  });
  return choices === undefined ? null : [choices.metrics ?? null, choices.formats ?? null, choices.note ?? null];
}
return Object.freeze({
  execute(request) {
    if (typeof request !== "string" || request.length > 64) throw Error("invalid_request");
    const frame = JSON.parse(request);
    if (!Array.isArray(frame) || frame.length !== 2 || !Number.isSafeInteger(frame[1]) || frame[1] < 0) {
      throw Error("invalid_request");
    }
    const [kind, index] = frame;
    if (kind === "sentence" && index < inputs.length) {
      const segments = projectAutomationSentence(...inputs[index]);
      return JSON.stringify(segments?.map(({kind, token, text}) =>
        kind === "text" ? [kind, text] : [kind, token, text]) ?? null);
    }
    if (kind === "period" && index < hours.length) return JSON.stringify(automationDayPeriod(hours[index]));
    if (kind === "output" && index < outputInputs.length) {
      const input = outputInputs[index];
      return JSON.stringify([
        outputChoices(...input, 'Bases'),
        outputChoices(...input, input[0] === 'composer' ? 'Obsidian Bases' : 'Bases'),
      ]);
    }
    if (kind === "output-raw" && index < 2) {
      return JSON.stringify(outputChoices(index === 0 ? 'summary' : 'composer', 15, 7, true, 'Bases', 'raw'));
    }
    if (kind === "range" && index < rangeInputs.length) {
      const [style, lookbackDays, todayRefreshEnabled, isEnabled, includeToday] = rangeInputs[index];
      const apple = {platform: 'apple', lookbackDays, todayRefreshEnabled, includeToday};
      const android = {platform: 'android', lookbackDays, todayRefreshEnabled, isEnabled};
      return JSON.stringify([apple, android].map(input => {
        const result = projectAutomationRange(style, lookbackDays === null ? null : input);
        if (result === undefined) throw Error("invalid_range_fixture");
        return [result.kind, result.dayCount];
      }));
    }
    throw Error("invalid_request");
  },
});`, sentenceConformance);

  const setupConformance = join(packageRoot, 'build', 'shared-setup-host-conformance');
  mkdirSync(setupConformance, { recursive: true });
  const setupObservation = readFileSync(join(packageRoot, 'scripts/shared-setup-preview-observation.js'), 'utf8') + '\n';
  const setupEntry = readFileSync(join(packageRoot, 'scripts/shared-setup-candidate-host-entry.js'), 'utf8');
  const setupModules = ['operations/shared-setup-profile-registry.js', 'encoding/utf8.js', 'encoding/base64-url-decode.js'];
  writeBundle('shared-setup-candidate-host.js', 'HealthMdSharedSetupCandidateHost',
    setupModules, setupObservation + setupEntry, setupConformance);
  for (const [filename, globalName, receiver] of [
    ['shared-setup-preview-host.js', 'HealthMdDailyShadowHost', 'android'],
    ['shared-setup-apple-preview-host.js', 'HealthMdSharedSetupPreviewHost', 'apple'],
  ]) {
    writeBundle(filename, globalName, setupModules, setupObservation + `
return Object.freeze({
  createControl(ports) {
    const observer = createPreviewObservation(ports.yieldToHost, ${JSON.stringify(receiver)});
    return Object.freeze({
      async execute(controlJSON, chunk) {
        const control = JSON.parse(controlJSON);
        const result = control.operation === "preview"
          ? await observer.exchange(control, chunk)
          : { ok: false, reason: "invalid_request" };
        return JSON.stringify({ ok: true, result });
      },
      cancel: observer.cancel,
    });
  },
});
`, setupConformance);
  }

  writeBundle('apple-v8-daily-json-host.js', 'HealthMdAppleV8DailyJsonHost',
    ['render/apple-v8-daily-json-shadow.js', 'encoding/utf8.js'], `
const renderer = modules["render/apple-v8-daily-json-shadow.js"];
const {encodeUtf8, decodeUtf8} = modules["encoding/utf8.js"];
async function execute(request) {
  if (typeof request !== "string" || request.length > renderer.APPLE_V8_DAILY_JSON_MAX_REQUEST_BYTES) {
    throw new Error("apple_daily_json_request_rejected");
  }
  try {
    const input = encodeUtf8(request);
    if (input === undefined) throw new Error();
    const output = decodeUtf8(await renderer.renderAppleV8DailyJsonShadow(input));
    if (output === undefined) throw new Error();
    return output;
  } catch {
    throw new Error("apple_daily_json_request_rejected");
  }
}
return Object.freeze({execute});`);
  const planEntry = readFileSync(join(packageRoot, 'scripts/apple-v8-steps-plan-host-entry.js'), 'utf8');
  writeBundle('apple-v8-steps-json-plan-host.js', 'HealthMdAppleV8StepsJsonPlanHost',
    ['operations/apple-v8-steps-json-plan.js'], '\nreturn ' + planEntry);
  const mixedPlanEntry = readFileSync(join(packageRoot, 'scripts/apple-v8-steps-json-markdown-plan-host-entry.js'), 'utf8');
  writeBundle('apple-v8-steps-json-markdown-plan-host.js', 'HealthMdAppleV8StepsJsonMarkdownPlanHost',
    ['operations/apple-v8-steps-json-plan.js', 'encoding/base64-url.js'], '\nreturn ' + mixedPlanEntry);
  const maintainedV7Entry = readFileSync(join(packageRoot, 'scripts/apple-v7-maintained-steps-json-plan-host-entry.js'), 'utf8');
  writeBundle('apple-v7-maintained-steps-json-plan-host.js', 'HealthMdAppleV7MaintainedStepsJsonPlanHost',
    ['operations/apple-v7-maintained-steps-json-plan.js'], '\nreturn ' + maintainedV7Entry);
  const maintainedV7RangeEntry = readFileSync(join(packageRoot, 'scripts/apple-v7-maintained-steps-json-range-plan-host-entry.js'), 'utf8');
  writeBundle('apple-v7-maintained-steps-json-range-plan-host.js', 'HealthMdAppleV7MaintainedStepsJsonRangePlanHost',
    ['operations/apple-v7-maintained-steps-json-plan.js'], '\nreturn ' + maintainedV7RangeEntry);
  // Keep app-free conformance bundles out of the desktop npm distribution.
  const conformance = join(packageRoot, 'build', 'apple-host-conformance');
  mkdirSync(conformance, { recursive: true });
  const archivedV7Entry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v7-historical-four-format-plan.js'), 'utf8');
  for (const [filename, globalName, scope, errorScope, operation] of [
    ['apple-v7-historical-four-format-plan-host.js', 'HealthMdAppleV7HistoricalFourFormatPlanHost', '', '', ''],
    ['apple-v7-historical-structural-four-format-plan-host.js', 'HealthMdAppleV7HistoricalStructuralFourFormatPlanHost',
      'structural ', 'structural_', 'Structural'],
  ]) {
    const entry = archivedV7Entry.replace('__V7_SCOPE__', scope)
      .replaceAll('__V7_ERROR__', errorScope).replace('__V7_OPERATION__', operation);
    writeBundle(filename, globalName, ['operations/apple-v7-historical-four-format-plan.js'], '\nreturn ' + entry, conformance);
  }
  const fallbackV8Entry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v8-fallback-bases-plan.js'), 'utf8');
  writeBundle('apple-v8-fallback-bases-plan-host.js', 'HealthMdAppleV8FallbackBasesPlanHost',
    ['operations/apple-v8-fallback-bases-plan.js', 'encoding/base64-url.js'], '\nreturn ' + fallbackV8Entry, conformance);
  const v8OverwriteEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v8-native-overwrite.js'), 'utf8');
  const singleArtifactResult = `    if (exchanges !== 2 || pending !== null || artifactBytes.length > maximumBytes) rejectRequest();
    const [{byte_count, sha256: digest, ...identity}] = plan.items;
    const result = JSON.stringify({
      ...plan,
      items: [{...identity, content_base64: base64(artifactBytes), byte_count, sha256: digest}],
    });`;
  const fourArtifactResult = `    if (exchanges !== 8 || pending !== null || artifactBytes.length !== 4 || plan.items.length !== 4) rejectRequest();
    const result = JSON.stringify({
      ...plan,
      items: plan.items.map(({byte_count, sha256: digest, ...identity}, index) =>
        ({...identity, content_base64: base64(artifactBytes[index]), byte_count, sha256: digest})),
    });`;
  for (const [stem, suffix, error, comment, hashCount, maximumBytes, result] of [
    ['apple-v8-saved-bases-overwrite', 'SavedBasesOverwrite', 'saved_bases_overwrite',
      'Saved native v8 Bases overwrite comparison for the restricted test JavaScriptCore host.', 2, 2048, singleArtifactResult],
    ['apple-v8-native-csv-overwrite', 'NativeCsvOverwrite', 'native_csv_overwrite',
      'Native v8 CSV overwrite comparison for the restricted JavaScriptCore host.', 2, 2048, singleArtifactResult],
    ['apple-v8-saved-all-four-overwrite', 'SavedAllFourOverwrite', 'saved_all_four_overwrite',
      'Saved native v8 four-format overwrite comparison for the restricted JavaScriptCore host.', 8, 4096, fourArtifactResult],
  ]) {
    const entry = v8OverwriteEntry.replace('__OVERWRITE_COMMENT__', comment)
      .replace('__OVERWRITE_MODULE__', stem + '.js')
      .replaceAll('__OVERWRITE_ERROR__', 'apple_v8_' + error)
      .replace('__OVERWRITE_HANDLER__', 'planAppleV8' + suffix)
      .replace('__OVERWRITE_HASH_COUNT__', String(hashCount))
      .replace('__OVERWRITE_MAXIMUM_BYTES__', String(maximumBytes))
      .replace('__OVERWRITE_RESULT__', result);
    writeBundle(stem + '-plan-host.js', 'HealthMdAppleV8' + suffix + 'PlanHost',
      ['operations/' + stem + '.js', 'encoding/base64-url.js'], '\nreturn ' + entry, conformance);
  }
  const fRangeEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v11-f-range-json-shadow.js'), 'utf8');
  writeBundle('apple-v11-f-range-json-shadow-host.js', 'HealthMdAppleV11FRangeJsonShadowHost',
    ['operations/internal/apple-v11-f-range-json-shadow.js'], '\nreturn ' + fRangeEntry, conformance);
  const fDailyEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v11-f-daily-json-shadow.js'), 'utf8');
  writeBundle('apple-v11-f-daily-json-shadow-host.js', 'HealthMdAppleV11FDailyJsonShadowHost',
    ['operations/internal/apple-v11-f-daily-json-shadow.js'], '\nreturn ' + fDailyEntry, conformance);
  const fFullEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v11-f-full-json-shadow.js'), 'utf8');
  writeBundle('apple-v11-f-full-json-shadow-host.js', 'HealthMdAppleV11FFullJsonShadowHost',
    ['operations/internal/apple-v11-f-full-json-shadow.js'], '\nreturn ' + fFullEntry, conformance);
  const fSemanticEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v11-f-sleep-semantics.js'), 'utf8');
  writeBundle('apple-v11-f-sleep-semantics-host.js', 'HealthMdAppleV11FSleepSemanticsHost',
    ['operations/internal/apple-v11-f-sleep-semantics.js', 'operations/internal/apple-v11-f-full-json-shadow.js'], '\nreturn ' + fSemanticEntry, conformance);
  const utcDateEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v8-saved-all-four-utc-date-overwrite.js'), 'utf8');
  writeBundle('apple-v8-saved-all-four-utc-date-overwrite-host.js', 'HealthMdAppleV8SavedAllFourOverwriteUTCDateProbe',
    ['operations/internal/apple-v8-saved-all-four-utc-date-overwrite.js', 'encoding/base64-url.js'], '\nreturn ' + utcDateEntry, conformance);
  // The archived registry-v2 sleep session bundle is sealed in the Swift test fixtures.
  const callableSleepEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v11-sleep-range-session-callable.js'), 'utf8');
  writeBundle('apple-v11-sleep-range-session-callable-host.js', 'HealthMdAppleV11SleepRangeSessionCallableHost',
    ['operations/internal/apple-v11-sleep-range-session.js'], '\nreturn ' + callableSleepEntry, conformance);
  const combinedRangeEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v11-sleep-range-combined-plan.js'), 'utf8');
  writeBundle('apple-v11-sleep-range-combined-plan-host.js', 'HealthMdAppleV11SleepRangeCombinedPlanHost',
    ['operations/apple-v11-sleep-range-json-plan.js', 'encoding/utf8.js'], '\nreturn ' + combinedRangeEntry, conformance);
  const dailyV11Entry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v11-daily-json-plan.js'), 'utf8');
  writeBundle('apple-v11-daily-json-plan-host.js', 'HealthMdAppleV11DailyJsonPlanHost',
    ['operations/internal/apple-v11-daily-json-plan.js', 'encoding/base64-url.js'], '\nreturn ' + dailyV11Entry, conformance);
  const dailyV11NativeGlue = readFileSync(join(packageRoot, '../../apps/apple/TypeScriptRegistryHost/JavaScript/apple-v11-daily-native-glue.js'), 'utf8');
  writeBundle('apple-v11-daily-preview.ios.js', 'HealthMdAppleV11DailyCallableHost',
    ['operations/internal/apple-v11-daily-json-plan.js', 'encoding/base64-url.js'], dailyV11NativeGlue, conformance);
  const mixedV11Entry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v11-mixed-plan.js'), 'utf8');
  writeBundle('apple-v11-mixed-plan-host.js', 'HealthMdAppleV11MixedPlanHost',
    ['operations/internal/apple-v11-mixed-plan.js', 'encoding/base64-url.js'], '\nreturn ' + mixedV11Entry, conformance);
  writeBundle('apple-file-backed-append-host.js', 'HealthMdAppleFileBackedAppendHost',
    ['operations/internal/apple-file-backed-append.js'],
    '\nreturn Object.freeze({plan: modules["operations/internal/apple-file-backed-append.js"].planAppleFileBackedAppend});',
    conformance);
  const appendSwiftEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-file-backed-append-swift.js'), 'utf8');
  writeBundle('apple-file-backed-append-swift-host.js', 'HealthMdAppleFileBackedAppendSwiftHost',
    ['operations/internal/apple-file-backed-append.js'], '\nreturn ' + appendSwiftEntry, conformance);
  writeBundle('apple-inline-append-host.js', 'HealthMdAppleInlineAppendHost',
    ['operations/internal/apple-inline-append.js'],
    '\nreturn Object.freeze({plan: modules["operations/internal/apple-inline-append.js"].planAppleInlineAppend});',
    conformance);
  writeBundle('apple-markdown-document-host.js', 'HealthMdAppleMarkdownDocumentHost',
    ['render/internal/apple-markdown-marker-boundaries.js', 'render/internal/apple-markdown-document.js'],
    '\nreturn Object.freeze(modules["render/internal/apple-markdown-document.js"]);', conformance);
  writeBundle('apple-markdown-yaml-syntax-host.js', 'HealthMdAppleMarkdownYamlSyntaxHost',
    ['render/internal/apple-markdown-marker-boundaries.js', 'render/internal/apple-markdown-yaml-keys.js',
      'render/internal/apple-markdown-yaml-scalars.js'],
    '\nreturn Object.freeze({...modules["render/internal/apple-markdown-yaml-keys.js"], ...modules["render/internal/apple-markdown-yaml-scalars.js"]});',
    conformance);
  writeBundle('apple-markdown-update-host.js', 'HealthMdAppleMarkdownUpdateHost',
    ['render/internal/apple-markdown-marker-boundaries.js', 'render/internal/apple-markdown-document.js',
      'render/internal/apple-markdown-yaml-keys.js', 'render/internal/apple-markdown-yaml-scalars.js',
      'render/internal/apple-markdown-yaml-lexing.js', 'render/internal/apple-markdown-yaml-blocks.js',
      'render/internal/apple-markdown-yaml-anchors.js', 'render/internal/apple-markdown-update.js'],
    '\nreturn Object.freeze({...modules["render/internal/apple-markdown-update.js"], ...modules["render/internal/apple-markdown-yaml-blocks.js"], ...modules["render/internal/apple-markdown-yaml-anchors.js"]});',
    conformance);
  const driveFinalBytesModules = [
    'render/internal/apple-markdown-marker-boundaries.js', 'render/internal/apple-markdown-document.js',
      'render/internal/apple-markdown-yaml-keys.js', 'render/internal/apple-markdown-yaml-scalars.js',
      'render/internal/apple-markdown-yaml-lexing.js', 'render/internal/apple-markdown-yaml-blocks.js',
      'render/internal/apple-markdown-yaml-anchors.js', 'render/internal/apple-markdown-update.js',
    'encoding/utf8.js', 'operations/internal/apple-drive-final-bytes.js',
  ];
  writeBundle('apple-drive-final-bytes-host.js', 'HealthMdAppleDriveFinalBytesHost', driveFinalBytesModules,
    '\nreturn Object.freeze({merge: modules["operations/internal/apple-drive-final-bytes.js"].mergeAppleDriveFinalBytes});',
    conformance);
  const driveSwiftEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-drive-final-bytes-swift.js'), 'utf8');
  writeBundle('apple-drive-final-bytes-swift-host.js', 'HealthMdAppleDriveFinalBytesSwiftHost',
    [...driveFinalBytesModules, 'encoding/base64-url.js', 'encoding/base64-url-decode.js'],
    '\nreturn ' + driveSwiftEntry, conformance);
  writeBundle('apple-scoped-note-patch-host.js', 'HealthMdAppleScopedNotePatchHost',
    ['render/internal/apple-scoped-note-patch.js'],
    '\nreturn Object.freeze({prepare: modules["render/internal/apple-scoped-note-patch.js"].prepareAppleScopedNotePatch});',
    conformance);
  writeBundle('apple-scoped-note-merge-host.js', 'HealthMdAppleScopedNoteMergeHost',
    ['render/internal/apple-scoped-note-merge.js'],
    '\nreturn Object.freeze({merge: modules["render/internal/apple-scoped-note-merge.js"].mergeAppleScopedNote});',
    conformance);
  const workoutEntry = readFileSync(join(packageRoot, 'scripts/apple-host-conformance/apple-v11-workout-range-semantics.js'), 'utf8');
  writeBundle('apple-v11-workout-range-semantics-host.js', 'HealthMdAppleV11WorkoutRangeSemanticsHost',
    ['operations/apple-v11-workout-range-semantics.js', 'encoding/utf8.js'], '\nreturn ' + workoutEntry, conformance);

  // Keep the native desktop provider's fixed stdin program outside the npm package.
  const desktop = join(packageRoot, 'build', 'desktop-host');
  mkdirSync(desktop, { recursive: true });
  const desktopClosure = entry => closedModules([entry], (id, source, dependencies) => {
    if (/\bimport\s*(?:\(|[{'"*])|\beval\s*\(|\bnew\s+Function\b/.test(source)) throw Error('Desktop schema dynamic code');
    const imports = [...dependencies].map(([name, target]) => `case ${JSON.stringify(name)}:return modules[${JSON.stringify(target)}];`).join('\n');
    return `modules[${JSON.stringify(id)}]=(()=>{const exports=Object.create(null);function require(name){switch(name){${imports}default:throw Error("closed module unavailable");}}\n${source}\nreturn Object.freeze(exports);})();\n`;
  });
  writeFileSync(join(desktop, 'offline-data-catalog-shadow.cjs'), '"use strict";\nconst modules=Object.create(null);\n' + desktopClosure('desktop/schema-host.js') + `
if (process.versions.node !== "24.3.0" || !process.permission ||
    process.permission.has("child") || process.permission.has("fs.write")) throw Error();
const args = Object.freeze(["--json","mcp","schema","--data","healthmd_data_catalog"]);
const status = modules["desktop/schema-host.js"].runOfflineSchemaCli(args,{
  stdout:{write(chunk){process.stdout.write(chunk);}},
  stderr:{write(){throw Error();}},
});
if (status !== 0) throw Error();
`);
  writeFileSync(join(desktop, 'offline-query-catalog-shadow.cjs'), '"use strict";\nconst modules=Object.create(null);\n' + desktopClosure('desktop/query-discovery-host.js') + `
if (process.versions.node !== "24.3.0" || !process.permission ||
    process.permission.has("child") || process.permission.has("fs.write")) throw Error();
const args = Object.freeze(["--json","query"]);
modules["desktop/query-discovery-host.js"].runDesktopQuery(args,{
  stdout:{write(chunk){process.stdout.write(chunk);}},
  stderr:{write(){throw Error();}},
},false,() => { throw Error(); }).then(
  status => { if (status !== 0) process.exitCode = 1; },
  () => { process.exitCode = 1; }
);
`);
  writeFileSync(join(desktop, 'agent-data-initialize-shadow.cjs'), '"use strict";\nconst modules=Object.create(null);\n' + desktopClosure('desktop/agent-data-catalog-conformance.js') + `
function observeAgentDataInitializeHex(hex) {
  if (process.versions.node !== "24.3.0" || !process.permission ||
      process.permission.has("child") || process.permission.has("fs.write") ||
      !/^[0-9a-f]{212}$/.test(hex)) throw Error();
  const frame = new Uint8Array(106);
  for (let index = 0; index < frame.length; index++) {
    frame[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  modules["desktop/agent-data-catalog-conformance.js"].observeAgentDataInitialize(frame).then(
    reply => { process.stdout.write(reply); process.stdout.write("\\n"); },
    () => { process.exitCode = 1; }
  );
}
`);
  writeFileSync(join(desktop, 'agent-data-catalog-shadow.cjs'), '"use strict";\nconst modules=Object.create(null);\n' + desktopClosure('desktop/agent-data-catalog-conformance.js') + `
function observeAgentDataCatalogHex(frameHex, pageHex) {
  if (process.versions.node !== "24.3.0" || !process.permission ||
      process.permission.has("child") || process.permission.has("fs.write")) throw Error();
  function decode(hex, length) {
    if (hex.length !== length * 2 || !/^[0-9a-f]+$/.test(hex)) throw Error();
    const result = new Uint8Array(length);
    for (let index = 0; index < length; index++) {
      result[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    }
    return result;
  }
  modules["desktop/agent-data-catalog-conformance.js"].observeAgentDataCatalog(
    decode(frameHex, 103), decode(pageHex, 2523)
  ).then(
    reply => { process.stdout.write(reply); process.stdout.write("\\n"); },
    () => { process.exitCode = 1; }
  );
}
`);
  writeFileSync(join(desktop, 'agent-data-records-shadow.cjs'), '"use strict";\nconst modules=Object.create(null);\n' + desktopClosure('desktop/agent-data-catalog-conformance.js') + `
function observeAgentDataRecordsHex(frameHex, pageHex) {
  if (process.versions.node !== "24.3.0" || !process.permission ||
      process.permission.has("child") || process.permission.has("fs.write")) throw Error();
  function decode(hex, length) {
    if (hex.length !== length * 2 || !/^[0-9a-f]+$/.test(hex)) throw Error();
    const result = new Uint8Array(length);
    for (let index = 0; index < length; index++) {
      result[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    }
    return result;
  }
  modules["desktop/agent-data-catalog-conformance.js"].observeAgentDataRecords(
    decode(frameHex, 161), decode(pageHex, 1917)
  ).then(
    reply => { process.stdout.write(reply); process.stdout.write("\\n"); },
    () => { process.exitCode = 1; }
  );
}
`);
  writeFileSync(join(desktop, 'agent-data-artifacts-shadow.cjs'), '"use strict";\nconst modules=Object.create(null);\n' + desktopClosure('desktop/agent-data-catalog-conformance.js') + `
function observeAgentDataArtifactsHex(frameHex, pageHex) {
  if (process.versions.node !== "24.3.0" || !process.permission ||
      process.permission.has("child") || process.permission.has("fs.write")) throw Error();
  function decode(hex, length) {
    if (hex.length !== length * 2 || !/^[0-9a-f]+$/.test(hex)) throw Error();
    const result = new Uint8Array(length);
    for (let index = 0; index < length; index++) {
      result[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    }
    return result;
  }
  modules["desktop/agent-data-catalog-conformance.js"].observeAgentDataArtifacts(
    decode(frameHex, 105), decode(pageHex, 1971)
  ).then(
    reply => { process.stdout.write(reply); process.stdout.write("\\n"); },
    () => { process.exitCode = 1; }
  );
}
`);
  writeFileSync(join(desktop, 'agent-data-read-chunks-shadow.cjs'), '"use strict";\nconst modules=Object.create(null);\n' + desktopClosure('desktop/agent-data-catalog-conformance.js') + `
function observeAgentDataReadChunkHex(frameHex, pageHex) {
  if (process.versions.node !== "24.3.0" || !process.permission ||
      process.permission.has("child") || process.permission.has("fs.write")) throw Error();
  function decode(hex, length) {
    if (hex.length !== length * 2 || !/^[0-9a-f]+$/.test(hex)) throw Error();
    const result = new Uint8Array(length);
    for (let index = 0; index < length; index++) {
      result[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    }
    return result;
  }
  const [frameLength, pageLength] = frameHex.length === 482 ? [241, 590] : [245, 811];
  modules["desktop/agent-data-catalog-conformance.js"].observeAgentDataReadChunk(
    decode(frameHex, frameLength), decode(pageHex, pageLength)
  ).then(
    reply => { process.stdout.write(reply); process.stdout.write("\\n"); },
    () => { process.exitCode = 1; }
  );
}
`);
} finally { rmSync(scratch, { recursive: true, force: true }); }
