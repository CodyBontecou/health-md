import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { planAppleV7HistoricalBases } from '../dist/operations/apple-v7-historical-bases-plan.js';
import { planAppleV7HistoricalFourFormats } from '../dist/operations/apple-v7-historical-four-format-plan.js';
import { AppleV7HistoricalJsonPlanFailure } from '../dist/operations/apple-v7-historical-json-plan.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = async chunks => sha(Buffer.concat(chunks));
const frozen = readFileSync(new URL('../../contracts/render-input/v1/fixtures/historical-pre-v8-c77024b.json', import.meta.url));
assert.equal(sha(frozen), '59fee27e488f76da193d8013fba4ff82d76887fe12df45439ea7de286feb4bc3');
const archive = JSON.parse(frozen).cases.find(item => item.id === 'apple-health-data-v7');
const { configuration: cfg, semantic_result: semantic, expected_plan: original } = archive;
const [owner] = semantic.days;
const [day] = archive.batches[0].days;
const [steps, bodyFat] = owner.values;
assert.equal(owner.owner_date, day.owner_date);
assert.deepEqual([steps.output_key, steps.value.number.representation, steps.value.unit.id],
  ['steps', 'unsigned_integer', 'count']);
assert.deepEqual([bodyFat.output_key, bodyFat.value.number.representation, bodyFat.value.unit.id],
  ['body_fat_percent', 'binary64', 'percent_0_100']);

const common = {
  interface_version: 1,
  profile: semantic.profile,
  registry_version: cfg.registry_version,
  registry_sha256: semantic.registry_sha256,
  profile_revision: semantic.profile_revision,
  render_profile_revision: cfg.render_profile_revision,
  calendar_timezone: cfg.calendar_time_zone,
  unit_system: cfg.unit_system,
  raw_capture_status: cfg.raw_capture_status,
  base_directory: cfg.paths.base_directory,
  format_directory: cfg.paths.format_folders.json,
  filename_template: cfg.paths.filename_template,
  folder_template: cfg.paths.folder_template,
  requested_write_mode: cfg.write_mode,
  request_id: cfg.request_id,
  session_id: cfg.session_id,
  owner_date: owner.owner_date,
  steps_decimal: steps.value.number.decimal,
  body_fat_percent_bits: bodyFat.value.number.bits,
};
const presentation = {
  format_directory: cfg.paths.format_folders.obsidian_bases,
  markdown_format_directory: cfg.paths.format_folders.markdown,
  bases_suffix: cfg.paths.bases_suffix,
  locale: cfg.locale,
  include_platform_extensions: cfg.include_platform_extensions,
  frontmatter: cfg.frontmatter,
  custom_frontmatter: cfg.custom_frontmatter,
  placeholder_frontmatter: cfg.placeholder_frontmatter,
  disabled_frontmatter_keys: cfg.disabled_frontmatter_keys,
  archive_diagnostics: day.archive_diagnostics,
  bases_frontmatter_fields: day.bases_frontmatter_fields,
  bases_frontmatter_blocks: day.bases_frontmatter_blocks,
  native_details: day.native_details ?? null,
  extensions: day.extensions,
  metrics: day.metrics.map(({ output_key, frontmatter_key, display_value, unit, ordinal }) =>
    ({ output_key, frontmatter_key, display_value, unit, ordinal })),
};
const request = { ...common, schema: 'healthmd.apple_v7_historical_daily_bases_comparison', bases_presentation: presentation };
const bytes = value => Buffer.from(JSON.stringify(value));
const basisOracle = original.items.find(artifact => artifact.relative_path === 'Health/Bases/2026-07-25.md');
const { content_base64, ...basis } = basisOracle;
const basisBytes = Buffer.from(content_base64, 'base64');

function failure(code) {
  return error => {
    assert.ok(error instanceof AppleV7HistoricalJsonPlanFailure);
    assert.equal(error.message, code);
    assert.equal(error.code, code);
    return true;
  };
}

test('the v7 Bases singleton preserves native frontmatter and artifact authority', async () => {
  const basisPlan = await planAppleV7HistoricalBases(bytes(request), hash);
  assert.deepEqual(basisPlan.plan, { ...original, items: [basis], total_byte_count: 488 });
  assert.deepEqual(Buffer.from(basisPlan.artifactBytes), basisBytes);
  assert.equal(basis.sha256, '1a76bcf122cae3b92d65e5af759db1ac67d14b8ac9b6f6c3c20f53b7199310e4');
  assert.equal(basis.artifact_id, '32f88a7332cff4d0d538e4352f7b804b7a8c0a57d3146c2656dda4457d2cb4c2');
  assert.equal(basis.write_mode, 'overwrite');
  assert.ok(basisBytes.toString().includes('\nnotes: \n'));
  assert.ok(basisBytes.toString().endsWith('\n---\n'));
});

