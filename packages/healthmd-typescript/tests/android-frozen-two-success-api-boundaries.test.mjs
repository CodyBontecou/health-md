import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createAndroidFrozenV4Renderer } from '../dist/render/android-frozen-v4.js';
import { losslessJson } from '../dist/encoding/json.js';
import { exactScalars } from '../dist/encoding/numbers.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
function fixture(name, sha256) {
  const bytes = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  assert.equal(digest(bytes), sha256);
  return JSON.parse(bytes);
}

const captures = fixture('android-frozen-two-success-api-native-capture-v1.json', 'fbdabbfb52d74bcbd37f21851c7b989a65398f1c15a92b4aca54ad2cda8275d6');
const boundaries = fixture('android-frozen-two-success-api-boundaries-rust-v1.json', '32ac6cf3ec63a5b5e5db47f0f74a44b229b36ca1b6b2106deba76bffdd2d5ff2');
const continued = { isCancelled: () => false };

async function planBytes(host, plan) {
  const items = [];
  for (const { descriptor, storage } of plan.artifacts) {
    const count = Number(descriptor.byteCountDecimal);
    const bytes = await host.ports.spool.read(storage, '0', count);
    assert.equal(bytes.length, count);
    items.push({
      artifact_id: descriptor.artifactId,
      relative_path: descriptor.relativePath,
      media_type: descriptor.mediaType,
      write_mode: descriptor.writeMode,
      content_base64: Buffer.from(bytes).toString('base64'),
      byte_count: count,
      sha256: descriptor.sha256,
    });
  }
  const { header } = plan;
  return Buffer.from(JSON.stringify({
    schema: header.schema,
    artifact_plan_version: header.artifactPlanVersion,
    request_id: header.requestId,
    session_id: header.sessionId,
    profile: header.profile,
    items,
    total_byte_count: Number(header.totalByteCountDecimal),
  }));
}

test('two successful days preserve exact Rust finish, cancellation and retry frontiers', async () => {
  for (const vector of boundaries.cases) {
    const capture = captures.cases.find(value => value.case_id === vector.capture_id);
    assert.ok(capture, vector.case_id);
    const semantic = Buffer.from(capture.semantic_result_utf8);
    const parsed = await losslessJson.parse(semantic, { maximumBytes: semantic.length, yieldToHost: async () => {} });
    assert.ok(parsed.ok, vector.case_id);
    const rawConfiguration = JSON.parse(capture.render_configuration_utf8);
    if (vector.date_range_gap) rawConfiguration.api.date_range_end = '2026-03-17';
    const host = createShadowTestPorts();
    const renderer = await createAndroidFrozenV4Renderer(Buffer.from(JSON.stringify(rawConfiguration)), {
      value: parsed.value,
      calendarTimeZone: 'UTC',
      descriptor: { byteCountDecimal: String(semantic.length), sha256: digest(semantic) },
    }, { json: losslessJson, scalars: exactScalars, ports: host.ports, operation: 'api_v1' });
    try {
      for (const batch of capture.render_batches_utf8) {
        await renderer.processBatch(Buffer.from(batch), continued);
      }
      let probes = 0;
      const result = renderer.finish({
        isCancelled: () => {
          probes++;
          return vector.cancel_after_probe !== null && probes >= vector.cancel_after_probe;
        },
      });
      const [first, retry] = vector.finish_results;
      if (first.ok) {
        const bytes = await planBytes(host, await result);
        assert.equal(bytes.length, first.byte_count, vector.case_id);
        assert.equal(digest(bytes), first.plan_sha256, vector.case_id);
        assert.deepEqual(bytes, Buffer.from(capture.rust_native_units_full_plan), vector.case_id);
        assert.equal(probes, 3, 'entry plus two helper dates, with no API-domain probes');
      } else {
        await assert.rejects(result, first.error, vector.case_id);
        assert.equal(host.inspection().hashCount, 0, vector.case_id);
        assert.deepEqual(host.inspection().spools, [], vector.case_id);
      }
      assert.equal(retry.ok, false);
      await assert.rejects(renderer.finish(continued), retry.error, vector.case_id);
    } finally {
      await renderer.dispose();
      await host.dispose();
    }
  }
});
