import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => readFileSync(new URL(path, import.meta.url));
const glue = read('../../../apps/android/typescript-host/src/main/js/daily-shadow-native-glue.js');
const accept = 'acceptBoundV5RichPairPart';
const finish = 'planBoundV5RichPair';
const invalid = { ok: false, error: { stage: 'render', code: 'invalid_request', message: 'invalid_request' } };

function samples(name, sha256) {
  const fixture = read(`./fixtures/${name}.json`);
  assert.equal(digest(fixture), sha256);
  return Object.values(JSON.parse(fixture).cases);
}

const original = samples('android-v5-bound-rich-json-csv-native-v1',
  'dd438eaed3d5ef5d25cd5ef7481b0903e9c5e60174253642f840eb9aeb56a395');
const measured = samples('android-v5-native-sized-rich-json-csv-v1',
  'a2a8d641d66737e47982b6b400a0e4d29b94421417f09d15a7c6bf3966b2ed08');

function bundledHost(asset = 'v5-rich-pair-shadow-host.js', cancelAfterHashes) {
  let callable;
  let nextToken = 0;
  let completedHashes = 0;
  const hashes = new Map();
  const replies = new Map();
  const yields = [];
  runInNewContext(read(`../dist/${asset}`) + '\n' + glue, {
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'DailyShadowCallable');
      callable = factory();
    },
    nativeModuleProxy: { HealthMdDailyShadow: {
      async invoke(token, operation, json, encoded) {
        assert.ok(replies.has(token));
        const { handle } = JSON.parse(json);
        if (operation !== 'sha_update') assert.equal(encoded, '');
        if (operation === 'sha_create') {
          const id = String(completedHashes + 1);
          assert.equal(hashes.size, 0);
          hashes.set(id, createHash('sha256'));
          return JSON.stringify(id);
        }
        if (operation === 'tick') {
          yields.push(completedHashes);
          if (completedHashes === cancelAfterHashes) callable.cancel(token);
          return 'null';
        }
        const hash = hashes.get(handle);
        assert.ok(hash);
        switch (operation) {
          case 'sha_update': {
            const bytes = Buffer.from(encoded, 'base64');
            assert.equal(bytes.toString('base64'), encoded);
            assert.ok(bytes.length <= 65_536);
            hash.update(bytes);
            return 'null';
          }
          case 'sha_finish':
            hashes.delete(handle);
            completedHashes++;
            return JSON.stringify(hash.digest('hex'));
          case 'sha_discard':
            hashes.delete(handle);
            return 'null';
          default:
            assert.fail(`unexpected native operation ${operation}`);
        }
      },
      complete(token, string) {
        assert.ok(typeof string === 'string' && Buffer.byteLength(string) <= 98_304);
        const reply = replies.get(token);
        assert.ok(reply);
        replies.delete(token);
        reply(JSON.parse(string));
      },
    } },
  });
  assert.ok(callable);
  return {
    execute: (op, bytes = Buffer.alloc(0), fields = {}) => new Promise(resolve => {
      const token = String(++nextToken);
      replies.set(token, resolve);
      callable.execute(token, JSON.stringify({ version: 1, op, ...fields }), bytes.toString('base64'));
    }),
    trace: () => ({ completedHashes, yields, activeHashes: hashes.size }),
  };
}

function frames(sample) {
  const { renderConfiguration, renderBatch, semanticResult } = sample.frames_utf8;
  const config = Buffer.from(renderConfiguration);
  const batch = Buffer.from(renderBatch);
  const semantic = Buffer.from(semanticResult);
  const binding = Buffer.from(JSON.stringify({
    ...sample.binding,
    frameByteLength: { renderConfiguration: config.length, renderBatch: batch.length, semanticResult: semantic.length },
  }));
  const batchParts = batch.length <= 65_536 ? [batch] : [batch.subarray(0, 65_536), batch.subarray(65_536)];
  return [binding, config, ...batchParts, semantic];
}

async function upload(host, parts, operation = accept) {
  for (const [index, bytes] of parts.entries()) {
    assert.deepEqual(await host.execute(operation, bytes, { index }), { ok: true, result: { nextPart: index + 1 } });
  }
}

function jsonOnlyFrames(sample) {
  const { renderConfiguration, renderBatch, semanticResult } = sample.frames_utf8;
  const configuration = renderConfiguration.replace('"formats":["json","csv"]', '"formats":["json"]');
  const { csv_rows } = JSON.parse(renderBatch).days[0].profile_documents;
  assert.equal(csv_rows.length, 231);
  const batch = renderBatch.replace(`"csv_rows":${JSON.stringify(csv_rows)}`, '"csv_rows":null');
  assert.notEqual(configuration, renderConfiguration);
  assert.notEqual(batch, renderBatch);
  const frames_utf8 = { renderConfiguration: configuration, renderBatch: batch, semanticResult };
  const frameSha256 = Object.fromEntries(Object.entries(frames_utf8).map(([key, value]) => [key, digest(value)]));
  return frames({ frames_utf8, binding: { ...sample.binding, frameSha256 } });
}