test('rejects different pins, destination grammar and extra native Bases content before hashing', async () => {
  let calls = 0;
  const shouldNotHash = async () => { calls++; return '0'.repeat(64); };
  for (const delta of [
    { profile: 'apple_health_data_v8' }, { profile: 'apple_health_data_v11' }, { registry_version: 2 },
    { registry_sha256: '0'.repeat(64) }, { render_profile_revision: 2 }, { owner_date: '2026-07-26' },
    { requested_write_mode: 'append' }, { steps_decimal: '1235' }, { body_fat_percent_bits: '4034800000000001' },
    { base_directory: '../Health' }, { filename_template: '{weekday}' }, { engine: 'rust' }, { pin: {} },
  ]) {
    await assert.rejects(planAppleV7HistoricalBases(bytes({ ...request, ...delta }), shouldNotHash), failure('invalid_request'));
  }
  for (const delta of [
    { format_directory: 'Markdown' }, { markdown_format_directory: 'Bases' }, { bases_suffix: '' },
    { bases_frontmatter_fields: [{ key: 'extra', value: '1', ordinal: 0 }] },
    { bases_frontmatter_blocks: [{ key: 'lines', lines: ['  - data'], ordinal: 0 }] },
    { native_details: {} }, { archive_diagnostics: {} }, { include_platform_extensions: true },
    { extensions: [{}] }, { custom_frontmatter: { fixture: true } },
    { placeholder_frontmatter: [] }, { disabled_frontmatter_keys: ['steps'] },
    { frontmatter: { ...cfg.frontmatter, include_type: false } }, { metrics: [...presentation.metrics].reverse() },
  ]) {
    await assert.rejects(planAppleV7HistoricalBases(
      bytes({ ...request, bases_presentation: { ...presentation, ...delta } }), shouldNotHash,
    ), failure('invalid_request'));
  }
  const duplicate = Buffer.from(bytes(request).toString().replace('"fixture":"true"', '"fixture":"true","fixture":"true"'));
  await assert.rejects(planAppleV7HistoricalBases(duplicate, shouldNotHash), failure('invalid_request'));
  await assert.rejects(planAppleV7HistoricalBases(Buffer.from([0xff]), shouldNotHash), failure('invalid_request'));
  await assert.rejects(planAppleV7HistoricalBases(Buffer.alloc(2049), shouldNotHash), failure('request_too_large'));
  assert.equal(calls, 0);
});

test('a malformed digest at either native exchange produces no plan and permits a later call', async () => {
  for (const corruptAt of [1, 2]) {
    let count = 0;
    await assert.rejects(planAppleV7HistoricalBases(bytes(request), chunks =>
      ++count === corruptAt ? Promise.resolve('A'.repeat(64)) : hash(chunks)), failure('hash_unavailable'));
    assert.equal(count, corruptAt);
  }
  const recovered = await planAppleV7HistoricalBases(bytes(request), hash);
  assert.deepEqual(Buffer.from(recovered.artifactBytes), basisBytes);
});

const csvRequest = {
  ...common,
  schema: 'healthmd.apple_v7_historical_daily_csv_comparison',
  csv_presentation: {
    format_directory: cfg.paths.format_folders.csv,
    locale: cfg.locale,
    include_platform_extensions: cfg.include_platform_extensions,
    extensions: day.extensions,
    native_details: day.native_details ?? null,
    csv_rows: day.profile_documents?.csv_rows ?? null,
    metrics: day.metrics.map(metric => [
      metric.category_label, metric.label, metric.display_value, metric.unit, metric.timestamp ?? '',
    ]),
  },
};
const mixedRequest = {
  ...common,
  schema: 'healthmd.apple_v7_historical_daily_json_markdown_comparison',
  markdown_presentation: {
    format_directory: cfg.paths.format_folders.markdown,
    locale: cfg.locale,
    include_metadata: cfg.include_metadata,
    group_by_category: cfg.group_by_category,
    include_platform_extensions: cfg.include_platform_extensions,
    frontmatter: cfg.frontmatter,
    markdown: cfg.markdown,
    custom_frontmatter: cfg.custom_frontmatter,
    placeholder_frontmatter: cfg.placeholder_frontmatter,
    disabled_frontmatter_keys: cfg.disabled_frontmatter_keys,
    title: day.title,
    archive_diagnostics: day.archive_diagnostics,
    markdown_body: day.profile_documents?.markdown_body ?? null,
    daily_note: day.daily_note,
    extensions: day.extensions,
    individual_entries: day.individual_entries,
    metrics: day.metrics.map(({ json_path, public_value, ...metric }) => metric),
  },
};

