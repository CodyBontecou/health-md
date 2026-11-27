import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const bundle = readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8');
const context = createContext({ Uint8Array, ArrayBuffer, DataView }, { codeGeneration: { strings: false, wasm: false } });
runInContext(bundle, context);
const control = '{"version":1,"op":"planWakeDateV6SummaryFormats"}';
const configuredControl = '{"version":1,"op":"planWakeDateV6ConfiguredFormats"}';
const stageTemplate = '{"version":1,"op":"stageWakeDateV6MarkdownTemplate"}';
const dispose = '{"version":1,"op":"disposeSession"}';
const legacy = JSON.parse(readFileSync(new URL('./fixtures/android-v6-wake-date-preview-json-oracle-v1.json', import.meta.url)));
const digest = value => createHash('sha256').update(value).digest('hex');

function readOracle(name, pin, kind = 'format') {
  const raw = readFileSync(new URL(`./fixtures/android-v6-wake-date-preview-${name}-oracle-v1.json`, import.meta.url));
  assert.equal(digest(raw), pin);
  const oracle = JSON.parse(raw);
  assert.equal(oracle.schema, `healthmd.android_v6_wake_date_preview_${kind}_oracle`);
  assert.equal(oracle.schema_version, 1);
  if (kind === 'metadata') assert.equal(oracle.include_metadata, true);
  return oracle.cases;
}

const main = readOracle('format', '36392ed2006a2137f44adc99cf5d54fff16ffc72c0f7ffc52d3143f40eccfefc');
const edge = readOracle('format-edge', '56d239732250ce57c7e1dc4f028bacb5b00bca2724c3addb0fbcb5c7c6858daa');
const metadata = readOracle('metadata', '9868a6c9a09cf4addbe19ba8dd0eb73d9e8b2d263f88b2608217fd2b7db55426', 'metadata');
const zones = readOracle('timezone', '0afc5e339cc729f943c16fc6d3693bd3dbcfeb7ae11f314fe97a8a513650b73f', 'timezone');
const richSleep = readOracle('rich-sleep', 'a28998f8a376e6eb37dbd7a507f3fa74496d0aa7ad998bdd6923b0dc2adf0d3d', 'rich_sleep');
const layouts = readOracle('configured-layout', 'fcc99534de4ef5bdea3d77964c264863a13c12d8bcc207711b12f1d8369b3575', 'configured_layout');
const frontmatter = readOracle('configured-frontmatter', 'ff46f65737344de15ec341760dc961c8a6aef3f3e4a8e9a453c5b6c6eb4f773a', 'configured_frontmatter');
const templates = readOracle('custom-markdown', '8aa6619e7dc3a8f98a6a338d9278ab7f91a71b1347cc10d283bd724b1c5375d9', 'custom_markdown');
const boundaryBytes = readFileSync(new URL('./fixtures/android-v6-wake-date-preview-custom-markdown-boundary-oracle-v1.json', import.meta.url));
assert.equal(digest(boundaryBytes), '0b8e9fd89c67876235cad63e6f040a4aaae3d4fb275aba1445ae7251e71ba935');
const templateBoundary = JSON.parse(boundaryBytes);
assert.equal(templateBoundary.schema, 'healthmd.android_v6_wake_date_preview_custom_markdown_boundary_oracle');
const input = (sample, formats) => ({
  ...legacy.typed_request, schema: 'healthmd.android_v6_wake_date_summary_format_preview', interface_version: 3,
  request_id: sample.request_id, session_id: sample.session_id, owner_date: sample.owner_date,
  ...(sample.accepted_facts ?? sample.source_facts),
  formats: formats ?? sample.selected_formats.map(format => format.toLowerCase()),
});
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64');

function richSleepInput(sample) {
  const request = input(sample);
  const facts = sample.capture_facts;
  for (const key of ['total_sleep', 'light_sleep', 'deep_sleep', 'rem_sleep', 'awake', 'in_bed']) {
    delete request[key + '_seconds'];
    request[key + '_nanoseconds'] = facts[key + '_elapsed_nanoseconds'] || null;
  }
  function clock(key, source) {
    if (!facts[key + '_local']) return null;
    const [hours, minutes] = facts[key + '_local'].split('T')[1].split(':').map(Number);
    return { local_minute: hours * 60 + minutes, instant: facts[source].utc_iso, display: facts[key + '_display'] };
  }
  return { ...request, interface_version: 6, calendar_timezone: sample.calendar_timezone,
    include_metadata: sample.include_metadata, steps: facts.steps ?? null,
    bedtime: clock('bedtime', 'source_start'), wake_time: clock('wake', 'source_end') };
}