test('the packaged singleton reproduces both native JSON items and refuses mixed measured frame lengths', async () => {
  const singletonAccept = 'acceptBoundV5RichJsonPart';
  const singletonFinish = 'planBoundV5RichJson';
  const layouts = [original[0], measured[0]];
  for (const sample of layouts) {
    const host = bundledHost('v5-rich-json-shadow-host.js');
    await upload(host, jsonOnlyFrames(sample), singletonAccept);
    const native = JSON.parse(sample.standalone_plan_utf8);
    const { content_base64, ...item } = native.items[0];
    assert.deepEqual(await host.execute(singletonFinish), {
      ok: true,
      result: { plan: { ...native, items: [item], total_byte_count: item.byte_count }, chunksBase64: [content_base64] },
    });
  }
  const host = bundledHost('v5-rich-json-shadow-host.js');
  const [first, second] = layouts.map(jsonOnlyFrames);
  await upload(host, first.slice(0, 4), singletonAccept);
  assert.deepEqual(await host.execute(singletonAccept, second[4], { index: 4 }), invalid);
  assert.deepEqual(await host.execute(singletonFinish), invalid);
  assert.deepEqual(host.trace(), { completedHashes: 0, yields: [], activeHashes: 0 });
});

function csvOnlyFrames(sample) {
  const { renderConfiguration, renderBatch, semanticResult } = sample.frames_utf8;
  const configuration = renderConfiguration.replace('"formats":["json","csv"]', '"formats":["csv"]');
  const { json_root } = JSON.parse(renderBatch).days[0].profile_documents;
  const batch = renderBatch.replace(`"json_root":${JSON.stringify(json_root)}`, '"json_root":null');
  assert.notEqual(configuration, renderConfiguration);
  assert.notEqual(batch, renderBatch);
  const frames_utf8 = { renderConfiguration: configuration, renderBatch: batch, semanticResult };
  const frameSha256 = Object.fromEntries(Object.entries(frames_utf8).map(([key, value]) => [key, digest(value)]));
  return frames({ frames_utf8, binding: { ...sample.binding, frameSha256 } });
}

test('the packaged CSV-only control accepts one batch chunk and returns only the exact native CSV item', async () => {
  const csvAccept = 'acceptBoundV5RichCsvPart';
  const csvFinish = 'planBoundV5RichCsv';
  const layouts = [original[0], measured[0]];
  for (const sample of layouts) {
    const host = bundledHost('v5-rich-csv-shadow-host.js');
    const parts = csvOnlyFrames(sample);
    assert.equal(parts.length, 4);
    await upload(host, parts.slice(0, 3), csvAccept);
    assert.deepEqual(await host.execute(csvFinish), invalid);
    assert.deepEqual(await host.execute(csvAccept, parts[3], { index: 3 }), { ok: true, result: { nextPart: 4 } });
    assert.deepEqual(await host.execute(csvAccept, parts[3], { index: 4 }), invalid);
    const native = JSON.parse(sample.standalone_plan_utf8);
    const { content_base64, ...item } = native.items[1];
    assert.deepEqual(await host.execute(csvFinish), {
      ok: true,
      result: { plan: { ...native, items: [item], total_byte_count: item.byte_count }, chunksBase64: [content_base64] },
    });
  }
  const host = bundledHost('v5-rich-csv-shadow-host.js');
  const [first, second] = layouts.map(csvOnlyFrames);
  await upload(host, first.slice(0, 3), csvAccept);
  assert.deepEqual(await host.execute(csvAccept, second[3], { index: 3 }), invalid);
  assert.deepEqual(await host.execute(csvFinish), invalid);
  assert.deepEqual(host.trace(), { completedHashes: 0, yields: [], activeHashes: 0 });
});

test('the packaged capture host computes semantics before rendering and refuses crossed source frames', async () => {
  const data = read('./fixtures/android-v5-rich-native-semantic-input-v1.json');
  assert.equal(digest(data), 'c004cc7780d81e7ee604d09f7536c0a1275090f9f87a031fbc2eb5d41844c66c');
  const capture = JSON.parse(data).cases;
  for (const [index, sample] of [original[0], measured[0]].entries()) {
    const bytes = Buffer.from(capture[index].batchUtf8);
    const raw = [Buffer.from(JSON.stringify({
      configuration: capture[index].configurationSha256, batch: capture[index].batchSha256,
    })), Buffer.from(capture[index].configurationUtf8), bytes.subarray(0, 65_536), bytes.subarray(65_536)];
    const host = bundledHost('v5-captured-shadow-host.js');
    await upload(host, raw, 'acceptV5CapturedSemanticPart');
    assert.deepEqual(await host.execute('produceV5CapturedSemantic'), { ok: true, result: null });
    const parts = frames(sample);
    await upload(host, parts.slice(0, -1));
    assert.deepEqual(await host.execute(accept, parts.at(-1), { index: parts.length - 1 }), invalid);
    const native = JSON.parse(sample.standalone_plan_utf8);
    const chunksBase64 = native.items.map(item => item.content_base64);
    const items = native.items.map(({ content_base64, ...item }) => item);
    assert.deepEqual(await host.execute(finish), { ok: true, result: { plan: { ...native, items }, chunksBase64 } });
    assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });

    const crossed = bundledHost('v5-captured-shadow-host.js');
    const bad = Buffer.from(raw[2]);
    bad[8] ^= 1;
    await upload(crossed, [raw[0], raw[1], bad, raw[3]], 'acceptV5CapturedSemanticPart');
    assert.deepEqual(await crossed.execute('produceV5CapturedSemantic'), invalid);
    assert.deepEqual(await crossed.execute(accept, parts[0], { index: 0 }), invalid);
  }
});

