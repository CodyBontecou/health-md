import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createAndroidFrozenDailyShadowSession, ShadowHostFailure } from '../dist/operations/android-frozen-daily-shadow.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
const bytes = readFileSync(new URL('./fixtures/android-frozen-native-capture-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'), '43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92');
const fixture = JSON.parse(bytes);
const weekBytes = readFileSync(new URL('./fixtures/android-frozen-iso-week-native-capture-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(weekBytes).digest('hex'), '41b3a3263a0bf2a747cd35d4c3011a9159cb940b3138b293cf9d8d836831c67d');
const weekFixture = JSON.parse(weekBytes);
const metadataBytes = readFileSync(new URL('./fixtures/android-frozen-metadata-disabled-native-capture-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(metadataBytes).digest('hex'), 'c0a003b5bb43b252d22b308966e89d19944dad146ebc6a884693f47b96cc54f7');
const metadataFixture = JSON.parse(metadataBytes);
const input = text => Buffer.from(text);
async function semantic(session, item) {
  await session.acceptSemanticConfiguration(input(item.semantic_configuration_utf8));
  for (const batch of item.semantic_batches_utf8) await session.processSemanticBatch(input(batch));
}
async function readAll(read, descriptor) {
  const chunks = [];
  const length = Number(descriptor.byteCountDecimal);
  for (let offset = 0; offset < length;) {
    const chunk = await read(String(offset), Math.min(65536, length - offset));
    assert.ok(chunk.length > 0 && chunk.length <= 65536);
    chunks.push(Buffer.from(chunk)); offset += chunk.length;
  }
  const bytes = Buffer.concat(chunks);
  assert.equal(bytes.length, length);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), descriptor.sha256);
  return bytes;
}

test('combined TS-owned semantics -> four exact ordered artifacts from unchanged Kotlin captures', async () => {
  for (const item of [...fixture.cases, ...weekFixture.cases, ...metadataFixture.cases]) {
    const host = createShadowTestPorts();
    const session = createAndroidFrozenDailyShadowSession(host.ports);
    try {
      await semantic(session, item);
      const descriptor = await session.semanticResultDescriptor();
      assert.deepEqual(await readAll((...args) => session.readSemanticResult(...args), descriptor), input(item.semantic_result_utf8));
      await session.acceptRenderConfiguration(input(item.render_configuration_utf8));
      for (const batch of item.render_batches_utf8) await session.processRenderBatch(input(batch));
      const header = await session.finish();
      const expected = JSON.parse(item.artifact_plan_utf8);
      assert.deepEqual(header, {
        schema: expected.schema, artifactPlanVersion: expected.artifact_plan_version,
        requestId: expected.request_id, sessionId: expected.session_id, profile: expected.profile,
        artifactCount: expected.items.length,
        totalByteCountDecimal: String(expected.items.reduce((sum, value) => sum + value.byte_count, 0)),
      });
      for (const [index, original] of expected.items.entries()) {
        const artifact = await session.artifactDescriptor(index);
        assert.deepEqual(artifact, {
          artifactId: original.artifact_id, relativePath: original.relative_path,
          mediaType: original.media_type, writeMode: original.write_mode,
          byteCountDecimal: String(original.byte_count), sha256: original.sha256,
        });
        assert.deepEqual(await readAll((...args) => session.readArtifact(index, ...args), artifact), Buffer.from(original.content_base64, 'base64'));
      }
      await assert.rejects(session.processRenderBatch(input(item.render_batches_utf8[0])), { code: 'host_sequence_invalid' });
      session.cancel(); // A completed plan is stable.
      assert.deepEqual(await session.artifactDescriptor(0), await session.artifactDescriptor(0));
    } finally { await session.dispose(); await session.dispose(); }
    assert.equal(host.inspection().spools.length, 0);
    assert.equal(host.inspection().hashCount, 0);
    await assert.rejects(session.semanticResultDescriptor(), { code: 'host_disposed' });
    await host.dispose();
  }
});

test('disabled metadata removes only Markdown frontmatter from the frozen four-format capture', () => {
  const original = fixture.cases.find(item => item.id === 'steps-only');
  assert.equal(metadataFixture.source_sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(metadataFixture.registry_sha256, fixture.registry_sha256);
  assert.deepEqual(metadataFixture.cases.map(item => item.id), ['steps-metadata-disabled']);
  const [withoutMetadata] = metadataFixture.cases;
  for (const key of ['capture_utf8', 'semantic_configuration_utf8', 'semantic_batches_utf8', 'semantic_result_utf8', 'render_batches_utf8']) {
    assert.deepEqual(withoutMetadata[key], original[key]);
  }
  assert.deepEqual(JSON.parse(withoutMetadata.settings_utf8), {
    ...JSON.parse(original.settings_utf8), includeMetadata: false,
  });
  assert.equal(withoutMetadata.render_configuration_utf8,
    original.render_configuration_utf8.replace('"include_metadata":true', '"include_metadata":false'));
  const [markdown, ...unchanged] = JSON.parse(original.artifact_plan_utf8).items;
  const [newMarkdown, ...remaining] = JSON.parse(withoutMetadata.artifact_plan_utf8).items;
  assert.deepEqual(remaining, unchanged);
  assert.equal(newMarkdown.relative_path, markdown.relative_path);
  assert.equal(newMarkdown.media_type, markdown.media_type);
  assert.equal(newMarkdown.write_mode, markdown.write_mode);
  assert.notEqual(newMarkdown.artifact_id, markdown.artifact_id);
  const body = Buffer.from(markdown.content_base64, 'base64').toString('utf8');
  const frontmatter = /^---\n[\s\S]*?\n---\n\n/.exec(body);
  assert.ok(frontmatter, 'The donor Markdown must have frontmatter');
  assert.equal(Buffer.from(newMarkdown.content_base64, 'base64').toString('utf8'), body.slice(frontmatter[0].length));
});

test('ISO week setting keeps all frozen artifact bodies and changes ordered output paths and identities', () => {
  const original = fixture.cases.find(item => item.id === 'steps-only');
  assert.equal(weekFixture.source_sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(weekFixture.cases.map(item => item.id), ['steps-iso-week']);
  const [week] = weekFixture.cases;
  for (const key of ['capture_utf8', 'semantic_configuration_utf8', 'semantic_batches_utf8', 'semantic_result_utf8', 'render_batches_utf8']) {
    assert.deepEqual(week[key], original[key]);
  }
  const configuration = JSON.parse(original.render_configuration_utf8);
  configuration.paths.base_directory = 'health/2026/Week 11';
  assert.deepEqual(JSON.parse(week.render_configuration_utf8), configuration);
  const weekItems = JSON.parse(week.artifact_plan_utf8).items;
  assert.equal(weekItems.length, 4);
  for (const [index, item] of JSON.parse(original.artifact_plan_utf8).items.entries()) {
    const expected = weekItems[index];
    assert.equal(expected.relative_path, item.relative_path.replace('health/', 'health/2026/Week 11/'));
    assert.notEqual(expected.artifact_id, item.artifact_id);
    for (const key of ['content_base64', 'media_type', 'write_mode', 'byte_count', 'sha256']) {
      assert.equal(expected[key], item[key]);
    }
  }
});

test('phase errors, immutable accepted result and capture timezone binding', async () => {
  const item = fixture.cases[0]; const host = createShadowTestPorts();
  const session = createAndroidFrozenDailyShadowSession(host.ports);
  try {
    await assert.rejects(session.finish(), { code: 'host_sequence_invalid' });
    await assert.rejects(session.semanticResultDescriptor(), { code: 'host_sequence_invalid' });
    await semantic(session, item);
    const before = await session.semanticResultDescriptor();
    await assert.rejects(session.processSemanticBatch(input('{invalid')), { code: 'semantic_session_terminal' });
    assert.deepEqual(await session.semanticResultDescriptor(), before);
    const config = JSON.parse(item.render_configuration_utf8);
    config.calendar_time_zone = config.calendar_time_zone === 'UTC' ? 'America/New_York' : 'UTC';
    await assert.rejects(session.acceptRenderConfiguration(input(JSON.stringify(config))), { code: 'host_scope_unsupported' });
    assert.deepEqual(await session.semanticResultDescriptor(), before);
    await session.acceptRenderConfiguration(input(item.render_configuration_utf8));
    await assert.rejects(session.readSemanticResult('00', 1), { code: 'host_sequence_invalid' });
    await assert.rejects(session.readSemanticResult('0', 65537), { code: 'host_sequence_invalid' });
  } finally { await session.dispose(); await host.dispose(); }
});

test('host failures sanitize diagnostics, invalidate progress and release owned resources', async () => {
  const item = fixture.cases[0]; const host = createShadowTestPorts();
  const ports = { ...host.ports, spool: { ...host.ports.spool, async seal() { throw new Error('sensitive synthetic sentinel'); } } };
  const session = createAndroidFrozenDailyShadowSession(ports);
  await session.acceptSemanticConfiguration(input(item.semantic_configuration_utf8));
  await assert.rejects(session.processSemanticBatch(input(item.semantic_batches_utf8[0])), error => {
    assert.ok(error instanceof ShadowHostFailure); assert.equal(error.code, 'host_unavailable');
    assert.equal(error.message, 'shadow host is unavailable'); return true;
  });
  await assert.rejects(session.semanticResultDescriptor(), { code: 'host_disposed' });
  assert.equal(host.inspection().spools.length, 0); assert.equal(host.inspection().hashCount, 0);
  await host.dispose();
});

test('one in-flight call, asynchronous cancellation, and scoped idempotent disposal', async () => {
  const item = fixture.cases[0]; const host = createShadowTestPorts();
  let release; let paused;
  const entered = new Promise(resolve => { paused = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let block = false;
  const ports = { ...host.ports, async yieldToHost() { if (block) { paused(); await gate; } await host.ports.yieldToHost(); } };
  const session = createAndroidFrozenDailyShadowSession(ports);
  await session.acceptSemanticConfiguration(input(item.semantic_configuration_utf8));
  block = true;
  // A large whitespace prefix forces the bounded parser to yield without changing its input semantics.
  const pending = session.processSemanticBatch(input(' '.repeat(70000) + item.semantic_batches_utf8[0]));
  await entered;
  await assert.rejects(session.semanticResultDescriptor(), { code: 'host_busy' });
  await assert.rejects(session.dispose(), { code: 'host_busy' });
  session.cancel(); release();
  const receipt = await pending;
  assert.equal(receipt.state, 'cancelled');
  const result = JSON.parse(await readAll((...args) => session.readSemanticResult(...args), receipt.result));
  assert.equal(result.state, 'cancelled');
  await assert.rejects(session.acceptRenderConfiguration(input(item.render_configuration_utf8)), { code: 'host_sequence_invalid' });
  await session.dispose(); await host.dispose();
});


test('typed callback failures cannot impersonate recoverable domain/admission errors', async () => {
  const item = fixture.cases[0];
  for (const point of ['seal', 'update', 'yield']) {
    const host = createShadowTestPorts(); let armed = false;
    const injected = async () => { throw new ShadowHostFailure('host_scope_unsupported'); };
    const ports = { ...host.ports,
      sha256: { ...host.ports.sha256, update: (...args) => point === 'update' && armed ? injected() : host.ports.sha256.update(...args) },
      spool: { ...host.ports.spool, seal: (...args) => point === 'seal' && armed ? injected() : host.ports.spool.seal(...args) },
      yieldToHost: () => point === 'yield' && armed ? injected() : host.ports.yieldToHost(),
    };
    const session = createAndroidFrozenDailyShadowSession(ports);
    await session.acceptSemanticConfiguration(input(item.semantic_configuration_utf8)); armed = true;
    await assert.rejects(session.processSemanticBatch(input(' '.repeat(70000) + item.semantic_batches_utf8[0])), { code: 'host_unavailable' });
    await assert.rejects(session.semanticResultDescriptor(), { code: 'host_disposed' });
    assert.equal(host.inspection().spools.length, 0); assert.equal(host.inspection().hashCount, 0);
    await host.dispose();
  }
});

test('Buffer inputs are owned before asynchronous processing', async () => {
  const item = fixture.cases[0]; const host = createShadowTestPorts();
  const session = createAndroidFrozenDailyShadowSession(host.ports);
  async function mutateAfterCall(text, invoke) {
    const bytes = input(text); const pending = invoke(bytes); bytes.fill(0); return pending;
  }
  try {
    await mutateAfterCall(item.semantic_configuration_utf8, bytes => session.acceptSemanticConfiguration(bytes));
    for (const text of item.semantic_batches_utf8) await mutateAfterCall(text, bytes => session.processSemanticBatch(bytes));
    assert.deepEqual(await readAll((...args) => session.readSemanticResult(...args), await session.semanticResultDescriptor()), input(item.semantic_result_utf8));
    await mutateAfterCall(item.render_configuration_utf8, bytes => session.acceptRenderConfiguration(bytes));
    for (const text of item.render_batches_utf8) await mutateAfterCall(text, bytes => session.processRenderBatch(bytes));
    assert.ok(Object.isFrozen(await session.finish()));
    assert.ok(Object.isFrozen(await session.artifactDescriptor(0)));
  } finally { await session.dispose(); await host.dispose(); }
});

test('cancellation after domain completion preserves completed semantic bytes', async () => {
  const item = fixture.cases[0]; const host = createShadowTestPorts();
  let entered; let release;
  const ready = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const ports = { ...host.ports, spool: { ...host.ports.spool, async append(...args) {
    entered(); await gate; return host.ports.spool.append(...args);
  } } };
  const session = createAndroidFrozenDailyShadowSession(ports);
  try {
    await session.acceptSemanticConfiguration(input(item.semantic_configuration_utf8));
    const pending = session.processSemanticBatch(input(item.semantic_batches_utf8[0]));
    await ready; session.cancel(); release();
    const receipt = await pending; assert.equal(receipt.state, 'completed');
    assert.deepEqual(await readAll((...args) => session.readSemanticResult(...args), receipt.result), input(item.semantic_result_utf8));
    await assert.rejects(session.acceptRenderConfiguration(input(item.render_configuration_utf8)), { code: 'host_cancelled' });
  } finally { await session.dispose(); await host.dispose(); }
});

test('disposal continues after a failed release and retries only retained owned capabilities', async () => {
  const item = fixture.cases[0]; const host = createShadowTestPorts(); let failDrop = true;
  const ports = { ...host.ports, spool: { ...host.ports.spool, async drop(...args) {
    if (failDrop) throw new Error('synthetic release failure'); return host.ports.spool.drop(...args);
  } } };
  const session = createAndroidFrozenDailyShadowSession(ports);
  await semantic(session, item);
  await assert.rejects(session.dispose(), { code: 'host_unavailable' });
  await assert.rejects(session.semanticResultDescriptor(), { code: 'host_disposed' });
  assert.equal(host.inspection().spools.length, 1);
  failDrop = false; await session.dispose(); await session.dispose();
  assert.equal(host.inspection().spools.length, 0); await host.dispose();
});