function configuredInput(sample) {
  const request = input(sample);
  for (const key of ['total_sleep', 'light_sleep', 'deep_sleep', 'rem_sleep', 'awake', 'in_bed']) {
    const seconds = request[key + '_seconds'];
    delete request[key + '_seconds'];
    request[key + '_nanoseconds'] = seconds === null ? null : seconds * 1_000_000_000;
  }
  const config = sample.output_configuration;
  return { ...request, interface_version: 7, calendar_timezone: sample.calendar_timezone,
    include_metadata: sample.include_metadata, bedtime: null, wake_time: null,
    layout: { directory: config.resolved_directory, basename: config.resolved_basename,
      group_by_category: config.group_by_category, include_summary: config.markdown_include_summary,
      section_header_level: config.markdown_section_header_level, bullet: config.markdown_bullet,
      use_emoji: config.markdown_use_emoji } };
}

function frontmatterInput(sample) {
  const request = richSleepInput(sample);
  const saved = sample.frontmatter_configuration;
  const capture = JSON.parse(sample.render_configuration_utf8);
  const metricKeys = Object.fromEntries(Object.entries(saved.resolved_metric_keys).map(([key, output]) =>
    [key, capture.disabled_frontmatter_keys.includes(output) ? null : output]));
  return { ...request, interface_version: 8, layout: configuredInput(layouts[0]).layout,
    frontmatter: { date_key: saved.include_date ? saved.date_key : null, type_key: saved.include_type ? saved.type_key : null,
      type_value: saved.type_value, custom: saved.custom_fields,
      placeholders: capture.placeholder_frontmatter, metric_keys: metricKeys } };
}

function templateInput(sample) {
  const request = frontmatterInput(sample);
  const config = sample.markdown_configuration;
  request.layout = { ...request.layout, basename: sample.owner_date, group_by_category: config.group_by_category,
    include_summary: config.include_summary, section_header_level: config.section_header_level,
    use_emoji: config.use_emoji, bullet: config.bullet };
  const bytes = Buffer.from(config.template, 'utf8');
  assert.equal(bytes.length, config.template_utf8_bytes);
  if (request.formats.includes('markdown')) {
    Object.assign(request, { interface_version: 9, markdown_template_bytes: bytes.length,
      markdown_template_sha256: digest(bytes) });
  }
  return { request, bytes };
}

async function run(request, verify, operation = control) {
  const host = createShadowTestPorts();
  try {
    const client = context.HealthMdDailyShadowHost.createControl(host.ports);
    const result = JSON.parse(await client.execute(operation, encode(request)));
    verify(result);
    assert.equal(await client.execute(dispose, ''), '{"ok":true,"result":null}');
  } finally {
    await host.dispose();
  }
}

function assertPlanEquals(result, expected, id) {
  assert.equal(result.ok, true, id);
  const { plan, chunksBase64 } = result.result;
  assert.equal(chunksBase64.length, plan.items.length);
  const items = plan.items.map(({ byte_count, sha256, ...item }, index) => {
    const content_base64 = chunksBase64[index];
    const bytes = Buffer.from(content_base64, 'base64');
    assert.equal(bytes.toString('base64'), content_base64);
    assert.equal(bytes.length, byte_count);
    assert.equal(digest(bytes), sha256);
    return { ...item, content_base64, byte_count, sha256 };
  });
  assert.equal(JSON.stringify({ ...plan, items }), expected, id);
}

async function assertNativePlans(samples, includeMetadata, exactSleep = false, configured = false) {
  for (const sample of samples) {
    const request = configured ? configuredInput(sample) : exactSleep ? richSleepInput(sample) : input(sample);
    if (!configured && !exactSleep && sample.calendar_timezone) {
      Object.assign(request, { interface_version: 5, calendar_timezone: sample.calendar_timezone,
        include_metadata: sample.include_metadata });
    } else if (includeMetadata) {
      Object.assign(request, { interface_version: 4, include_metadata: true });
    }
    await run(request, result => {
      if (sample.public_plan_utf8 === null) {
        assert.equal(sample.preview_day_omitted, true);
        assert.equal(result.error.code, 'host_sequence_invalid');
        return;
      }
      const expected = exactSleep ? sample.rust_aggregate_plan_utf8 : sample.public_plan_utf8;
      assertPlanEquals(result, expected, sample.id);
    }, configured ? configuredControl : control);
  }
}