test('the packaged capture host reproduces both saved Markdown and Bases plans', async () => {
  const fixture = read('./fixtures/android-v5-rich-kotlin-markdown-bases-native-v1.json');
  assert.equal(digest(fixture), 'cec4340ffae9c09aafb85f65e8224b722aa5c319a6e5e5f4bbd16f1e0cbd653f');
  const source = read('./fixtures/android-v5-rich-native-semantic-input-v1.json');
  assert.equal(digest(source), 'c004cc7780d81e7ee604d09f7536c0a1275090f9f87a031fbc2eb5d41844c66c');
  const captures = JSON.parse(source).cases;
  const uploadFormat = 'acceptBoundV5MarkdownBasesPart';
  const finishFormat = 'planBoundV5MarkdownBases';
  for (const [index, sample] of JSON.parse(fixture).cases.entries()) {
    const capture = captures[index];
    assert.equal(sample.semantic_donor, capture.nativePairFixture);
    const donor = samples(sample.semantic_donor.slice(0, -5), capture.nativePairSha256)[0];
    const native = JSON.parse(sample.native_plan_utf8);
    assert.equal(digest(sample.native_plan_utf8), sample.native_plan_sha256);
    assert.ok(native.items.every((item, i) => item.sha256 !== sample.retained_rust_item_sha256[i]));
    const formatFrames = frames({
      frames_utf8: { ...sample.frames_utf8, semanticResult: donor.frames_utf8.semanticResult },
      binding: { requestId: native.request_id, sessionId: native.session_id, ownerDate: donor.binding.ownerDate,
        frameSha256: sample.frame_sha256 },
    });
    const bytes = Buffer.from(capture.batchUtf8);
    const host = bundledHost('v5-captured-shadow-host.js');
    await upload(host, [Buffer.from(JSON.stringify({
      configuration: capture.configurationSha256, batch: capture.batchSha256,
    })), Buffer.from(capture.configurationUtf8), bytes.subarray(0, 65_536), bytes.subarray(65_536)],
    'acceptV5CapturedSemanticPart');
    assert.deepEqual(await host.execute('produceV5CapturedSemantic'), { ok: true, result: null });
    await upload(host, formatFrames.slice(0, -1), uploadFormat);
    assert.deepEqual(await host.execute(uploadFormat, formatFrames.at(-1), { index: 3 }), invalid);
    const items = native.items.map(({ content_base64, ...item }) => item);
    assert.deepEqual(await host.execute(finishFormat), { ok: true, result: {
      plan: { ...native, items }, chunksBase64: native.items.map(item => item.content_base64),
    } });
    assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
  }
});

test('the bounded debug bundle and Android glue reproduce four native JSON/CSV plans', async () => {
  for (const sample of [...original, ...measured]) {
    const host = bundledHost();
    await upload(host, frames(sample));
    const reply = await host.execute(finish);
    assert.ok(reply.ok);
    const { plan: { items, total_byte_count, ...headers }, chunksBase64 } = reply.result;
    assert.equal(items.length, 2);
    assert.equal(chunksBase64.length, 2);
    const wire = JSON.stringify({
      ...headers,
      items: items.map(({ byte_count, sha256, ...identity }, index) => {
        const content_base64 = chunksBase64[index];
        const bytes = Buffer.from(content_base64, 'base64');
        assert.equal(bytes.toString('base64'), content_base64);
        assert.equal(bytes.length, byte_count);
        assert.equal(digest(bytes), sha256);
        return { ...identity, content_base64, byte_count, sha256 };
      }),
      total_byte_count,
    });
    assert.equal(wire, sample.standalone_plan_utf8);
    assert.equal(digest(wire), sample.standalone_plan_sha256);
    assert.deepEqual(host.trace(), { completedHashes: 7, yields: [3, 5], activeHashes: 0 });
    assert.deepEqual(await host.execute(finish), invalid);
    assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
  }
});

