import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { planAppleV7HistoricalJsonMarkdown } from '../dist/operations/apple-v7-historical-json-markdown-plan.js';
import {
  AppleV7HistoricalJsonPlanFailure,
  planAppleV7HistoricalJson,
} from '../dist/operations/apple-v7-historical-json-plan.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeSha = async chunks => sha(Buffer.concat(chunks));
const frozen = readFileSync(new URL('../../contracts/render-input/v1/fixtures/historical-pre-v8-c77024b.json', import.meta.url));
assert.equal(sha(frozen), '59fee27e488f76da193d8013fba4ff82d76887fe12df45439ea7de286feb4bc3');
const archived = JSON.parse(frozen).cases.find(item => item.id === 'apple-health-data-v7');
const { configuration: cfg, semantic_result: semantic, expected_plan: plan } = archived;
const [owner] = semantic.days;
const [day] = archived.batches[0].days;
const [steps, bodyFat] = owner.values;
assert.equal(owner.owner_date, day.owner_date);
assert.deepEqual([steps.output_key, steps.value.number.representation, steps.value.unit.id],
  ['steps', 'unsigned_integer', 'count']);
assert.deepEqual([bodyFat.output_key, bodyFat.value.number.representation, bodyFat.value.unit.id],
  ['body_fat_percent', 'binary64', 'percent_0_100']);

const jsonRequest = {
  schema: 'healthmd.apple_v7_historical_daily_json_comparison',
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
};
const request = {
  ...jsonRequest,
  schema: 'healthmd.apple_v7_historical_daily_json_markdown_comparison',
  markdown_presentation: presentation,
};
const req = (delta = {}) => Buffer.from(JSON.stringify({ ...request, ...delta }));

function failure(code) {
  return error => {
    assert.ok(error instanceof AppleV7HistoricalJsonPlanFailure);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  };
}

test('the mixed v7 comparison preserves both actual native artifacts and original ordering', async () => {
  const selected = plan.items.filter(item => item.media_type === 'application/json' ||
    item.write_mode === 'markdown_merge');
  const expectedBytes = selected.map(item => Buffer.from(item.content_base64, 'base64'));
  const descriptors = selected.map(({ content_base64, ...item }) => item);
  const actual = await planAppleV7HistoricalJsonMarkdown(req(), nativeSha);
  assert.deepEqual(actual.artifactBytes.map(value => Buffer.from(value)), expectedBytes);
  assert.deepEqual(expectedBytes.map(bytes => bytes.length), [452, 604]);
  assert.deepEqual(actual.plan, { ...plan, items: descriptors, total_byte_count: 1056 });
  assert.equal(actual.plan.items[1].artifact_id, 'c53220473bb84fd36ec4486a1817e620a373d631aadb5938c7f751ee41b4c42c');
  assert.equal(actual.plan.items[1].sha256, '61bde11544896b760e2b21420c61405892b5639ce92a95b9ffce0369433494d6');

  const retained = await planAppleV7HistoricalJson(Buffer.from(JSON.stringify(jsonRequest)), nativeSha);
  assert.deepEqual(retained.plan, { ...actual.plan, items: [actual.plan.items[0]], total_byte_count: 452 });
  assert.deepEqual(retained.artifactBytes, actual.artifactBytes[0]);
  await assert.rejects(planAppleV7HistoricalJson(req(), nativeSha), failure('invalid_request'));
});

test('embedded native presentation and donor scope refuse changes before hashing', async () => {
  let hashes = 0;
  const shouldNotHash = async () => { hashes++; return 'f'.repeat(64); };
  const metric = presentation.metrics[0];
  const refusedPresentation = [
    { format_directory: '..' }, { include_metadata: false }, { group_by_category: false },
    { include_platform_extensions: true }, { locale: 'de' }, { title: '2026-07-25\n# unsafe' },
    { frontmatter: { ...presentation.frontmatter, date_key: 'other' } },
    { custom_frontmatter: { fixture: false } }, { placeholder_frontmatter: [] },
    { disabled_frontmatter_keys: ['steps'] }, { markdown_body: '# existing' },
    { archive_diagnostics: { raw_capture_status: 'captured' } }, { daily_note: { note: 'prior' } },
    { extensions: [{ document: 'old' }] }, { individual_entries: [{ item: 'other' }] },
    { markdown: { ...presentation.markdown, use_emoji: true } },
    { markdown: { ...presentation.markdown, custom_template: '{{summary}}' } },
    { metrics: [{ ...metric, display_value: '1234.0' }, presentation.metrics[1]] },
    { metrics: [{ ...metric, label: 'steps' }, presentation.metrics[1]] },
    { metrics: [...presentation.metrics].reverse() },
  ];
  for (const delta of refusedPresentation) {
    await assert.rejects(planAppleV7HistoricalJsonMarkdown(req({
      markdown_presentation: { ...presentation, ...delta },
    }), shouldNotHash), failure('invalid_request'));
  }
  for (const delta of [
    { schema: jsonRequest.schema }, { owner_date: '2026-07-26' }, { steps_decimal: '1235' },
    { body_fat_percent_bits: '4034800000000001' }, { requested_write_mode: 'overwrite' },
    { calendar_timezone: 'UTC' }, { engine: 'rust' }, { pin: { engine: 'rust' } },
    { markdown_presentation: undefined },
  ]) {
    await assert.rejects(planAppleV7HistoricalJsonMarkdown(req(delta), shouldNotHash), failure('invalid_request'));
  }
  const duplicate = Buffer.from(req().toString().replace('"title":', '"title":"2026-07-25","title":'));
  await assert.rejects(planAppleV7HistoricalJsonMarkdown(duplicate, shouldNotHash), failure('invalid_request'));
  await assert.rejects(planAppleV7HistoricalJsonMarkdown(Buffer.alloc(2049), shouldNotHash), failure('request_too_large'));
  assert.equal(hashes, 0);
});

test('both identity preimages bind their own mode and bytes before any plan can return', async () => {
  const observed = [];
  const requestId = 'v7-mixed-é';
  const actual = await planAppleV7HistoricalJsonMarkdown(req({request_id: requestId}), async chunks => {
    observed.push(Buffer.concat(chunks));
    return nativeSha(chunks);
  });
  assert.equal(observed.length, 4);
  for (const [index, item] of actual.plan.items.entries()) {
    const fields = [requestId, actual.plan.session_id, actual.plan.profile, item.relative_path,
      item.media_type, item.write_mode, item.sha256];
    const preimage = [Buffer.from('healthmd.artifact_id.v1\0')];
    for (const text of fields) {
      const bytes = Buffer.from(text);
      const length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(bytes.length));
      preimage.push(length, bytes);
    }
    assert.deepEqual(observed[index * 2], Buffer.from(actual.artifactBytes[index]));
    assert.deepEqual(observed[index * 2 + 1], Buffer.concat(preimage));
    assert.equal(sha(observed[index * 2 + 1]), item.artifact_id);
  }
  let calls = 0;
  await assert.rejects(planAppleV7HistoricalJsonMarkdown(req(), async chunks => ++calls < 4
    ? nativeSha(chunks) : 'a'.repeat(64) + '\n'), failure('hash_unavailable'));
  assert.equal(calls, 4);
});