test('all 15 format selections and the numeric edges reproduce the native plan bytes', async () => {
  assert.equal(main.length, 36);
  assert.equal(edge.length, 1);
  await assertNativePlans([...main, ...edge], false);
});

test('metadata-enabled selections reproduce the exact native plan and frontmatter bytes', async () => {
  assert.equal(metadata.length, 37);
  await assertNativePlans(metadata, true);
});

test('named timezone plans match native bytes for both metadata flags and retain the native owner date', async () => {
  assert.equal(zones.length, 36);
  assert.equal(new Set(zones.map(sample => sample.calendar_timezone)).size, 6);
  assert(zones.every(sample => typeof sample.include_metadata === 'boolean'));
  await assertNativePlans(zones, false);
});

test('exact rich sleep clocks and fractional durations reproduce precomposition Rust bytes', async () => {
  assert.equal(richSleep.length, 9);
  assert.deepEqual([...new Set(richSleep.map(sample => sample.detail_mode))], ['summary', 'sessions', 'detailed']);
  await assertNativePlans(richSleep, false, true);
});

test('exact rich sleep parsing refuses conflicting clocks and unbounded nanoseconds', async () => {
  const request = richSleepInput(richSleep[0]);
  for (const bad of [
    { bedtime: { ...request.bedtime, display: '07:00' } },
    { bedtime: { ...request.bedtime, instant: '2026-11-01T02:00:00.123000Z' } },
    { wake_time: { ...request.wake_time, local_minute: 1440 } },
    { wake_time: { ...request.wake_time, timezone: 'UTC' } },
    { wake_time: { ...request.wake_time, instant: '2026-11-01T07:00:00-05:00' } },
    { total_sleep_nanoseconds: 172800000000001 },
  ]) {
    await run({ ...request, ...bad }, result => assert.equal(result.error.code, 'host_sequence_invalid'));
  }
});

test('resolved layout paths and standard Markdown options reproduce exact native plans', async () => {
  assert.equal(layouts.length, 17);
  assert.equal(layouts.reduce((count, row) => count + row.preview_files.length, 0), 59);
  await assertNativePlans(layouts, false, false, true);
});

test('configured operation bounds its paths and keeps older operation frames closed', async () => {
  const request = configuredInput(layouts[0]);
  await run(request, result => assert.equal(result.error.code, 'host_sequence_invalid'));
  await run(input(main[0]), result => assert.equal(result.error.code, 'host_sequence_invalid'), configuredControl);
  for (const patch of [
    { directory: '../escape' }, { directory: 'C:/absolute' }, { directory: '/absolute' },
    { directory: 'a//b' }, { directory: 'x{unresolved}' }, { basename: 'bad/name' },
    { directory: 'é'.repeat(2048) }, { bullet: '>', section_header_level: 7 },
  ]) {
    await run({ ...request, layout: { ...request.layout, ...patch } },
      result => assert.equal(result.error.code, 'host_sequence_invalid'), configuredControl);
  }
  const directory = '"'.repeat(4080);
  await run({ ...request, layout: { ...request.layout, directory, basename: 'daily' } }, result => {
    assert.equal(result.ok, true);
    assert.equal(result.result.plan.items[1].relative_path, directory + '/daily-bases.md');
  }, configuredControl);
});