async function verifyMeasuredSelectionPlans(fixture, captureFor, label) {
  const { cases, render_batches } = fixture;
  for (const row of cases) {
    const { semanticResult, ...capture } = captureFor(row.owner_date);
    assert.equal(digest(semanticResult), row.frame_sha256.semanticResult);
    const batch = render_batches[row.frame_sha256.renderBatch];
    const configuration = JSON.parse(row.render_configuration);
    const render = frames({
      frames_utf8: { renderConfiguration: row.render_configuration, renderBatch: batch, semanticResult },
      binding: { requestId: configuration.request_id, sessionId: configuration.session_id, ownerDate: row.owner_date,
        frameSha256: row.frame_sha256 },
    });
    const bytes = Buffer.from(capture.batchUtf8);
    const host = bundledHost('v5-captured-shadow-host.js');
    await upload(host, [Buffer.from(JSON.stringify({
      configuration: capture.configurationSha256, batch: capture.batchSha256,
    })), Buffer.from(capture.configurationUtf8), bytes.subarray(0, 65_536), bytes.subarray(65_536)],
    'acceptV5CapturedSemanticPart');
    assert.deepEqual(await host.execute('produceV5CapturedSemantic'), { ok: true, result: null });
    await upload(host, render.slice(0, -1), `acceptBoundV5${label}${row.format_mask}Part`);
    const reply = await host.execute(`planBoundV5${label}${row.format_mask}`);
    assert.equal(reply.ok, true, JSON.stringify([row.owner_date, row.format_mask, reply.error]));
    const { plan, chunksBase64 } = reply.result;
    const { items, total_byte_count, ...headers } = plan;
    const nativeWire = JSON.stringify({ ...headers, total_byte_count,
      items: items.map((item, i) => ({ ...item, content_base64: chunksBase64[i] })) });
    assert.equal(digest(nativeWire), row.native_plan_sha256, `${row.owner_date} mask ${row.format_mask}`);
    assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
  }
}

test('the captured host reproduces all 20 newly measured saved-format plans exactly', async () => {
  const raw = read('./fixtures/android-v5-rich-remaining-format-native-v1.json');
  assert.equal(digest(raw), 'b959ddf327ffe115a0b4bd556504a6cbeded2a3aeb498cc6d1a4677d34df478d');
  const source = read('./fixtures/android-v5-rich-native-semantic-input-v1.json');
  assert.equal(digest(source), 'c004cc7780d81e7ee604d09f7536c0a1275090f9f87a031fbc2eb5d41844c66c');
  const captures = JSON.parse(source).cases;
  await verifyMeasuredSelectionPlans(JSON.parse(raw), date => {
    const index = date === '2026-03-15' ? 0 : 1;
    const { semanticResult } = (index === 0 ? original : measured)[0].frames_utf8;
    return { ...captures[index], semanticResult };
  }, 'Selection');
});

test('the captured host reproduces all 30 sealed metric-unit plans from native inputs', async () => {
  const raw = read('./fixtures/android-v5-rich-metric-format-native-v1.json');
  assert.equal(digest(raw), 'b51d65b1ce507e408b28a32b2dd124041521c13689851d4c6825a908a353866e');
  const fixture = JSON.parse(raw);
  assert.equal(fixture.cases.length, 30);
  await verifyMeasuredSelectionPlans(fixture, date => fixture.semantic_inputs[date], 'MetricSelection');
});

test('metric rendering refuses an imperial reduction from the same capture owner', async () => {
  const fixture = JSON.parse(read('./fixtures/android-v5-rich-metric-format-native-v1.json'));
  const row = fixture.cases[0];
  const metric = fixture.semantic_inputs[row.owner_date];
  const [imperial] = JSON.parse(read('./fixtures/android-v5-rich-native-semantic-input-v1.json')).cases;
  const configuration = JSON.parse(row.render_configuration);
  assert.equal(imperial.configurationUtf8, metric.configurationUtf8);
  const host = bundledHost('v5-captured-shadow-host.js');
  const raw = Buffer.from(imperial.batchUtf8);
  await upload(host, [Buffer.from(JSON.stringify({
    configuration: imperial.configurationSha256, batch: imperial.batchSha256,
  })), Buffer.from(imperial.configurationUtf8), raw.subarray(0, 65_536), raw.subarray(65_536)],
  'acceptV5CapturedSemanticPart');
  assert.deepEqual(await host.execute('produceV5CapturedSemantic'), { ok: true, result: null });
  const render = frames({
    frames_utf8: { renderConfiguration: row.render_configuration,
      renderBatch: fixture.render_batches[row.frame_sha256.renderBatch], semanticResult: metric.semanticResult },
    binding: { requestId: configuration.request_id, sessionId: configuration.session_id, ownerDate: row.owner_date,
      frameSha256: row.frame_sha256 },
  });
  await upload(host, render.slice(0, -1), `acceptBoundV5MetricSelection${row.format_mask}Part`);
  assert.deepEqual(await host.execute(`planBoundV5MetricSelection${row.format_mask}`), invalid);
  assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
  assert.equal(host.trace().activeHashes, 0);
});