const capturedRequests = {
  csv: JSON.stringify(csvRequest),
  json_markdown: JSON.stringify(mixedRequest),
  bases: JSON.stringify(request),
};

test('the combined private comparison reproduces all four archived artifacts in native order', async () => {
  const offers = [];
  const capture = async chunks => {
    const merged = Buffer.concat(chunks);
    const digest = sha(merged);
    offers.push({ bytes: merged.length, digest });
    return digest;
  };
  const { plan, artifactBytes: bodies } = await planAppleV7HistoricalFourFormats(bytes(capturedRequests), capture);
  const wireItems = plan.items.map(({ byte_count, sha256, ...identity }, index) => ({
    ...identity, content_base64: Buffer.from(bodies[index]).toString('base64'), byte_count, sha256,
  }));
  assert.deepEqual(wireItems, original.items);
  assert.deepEqual(bodies.map(body => body.length), [452, 452, 604, 488]);
  const total = plan.total_byte_count;
  assert.equal(total, original.total_byte_count);
  assert.equal(total, 1996);
  assert.deepEqual(offers.map(offer => offer.bytes), [452, 285, 452, 280, 604, 299, 488, 291]);
  assert.deepEqual(offers.map(offer => offer.digest), original.items.flatMap(item => [item.sha256, item.artifact_id]));
  const wire = bytes({ ...plan, items: wireItems });
  assert.equal(wire.length, 4123);
  assert.equal(sha(wire), '5e7ff702f25902dde61bd84139d07642535ce6e0780e7aa135d3a7fde138c617');
});

test('combined syntax, pinned identity and cross-capture mismatches open zero native SHA requests', async () => {
  const inner = delta => bytes({ ...request, ...delta }).toString();
  const candidates = [
    bytes({ ...capturedRequests, bases: inner({ request_id: 'crossed-request' }) }),
    bytes({ ...capturedRequests, bases: inner({ session_id: 'crossed-session' }) }),
    bytes({ ...capturedRequests, bases: inner({ steps_decimal: '1235' }) }),
    bytes({ ...capturedRequests, bases: inner({ registry_version: 2 }) }),
    bytes({ ...capturedRequests, bases: [] }),
    bytes({ ...capturedRequests, unrelated: '' }),
    Buffer.from('{"csv":"duplicate",' + bytes(capturedRequests).toString().slice(1)),
    Buffer.from([0xff]),
  ];
  let calls = 0;
  const unexpected = async () => { calls++; return '0'.repeat(64); };
  for (const invalid of candidates) {
    await assert.rejects(planAppleV7HistoricalFourFormats(invalid, unexpected), failure('invalid_request'));
  }
  await assert.rejects(planAppleV7HistoricalFourFormats(Buffer.alloc(6_145), unexpected), failure('request_too_large'));
  assert.equal(calls, 0);
});

test('a late rendering or hash failure returns no partial plan and preserves a clean retry', async () => {
  const wrongBases = JSON.stringify({ ...request, bases_presentation: { ...presentation, bases_suffix: '' } });
  let offers = 0;
  await assert.rejects(planAppleV7HistoricalFourFormats(bytes({ ...capturedRequests, bases: wrongBases }), chunks => {
    offers++;
    return hash(chunks);
  }), failure('invalid_request'));
  assert.equal(offers, 6, 'Only private native SHA offers for already validated formats are possible.');
  for (const corruptAt of [1, 4, 8]) {
    offers = 0;
    await assert.rejects(planAppleV7HistoricalFourFormats(bytes(capturedRequests), chunks =>
      ++offers === corruptAt ? Promise.resolve('f'.repeat(64) + '\n') : hash(chunks)), failure('hash_unavailable'));
    assert.equal(offers, corruptAt);
  }
  const retry = await planAppleV7HistoricalFourFormats(bytes(capturedRequests), hash);
  assert.deepEqual(retry.plan.items.map(item => item.artifact_id), original.items.map(item => item.artifact_id));
});