test('configured layout retains exact rich clocks and durations', async () => {
  const sample = richSleep.find(row => row.id === 'detailed-true');
  const layout = { ...configuredInput(layouts[0]).layout, directory: 'Nuit/2026', basename: 'Résumé',
    group_by_category: false, include_summary: false, bullet: '+' };
  const request = { ...richSleepInput(sample), interface_version: 7, layout };
  await run(request, result => {
    assert.equal(result.ok, true);
    const { plan, chunksBase64 } = result.result;
    const old = JSON.parse(sample.rust_aggregate_plan_utf8);
    assert.deepEqual(plan.items.map(item => item.relative_path), ['Nuit/2026/Résumé.md',
      'Nuit/2026/Résumé-bases.md', 'Nuit/2026/Résumé.json', 'Nuit/2026/Résumé.csv']);
    assert.deepEqual(chunksBase64.slice(1), old.items.slice(1).map(item => item.content_base64));
    const markdown = Buffer.from(chunksBase64[0], 'base64').toString();
    assert(markdown.includes('## Metrics\n+ **Total Sleep:** 10.00 hours\n+ **Bedtime:** 22:00 time'));
    assert(!markdown.includes('metrics recorded.'));
  }, configuredControl);
});

test('configured frontmatter reproduces exact native scalar and rich aggregate artifacts', async () => {
  assert.equal(frontmatter.length, 17);
  for (const sample of frontmatter) {
    const frame = frontmatterInput(sample);
    frame.layout.basename = sample.owner_date;
    await run(frame, result => assertPlanEquals(result, sample.rust_aggregate_plan_utf8, sample.id), configuredControl);
  }
});

test('configured frontmatter checks reserved keys, duplicate emitted metrics and artifact bounds', async () => {
  const request = frontmatterInput(frontmatter.find(sample => sample.id === 'baseline-true'));
  const config = request.frontmatter;
  for (const changed of [
    { custom: { schema_profile: 'reserved' } },
    { placeholders: ['same', 'same'] },
    { date_key: 'time_context' },
    { metric_keys: { ...config.metric_keys, steps: 'schema_profile' } },
    { metric_keys: { ...config.metric_keys, steps: 'sleep_total_hours' } },
  ]) {
    await run({ ...request, frontmatter: { ...config, ...changed } },
      result => assert.equal(result.error.code, 'host_sequence_invalid'), configuredControl);
  }
  await run({ ...request, frontmatter: { ...config, custom: { oversized: 'a'.repeat(16384) } } },
    result => assert.equal(result.error.code, 'host_limit_exceeded'), configuredControl);
});

test('reserved metric aliases are checked only when the day emits the metric', async () => {
  const sample = frontmatter.find(row => row.id === 'baseline-true');
  const frame = frontmatterInput(sample);
  frame.layout.basename = sample.owner_date;
  frame.frontmatter.metric_keys.sleep_bedtime = 'schema_profile';
  await run(frame, result => assertPlanEquals(result, sample.rust_aggregate_plan_utf8, sample.id), configuredControl);
});

test('custom Markdown matches native nesting, literals, and raw artifacts up to the native template limit', async () => {
  assert.equal(templates.length, 9);
  assert.equal(templates.reduce((sum, row) => sum + row.preview_files.length, 0), 32);
  for (const sample of [...templates, templateBoundary.exact_control]) {
    const { request, bytes } = templateInput(sample);
    if (request.interface_version !== 9) {
      await run(request, result => assertPlanEquals(result, sample.rust_aggregate_plan_utf8, sample.id), configuredControl);
      continue;
    }
    const host = createShadowTestPorts();
    try {
      const client = context.HealthMdDailyShadowHost.createControl(host.ports);
      assert.equal(await client.execute(stageTemplate, bytes.toString('base64')), '{"ok":true,"result":null}');
      const answer = JSON.parse(await client.execute(configuredControl, encode(request)));
      assert.equal(answer.ok, true, `${sample.id}: ${answer.error?.code ?? 'success'}`);
      const { plan } = answer.result;
      const chunksBase64 = [];
      for (const [index, item] of plan.items.entries()) {
        const parts = [];
        for (let offset = 0; offset < item.byte_count;) {
          const maximumBytes = Math.min(item.byte_count - offset, 65536);
          const command = JSON.stringify({ version: 1, op: 'readArtifact', index, offsetDecimal: String(offset), maximumBytes });
          const response = JSON.parse(await client.execute(command, ''));
          assert.equal(response.ok, true);
          assert.equal(response.result.offsetDecimal, String(offset));
          const part = Buffer.from(response.result.chunkBase64, 'base64');
          assert.equal(part.length, maximumBytes);
          parts.push(part);
          offset += part.length;
        }
        if (sample.id === 'utf8-64k-exact') assert.equal(parts.length, 2);
        chunksBase64.push(Buffer.concat(parts).toString('base64'));
      }
      assertPlanEquals({ ok: true, result: { plan, chunksBase64 } }, sample.rust_aggregate_plan_utf8, sample.id);
      assert.equal(await client.execute(dispose, ''), '{"ok":true,"result":null}');
    } finally {
      await host.dispose();
    }
  }
});