const variableFixture = read('./fixtures/android-v5-rich-variable-format-native-v1.json');
assert.equal(digest(variableFixture), 'f5f12ae54a2ef5150a8d8168f126fd0acb3b2cfd1d37bacd3ac4d3a9c5115349');
const variableCaptures = JSON.parse(variableFixture);
const zonedFixture = read('./fixtures/android-v5-rich-zoned-format-native-v1.json');
assert.equal(digest(zonedFixture), '276fb299929b0c5175ee5044a950a8ca36dfaf4de1c09790675d4ac7f6306604');
const zonedCaptures = JSON.parse(zonedFixture);
const sparseFixture = read('./fixtures/android-v5-sparse-format-native-v1.json');
assert.equal(digest(sparseFixture), '5b84c843cf2bef0b38b3af05b0d0cf64c98d18f3364e67e523a75dc2fe27de00');
const sparseCaptures = JSON.parse(sparseFixture);
const presentationFixture = read('./fixtures/android-v5-presentation-flags-native-v1.json');
assert.equal(digest(presentationFixture), 'e6c904863aa7fc1748a424f43ea7f708b9dcea3906bde3d51ee19d2eca4a3db2');
const presentationCaptures = JSON.parse(presentationFixture);
const partialGroupsFixture = read('./fixtures/android-v5-partial-groups-native-v1.json');
assert.equal(digest(partialGroupsFixture), '4835b9fc1f862a8e96e843a27049f130e141226352704dfcee605f9ec5fee36a');
const partialGroupCaptures = JSON.parse(partialGroupsFixture);
const calendarPolicyFixture = read('./fixtures/android-v5-calendar-policy-native-v1.json');
assert.equal(digest(calendarPolicyFixture), '10daa92cfe67ea18f46cacc226f75f0b7bc444451854a47487f73ffb1020ad06');
const calendarPolicyCaptures = JSON.parse(calendarPolicyFixture);
const displayFormatsFixture = read('./fixtures/android-v5-display-formats-native-v1.json');
assert.equal(digest(displayFormatsFixture), '8694e8f6963f394bcc8d535ede52be653a596dc29d273153084dce4972e1fa6a');
const displayFormatCaptures = JSON.parse(displayFormatsFixture);
const frontmatterFixture = read('./fixtures/android-v5-frontmatter-native-v1.json');
assert.equal(digest(frontmatterFixture), '5b07b33ae14e2b6c02a6df9c01bf0b3ca9b121c6f4b34ee289e7fc861acaad2b');
const frontmatterCaptures = JSON.parse(frontmatterFixture);
const markdownTemplatesFixture = read('./fixtures/android-v5-markdown-templates-native-v1.json');
assert.equal(digest(markdownTemplatesFixture), '84bafc9e0fe538231a7ac70725d6f7df52e9909be492e37143023842ee5c50ca');
const markdownTemplateCaptures = JSON.parse(markdownTemplatesFixture);
const savedSelectionFixture = read('./fixtures/android-v5-saved-selection-native-v1.json');
assert.equal(digest(savedSelectionFixture), '927675e2d7a4b608c196b947e707eb73361de2f04c426e59abe537b547fca52f');
const savedSelectionCaptures = JSON.parse(savedSelectionFixture);
const savedPathsFixture = read('./fixtures/android-v5-saved-paths-native-v1.json');
assert.equal(digest(savedPathsFixture), '7d976dc0608cb11540abb8fc87135deae3f85ca28970d580922f7f61341b0bd4');
const savedPathsCaptures = JSON.parse(savedPathsFixture);
const stepsBoundsFixture = read('./fixtures/android-v5-steps-bounds-native-v1.json');
assert.equal(digest(stepsBoundsFixture), '059ddd5080f9105b763cb329c6dd13edb209881070b5e4dcdafceee7f2f57126');
const stepsBoundsCaptures = JSON.parse(stepsBoundsFixture);

function boundedFrames(row, fixture = variableCaptures) {
  const capture = fixture.semantic_inputs[row.cohort ?? row.owner_date];
  const renderConfig = Buffer.from(row.render_configuration);
  const batch = fixture.render_batches[row.frame_sha256.renderBatch];
  const renderBatch = Buffer.from(Array.isArray(batch)
    ? batch.map(part => fixture.render_batch_parts[part]).join('') : batch);
  const rawConfig = Buffer.from(capture.configurationUtf8);
  const rawBatch = Buffer.from(capture.batchUtf8);
  const configuration = JSON.parse(row.render_configuration);
  const descriptor = {
    units: configuration.unit_system, formatMask: row.format_mask,
    ...(fixture !== variableCaptures && { calendarTimeZone: configuration.calendar_time_zone }),
    ...((fixture === presentationCaptures || row.date_format !== undefined) && { presentation: {
      includeMetadata: configuration.include_metadata, groupByCategory: configuration.group_by_category,
      ...(row.date_format > 0 && { displayDate: row.display_date }),
    } }),
    render: { requestId: configuration.request_id, sessionId: configuration.session_id, ownerDate: row.owner_date,
      frameSha256: row.frame_sha256, frameByteLength: {
        renderConfiguration: renderConfig.length, renderBatch: renderBatch.length,
        semanticResult: Buffer.byteLength(capture.semanticResult),
      } },
    semanticConfiguration: { byteLength: rawConfig.length, sha256: capture.configurationSha256 },
    semanticBatch: { byteLength: rawBatch.length, sha256: capture.batchSha256 },
  };
  const chunks = bytes => bytes.length <= 65_536 ? [bytes] : [bytes.subarray(0, 65_536), bytes.subarray(65_536)];
  return { descriptor, parts: [rawConfig, ...chunks(rawBatch), renderConfig, ...chunks(renderBatch)] };
}

const sizedPart = 'acceptBoundV5SizedPart';
const sizedPlan = 'planBoundV5Sized';
const encoded = value => Buffer.from(JSON.stringify(value));

async function compareBoundedCaptures(fixture, expectedCases = 30) {
  assert.equal(fixture.cases.length, expectedCases);
  for (const row of fixture.cases) {
    const { descriptor, parts } = boundedFrames(row, fixture);
    const host = bundledHost('v5-captured-shadow-host.js');
    await upload(host, [encoded(descriptor), ...parts], sizedPart);
    const reply = await host.execute(sizedPlan);
    assert.equal(reply.ok, true, JSON.stringify([row.owner_date, row.format_mask, reply.error]));
    const { items, total_byte_count, ...headers } = reply.result.plan;
    const nativeWire = JSON.stringify({ ...headers, total_byte_count,
      items: items.map((item, i) => ({ ...item, content_base64: reply.result.chunksBase64[i] })) });
    assert.equal(digest(nativeWire), row.native_plan_sha256, `${row.owner_date} mask ${row.format_mask}`);
    assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
  }
}

test('bounded capture compares 30 varied native plans with exact signed-profile bytes', async () => {
  await compareBoundedCaptures(variableCaptures);
});

test('bounded capture compares all native plans from Los Angeles and Berlin', async () => {
  await compareBoundedCaptures(zonedCaptures);
});

test('bounded capture compares 60 sparse native plans across both saved units', async () => {
  await compareBoundedCaptures(sparseCaptures, 60);
});

test('bounded v5 captures preserve zero, one and the maximum Android step count', async () => {
  await compareBoundedCaptures(stepsBoundsCaptures, 45);
});

test('sparse v5 frames match the positive step boundaries and reserve zero for captured comparison', async () => {
  const rows = stepsBoundsCaptures.cases.filter(row => row.sparse_request !== undefined);
  assert.equal(rows.length, 6);
  for (const row of rows) {
    const host = bundledHost('daily-shadow-host.js');
    const operation = row.format_mask === 4 ? 'planSparseV5' : 'planSparseV5JsonCsv';
    const reply = await host.execute(operation, Buffer.from(row.sparse_request));
    if (row.steps === 0) {
      assert.deepEqual(reply, { ok: false, error: {
        stage: 'host', code: 'host_sequence_invalid', message: 'shadow input sequence is invalid',
      } });
    } else {
      assert.equal(reply.ok, true);
      const { plan, chunksBase64, chunkBase64 } = reply.result;
      const chunks = chunksBase64 ?? [chunkBase64];
      const { items, total_byte_count, ...headers } = plan;
      const wire = JSON.stringify({ ...headers, total_byte_count,
        items: items.map((item, index) => ({ ...item, content_base64: chunks[index] })) });
      assert.equal(digest(wire), row.native_plan_sha256);
    }
    assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
    assert.equal(host.trace().activeHashes, 0);
  }
});

test('bounded capture compares 90 native plans with nondefault presentation settings', async () => {
  await compareBoundedCaptures(presentationCaptures, 90);
});

test('bounded capture compares 210 native plans with partial or absent workout and medical groups', async () => {
  await compareBoundedCaptures(partialGroupCaptures, 210);
});

test('bounded capture compares all 60 native plans for additional calendar labels', async () => {
  await compareBoundedCaptures(calendarPolicyCaptures, 60);
});

test('bounded capture compares 300 native plans with saved date and time formats', async () => {
  await compareBoundedCaptures(displayFormatCaptures, 300);
});

test('bounded capture compares 150 native plans with saved frontmatter fields', async () => {
  await compareBoundedCaptures(frontmatterCaptures, 150);
});

test('bounded capture compares 150 native plans with saved Markdown templates', async () => {
  await compareBoundedCaptures(markdownTemplateCaptures, 150);
});

test('bounded capture compares 150 native plans with saved category and metric selections', async () => {
  await compareBoundedCaptures(savedSelectionCaptures, 150);
});

test('bounded capture compares 105 native plans with resolved saved folders and filenames', async () => {
  await compareBoundedCaptures(savedPathsCaptures, 105);
});

test('bounded saved paths reject noncanonical or crossed render configurations', async () => {
  const row = savedPathsCaptures.cases.find(candidate => candidate.owner_date === '2026-03-15' &&
    candidate.presentation_index === 3 && candidate.format_mask === 15);
  for (const [changes, reseal] of [
    [{ base_directory: 'health//2026' }, true],
    [{ filename_template: 'draft/2026-03-15' }, true],
    [{ filename_template: '{date}' }, true],
    [{ base_directory: 'health/2026/Week 12' }, false],
  ]) {
    const { descriptor, parts } = boundedFrames(row, savedPathsCaptures);
    const index = descriptor.semanticBatch.byteLength > 65_536 ? 3 : 2;
    const config = JSON.parse(parts[index]);
    const altered = encoded({ ...config, paths: { ...config.paths, ...changes } });
    parts[index] = altered;
    descriptor.render.frameByteLength.renderConfiguration = altered.length;
    if (reseal) descriptor.render.frameSha256 = { ...descriptor.render.frameSha256, renderConfiguration: digest(altered) };
    const host = bundledHost('v5-captured-shadow-host.js');
    await upload(host, [encoded(descriptor), ...parts], sizedPart);
    assert.deepEqual(await host.execute(sizedPlan), invalid);
  }
});