test('custom template staging refuses crossed frames, bad UTF-8 and oversized input', async () => {
  const sample = templates[0];
  const { request, bytes } = templateInput(sample);
  await run(request, result => assert.equal(result.error.code, 'host_sequence_invalid'), configuredControl);
  const cases = [
    [bytes, { ...request, markdown_template_sha256: '0'.repeat(64) }, 'host_sequence_invalid'],
    [bytes, { ...request, markdown_template_bytes: bytes.length + 1 }, 'host_sequence_invalid'],
    [Buffer.from([0x80]), { ...request, markdown_template_bytes: 1,
      markdown_template_sha256: digest(Buffer.from([0x80])) }, 'host_sequence_invalid'],
    [Buffer.from('{{#sleep}}open'), { ...request, markdown_template_bytes: 14,
      markdown_template_sha256: digest(Buffer.from('{{#sleep}}open')) }, 'host_sequence_invalid'],
  ];
  for (const [staged, typed, code] of cases) {
    const host = createShadowTestPorts();
    try {
      const client = context.HealthMdDailyShadowHost.createControl(host.ports);
      assert.equal(JSON.parse(await client.execute(stageTemplate, staged.toString('base64'))).ok, true);
      assert.equal(JSON.parse(await client.execute(stageTemplate, staged.toString('base64'))).error.code, 'host_sequence_invalid');
      assert.equal(JSON.parse(await client.execute(configuredControl, encode(typed))).error.code, code);
      assert.equal(await client.execute(dispose, ''), '{"ok":true,"result":null}');
    } finally {
      await host.dispose();
    }
  }
  const host = createShadowTestPorts();
  try {
    const client = context.HealthMdDailyShadowHost.createControl(host.ports);
    const above = Buffer.from(templateBoundary.above_control.markdown_configuration.template);
    assert.equal(above.length, 65537);
    assert.equal(JSON.parse(await client.execute(stageTemplate, above.toString('base64'))).error.code, 'host_limit_exceeded');
  } finally {
    await host.dispose();
  }
});

test('the format host refuses an empty, crossed, unknown, or reordered selection', async () => {
  for (const formats of [[], ['json', 'json'], ['pdf'], ['csv', 'json'], 'json']) {
    await run(input(main[0], formats), result => assert.equal(result.error.code, 'host_sequence_invalid'));
  }
  await run({ ...input(main[0]), interface_version: 2 },
    result => assert.equal(result.error.code, 'host_sequence_invalid'));
});

test('the format host binds the metadata flag to a closed versioned request', async () => {
  const retained = input(main[0]);
  for (const request of [
    { ...retained, include_metadata: true },
    { ...retained, interface_version: 4 },
    { ...retained, interface_version: 4, include_metadata: false },
    { ...retained, interface_version: 4, include_metadata: 'true' },
  ]) {
    await run(request, result => assert.equal(result.error.code, 'host_sequence_invalid'));
  }
});

test('the format host accepts exact named zones and refuses offsets, invalid aliases, and crossed legacy frames', async () => {
  const request = { ...input(main[0]), interface_version: 5, include_metadata: false };
  for (const calendar_timezone of ['Z', '+05:45', 'UTC+05:45', 'GMT+05:45', 'UTC+0545', 'utc',
    'America/new_york', 'Mars/Olympus', 'UTC\nextra:value', 'Europe/London,UTC']) {
    await run({ ...request, calendar_timezone }, result => assert.equal(result.error.code, 'host_sequence_invalid'));
  }
  await run({ ...input(main[0]), calendar_timezone: 'Asia/Kathmandu' },
    result => assert.equal(result.error.code, 'host_sequence_invalid'));
  await run({ ...request, calendar_timezone: 'Asia/Kathmandu', include_metadata: undefined },
    result => assert.equal(result.error.code, 'host_sequence_invalid'));
  await run({ ...request, calendar_timezone: 'Etc/GMT+5' }, result => assert.equal(result.ok, true));
});