test('bounded capture refuses a narrower metric selection paired with the original native result', async () => {
  const row = savedSelectionCaptures.cases.find(candidate => candidate.cohort === '2026-03-16/4' &&
    candidate.format_mask === 15);
  const { descriptor, parts } = boundedFrames(row, savedSelectionCaptures);
  const configuration = JSON.parse(parts[0]);
  assert.ok(configuration.selected_selection_ids.includes('steps'));
  assert.ok(configuration.selected_selection_ids.includes('bmi'));
  configuration.selected_selection_ids = configuration.selected_selection_ids.filter(key => key !== 'bmi');
  const narrowed = encoded(configuration);
  descriptor.semanticConfiguration = { byteLength: narrowed.length, sha256: digest(narrowed) };
  const host = bundledHost('v5-captured-shadow-host.js');
  await upload(host, [encoded(descriptor), narrowed, ...parts.slice(1)], sizedPart);
  assert.deepEqual(await host.execute(sizedPlan), {
    ok: false, error: { stage: 'render', code: 'host_scope_unsupported', message: 'host_scope_unsupported' },
  });
});

test('bounded Markdown templates reject invalid trailing-newline declarations', async () => {
  for (const [variant, trailing] of [[0, 'false'], [3, '"false"']]) {
    const row = markdownTemplateCaptures.cases.find(candidate => candidate.presentation_index === variant &&
      candidate.owner_date === '2026-03-16' && candidate.format_mask === 1);
    const { descriptor, parts } = boundedFrames(row, markdownTemplateCaptures);
    const batchOffset = descriptor.semanticBatch.byteLength > 65_536 ? 4 : 3;
    const batch = Buffer.concat(parts.slice(batchOffset)).toString();
    const changed = Buffer.from(batch.replace(/"trailing_newline":(?:true|false)/u, `"trailing_newline":${trailing}`));
    assert.notEqual(changed.toString(), batch);
    descriptor.render.frameByteLength.renderBatch = changed.length;
    descriptor.render.frameSha256 = { ...descriptor.render.frameSha256, renderBatch: digest(changed) };
    const frames = changed.length <= 65_536 ? [changed] : [changed.subarray(0, 65_536), changed.subarray(65_536)];
    const host = bundledHost('v5-captured-shadow-host.js');
    await upload(host, [encoded(descriptor), ...parts.slice(0, batchOffset), ...frames], sizedPart);
    assert.deepEqual(await host.execute(sizedPlan), invalid);
  }
});

test('bounded display dates cannot cross native Markdown, JSON or CSV captures', async () => {
  for (const format_mask of [1, 4, 8]) {
    const row = displayFormatCaptures.cases.find(candidate => candidate.date_format === 2 &&
      candidate.owner_date === '2026-03-16' && candidate.format_mask === format_mask);
    const { descriptor, parts } = boundedFrames(row, displayFormatCaptures);
    const host = bundledHost('v5-captured-shadow-host.js');
    const malformed = { ...descriptor, presentation: { ...descriptor.presentation, displayDate: 'March\n16' } };
    assert.deepEqual(await host.execute(sizedPart, encoded(malformed), { index: 0 }), invalid);
    const crossed = { ...descriptor, presentation: { ...descriptor.presentation, displayDate: 'March 16, 2026' } };
    await upload(host, [encoded(crossed), ...parts], sizedPart);
    assert.deepEqual(await host.execute(sizedPlan), invalid);
  }
});

test('bounded capture refuses unknown calendar labels and keeps a zero-offset alias distinct', async () => {
  const row = calendarPolicyCaptures.cases.find(candidate => candidate.calendar_time_zone === 'Etc/UTC');
  const { descriptor, parts } = boundedFrames(row, calendarPolicyCaptures);
  const host = bundledHost('v5-captured-shadow-host.js');
  for (const calendarTimeZone of ['Asia/kathmandu', '+05:45', 'Etc/Unknown']) {
    assert.deepEqual(await host.execute(sizedPart, encoded({ ...descriptor, calendarTimeZone }), { index: 0 }), invalid);
  }
  assert.equal(host.trace().completedHashes, 0);
  await upload(host, [encoded({ ...descriptor, calendarTimeZone: 'UTC' }), ...parts], sizedPart);
  assert.deepEqual(await host.execute(sizedPlan), {
    ok: false, error: { stage: 'render', code: 'host_scope_unsupported', message: 'host_scope_unsupported' },
  });
});

test('bounded capture refuses presentation flags that differ from the captured render configuration', async () => {
  const { descriptor, parts } = boundedFrames(presentationCaptures.cases[0], presentationCaptures);
  for (const key of Object.keys(descriptor.presentation)) {
    const host = bundledHost('v5-captured-shadow-host.js');
    const crossed = { ...descriptor, presentation: { ...descriptor.presentation, [key]: !descriptor.presentation[key] } };
    await upload(host, [encoded(crossed), ...parts], sizedPart);
    assert.deepEqual(await host.execute(sizedPlan), invalid);
  }
});

test('bounded capture binds the semantic and render time zones independently', async () => {
  const { descriptor, parts } = boundedFrames(zonedCaptures.cases[0], zonedCaptures);
  assert.equal(descriptor.calendarTimeZone, 'America/Los_Angeles');
  const crossedSemantic = bundledHost('v5-captured-shadow-host.js');
  const wrongZone = { ...descriptor, calendarTimeZone: 'Europe/Berlin' };
  await upload(crossedSemantic, [encoded(wrongZone), ...parts], sizedPart);
  assert.deepEqual(await crossedSemantic.execute(sizedPlan), {
    ok: false, error: { stage: 'render', code: 'host_scope_unsupported', message: 'host_scope_unsupported' },
  });

  const crossedRender = bundledHost('v5-captured-shadow-host.js');
  const [rawConfig, rawBatch, renderConfiguration, ...renderBatch] = parts;
  const duplicateSemantic = bundledHost('v5-captured-shadow-host.js');
  const duplicateZone = Buffer.from(`{"calendar_time_zone":"UTC",${rawConfig.toString().slice(1)}`);
  const duplicateDescriptor = { ...descriptor,
    semanticConfiguration: { byteLength: duplicateZone.length, sha256: digest(duplicateZone) } };
  await upload(duplicateSemantic, [encoded(duplicateDescriptor), duplicateZone, ...parts.slice(1)], sizedPart);
  assert.equal((await duplicateSemantic.execute(sizedPlan)).ok, false);

  const wrongRender = Buffer.from(renderConfiguration.toString().replace('America/Los_Angeles', 'Europe/Berlin'));
  const render = {
    ...descriptor.render,
    frameSha256: { ...descriptor.render.frameSha256, renderConfiguration: digest(wrongRender) },
    frameByteLength: { ...descriptor.render.frameByteLength, renderConfiguration: wrongRender.length },
  };
  await upload(crossedRender, [encoded({ ...descriptor, render }), rawConfig, rawBatch, wrongRender, ...renderBatch],
    sizedPart);
  assert.deepEqual(await crossedRender.execute(sizedPlan), invalid);
});

test('bounded capture rejects oversized declarations, crossed frames, and cancellation', async () => {
  const { descriptor, parts } = boundedFrames(variableCaptures.cases[0]);
  const oversized = bundledHost('v5-captured-shadow-host.js');
  const over = { ...descriptor, semanticBatch: { ...descriptor.semanticBatch, byteLength: 131_073 } };
  assert.deepEqual(await oversized.execute(sizedPart, encoded(over), { index: 0 }), invalid);
  assert.equal(oversized.trace().completedHashes, 0);

  const crossed = bundledHost('v5-captured-shadow-host.js');
  const changed = Buffer.from(parts[1]);
  changed[8] ^= 1;
  await upload(crossed, [encoded(descriptor), parts[0], changed, ...parts.slice(2)], sizedPart);
  assert.deepEqual(await crossed.execute(sizedPlan), invalid);
  assert.equal(crossed.trace().activeHashes, 0);

  const stopped = bundledHost('v5-captured-shadow-host.js', 2);
  await upload(stopped, [encoded(descriptor), ...parts], sizedPart);
  assert.deepEqual(await stopped.execute(sizedPlan), {
    ok: false, error: { stage: 'host', code: 'host_cancelled', message: 'host_cancelled' },
  });
  assert.deepEqual(await stopped.execute(sizedPlan), invalid);
  assert.equal(stopped.trace().activeHashes, 0);
});

test('closed operation names, order and measured frame shapes fail before native hashing', async () => {
  const host = bundledHost();
  const first = frames(original[0]);
  const shorter = frames(measured[0]);
  for (const asset of ['daily-shadow-host.js', 'v5-four-format-shadow-host.js']) {
    assert.equal((await bundledHost(asset).execute(accept, first[0], { index: 0 })).ok, false);
  }
  assert.deepEqual(await host.execute('acceptBoundV5FourFormatsPart', first[0], { index: 0 }), invalid);
  assert.deepEqual(await host.execute(finish), invalid);
  assert.deepEqual(await host.execute(accept, first[1], { index: 1 }), invalid);
  await upload(host, first.slice(0, 4));
  assert.deepEqual(await host.execute(accept, shorter[4], { index: 4 }), invalid);
  assert.deepEqual(host.trace(), { completedHashes: 0, yields: [], activeHashes: 0 });
  assert.deepEqual(await host.execute(finish), invalid);
  assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
  assert.deepEqual(await host.execute(accept, first[0], { index: 0 }), invalid);
});

test('mixed snapshots and cancellation after the JSON digest expose no artifact plan', async () => {
  const first = frames(measured[0]);
  const cross = frames(measured[1]);
  const mixed = bundledHost();
  await upload(mixed, [first[0], ...cross.slice(1)]);
  assert.deepEqual(await mixed.execute(finish), invalid);
  assert.deepEqual(mixed.trace(), { completedHashes: 1, yields: [], activeHashes: 0 });

  const cancelled = bundledHost(undefined, 5);
  await upload(cancelled, first);
  assert.deepEqual(await cancelled.execute(finish),
    { ok: false, error: { stage: 'host', code: 'host_cancelled', message: 'host_cancelled' } });
  assert.deepEqual(cancelled.trace(), { completedHashes: 5, yields: [3, 5], activeHashes: 0 });
  assert.deepEqual(await cancelled.execute(finish), invalid);
  assert.deepEqual(await cancelled.execute('disposeSession'), { ok: true, result: null });
});
