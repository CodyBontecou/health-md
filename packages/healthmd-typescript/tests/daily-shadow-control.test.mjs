import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
const built = process.env.HEALTHMD_CONTROL_OUT_DIR ? pathToFileURL(process.env.HEALTHMD_CONTROL_OUT_DIR.replace(/\/$/, '') + '/') : new URL('../dist/', import.meta.url);
const {
  createDailyShadowControl
} = await import(new URL('operations/daily-shadow-control.js', built));
const fixtureBytes = readFileSync(new URL('./fixtures/android-frozen-native-capture-v1.json', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(digest(fixtureBytes), '43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92');
const fixture = JSON.parse(fixtureBytes);
import { assertCapturedControlCase, operation, messages, command, exchange, success, failure, open, begin, append, upload, readAll, dispose } from './helpers/daily-shadow-driver.mjs';
test('actual Kotlin capture-once corpus traverses bounded control uploads to exact semantic and four-artifact readout', async () => {
  assert.equal(fixture.cases.length, 2);
  for (const item of fixture.cases) await assertCapturedControlCase(createDailyShadowControl, item);
  // New derived scenario, independently captured from the public Rust oracle;
  // no native fixture bytes or expected artifact contents are changed.
  const item = fixture.cases[0],
    expected = JSON.parse(item.artifact_plan_utf8);
  const rustArtifactIds = ['d57f61bb67938472a9e978849686b38a0968bbbbd14bbe93fa8f5d41de13ff32', '5e613a7c560150d8dfdd3674c90c6f249af0c295216cfedf64c76c56ad4ca0b4', 'e3b23a36c7669d42fa5a0e7539d7f4045fc48017242c1e1e43f8f3f7662d29d6', '18355ede45be3f967ba29e090254164973aa7afecbd17d9e336796091d02621f'];
  const config = JSON.parse(item.render_configuration_utf8),
    originalBase = config.paths.base_directory;
  config.paths.base_directory = '"'.repeat(4076);
  const host = createShadowTestPorts(),
    control = createDailyShadowControl(host.ports);
  try {
    await open(control);
    assert.equal(await upload(control, 'semantic_configuration', item.semantic_configuration_utf8), null);
    for (const [ordinal, batch] of item.semantic_batches_utf8.entries()) await upload(control, 'semantic_batch', batch, ordinal);
    assert.equal(await upload(control, 'render_configuration', JSON.stringify(config)), null);
    for (const [ordinal, batch] of item.render_batches_utf8.entries()) await upload(control, 'render_batch', batch, ordinal);
    assert.equal((await success(control, command('finishPlan'))).artifactCount, 4);
    for (const [index, original] of expected.items.entries()) {
      const response = await exchange(control, command('artifactDescriptor', {
        index
      }));
      assert.equal(response.ok, true);
      const encoded = Buffer.byteLength(JSON.stringify(response));
      assert.ok(encoded > 8192 && encoded <= 9216, `complete escaped descriptor${index} must fit clarified9KiBcap`);
      const descriptor = response.result;
      assert.deepEqual(descriptor, {
        artifactId: rustArtifactIds[index],
        relativePath: config.paths.base_directory + '/' + original.relative_path.slice(originalBase.length + 1),
        mediaType: original.media_type,
        writeMode: original.write_mode,
        byteCountDecimal: String(original.byte_count),
        sha256: original.sha256
      });
      assert.ok(Buffer.byteLength(descriptor.relativePath) <= 4096);
      if (index === 1) assert.equal(Buffer.byteLength(descriptor.relativePath), 4096);
      assert.deepEqual(await readAll(control, 'readArtifact', descriptor, {
        index
      }), Buffer.from(original.content_base64, 'base64'));
    }
  } finally {
    await dispose(control, host);
  }
});
test('closed control grammar denies duplicate, unknown, inherited, malformed and oversized inputs without phase mutation', async () => {
  const host = createShadowTestPorts(),
    control = createDailyShadowControl(host.ports);
  try {
    const invalid = ['', 'null', '[]', '{}', '{invalid', '{"version":1,"version":1,"op":"open","operation":"' + operation + '"}', '{"version":1,"op":"open","op":"open","operation":"' + operation + '"}', JSON.stringify(command('open', {
      operation,
      extra: true
    })), '{"version":1,"op":"open","operation":"' + operation + '","constructor":0}', '{"version":1,"op":"open","operation":"' + operation + '","toString":0}', '{"version":1,"op":"open","operation":"' + operation + '","__proto__":0}', JSON.stringify(command('unknown')), JSON.stringify({
      version: '1',
      op: 'open',
      operation
    }), JSON.stringify({
      version: 2,
      op: 'open',
      operation
    }), '{"version":1.0,"op":"open","operation":"' + operation + '"}', '{"version":1e0,"op":"open","operation":"' + operation + '"}', '{"version":1,"op":"open","operation":"\ud800"}', '{"version":1,"op":"open","operation":"\\ud800"}'];
    for (const value of invalid) await failure(control, value, 'host_sequence_invalid');
    await failure(control, ' '.repeat(1025), 'host_limit_exceeded');
    await failure(control, 'é'.repeat(513), 'host_limit_exceeded');
    await failure(control, command('open', {
      operation
    }), 'host_sequence_invalid', 'host', messages.host_sequence_invalid, 'TQ==');
    await failure(control, command('open', {
      operation
    }), 'host_limit_exceeded', 'host', messages.host_limit_exceeded, 'A'.repeat(87385));
    await open(control);
    await failure(control, command('open', {
      operation
    }), 'host_sequence_invalid');
    await failure(control, command('finishPlan'), 'host_sequence_invalid');
    for (const fields of [{
      index: -1
    }, {
      index: 1.1
    }, {
      index: 4294967296
    }, {
      index: '0'
    }]) {
      await failure(control, command('artifactDescriptor', fields), 'host_sequence_invalid');
    }
  } finally {
    await dispose(control, host);
  }
});
test('canonical base64, offsets and incomplete commits are transactional and preserve the active upload', async () => {
  const host = createShadowTestPorts(),
    control = createDailyShadowControl(host.ports);
  try {
    await open(control);
    const content = Buffer.from(fixture.cases[0].semantic_configuration_utf8),
      token = await begin(control, 'semantic_configuration', content);
    for (const chunk of ['A', 'A===', '====', 'AA=A', 'TQ=', 'TQ===', 'TQ==\n', ' TQ==', 'TR==', 'TWF=', 'TQ-_', 'éééé']) {
      await failure(control, command('appendInput', {
        upload: token,
        offsetDecimal: '0'
      }), 'host_sequence_invalid', 'host', messages.host_sequence_invalid, chunk);
    }
    await failure(control, command('appendInput', {
      upload: token,
      offsetDecimal: '0'
    }), 'host_limit_exceeded', 'host', messages.host_limit_exceeded, Buffer.alloc(65537).toString('base64'));
    for (const offsetDecimal of ['00', '-1', '1', '1e0', '+0', '9007199254740992', '0\n', '0\r', '0\u2028', '0\u2029']) {
      await failure(control, command('appendInput', {
        upload: token,
        offsetDecimal
      }), 'host_sequence_invalid', 'host', messages.host_sequence_invalid, content.subarray(0, 1).toString('base64'));
    }
    await failure(control, command('commitInput', {
      upload: token
    }), 'host_sequence_invalid');
    const split = Math.floor(content.length / 2);
    await append(control, token, 0, content.subarray(0, split));
    await failure(control, command('commitInput', {
      upload: token
    }), 'host_sequence_invalid');
    await failure(control, command('appendInput', {
      upload: token,
      offsetDecimal: '0'
    }), 'host_sequence_invalid', 'host', messages.host_sequence_invalid, 'TQ==');
    await append(control, token, split, content.subarray(split));
    assert.equal(await success(control, command('commitInput', {
      upload: token
    })), null);
    await failure(control, command('commitInput', {
      upload: token
    }), 'host_sequence_invalid');
    assert.equal((await upload(control, 'semantic_batch', fixture.cases[0].semantic_batches_utf8[0])).state, 'completed');
  } finally {
    await dispose(control, host);
  }
});
test('input size, ordinal, digest and token ownership failures cannot advance the domain frontier', async () => {
  const host = createShadowTestPorts(),
    otherHost = createShadowTestPorts();
  const control = createDailyShadowControl(host.ports),
    other = createDailyShadowControl(otherHost.ports);
  try {
    await open(control);
    await open(other);
    const content = Buffer.from(fixture.cases[0].semantic_configuration_utf8);
    const base = {
      kind: 'semantic_configuration',
      ordinalDecimal: '0',
      byteCountDecimal: String(content.length),
      sha256: digest(content)
    };
    for (const delta of [{
      ordinalDecimal: '00'
    }, {
      ordinalDecimal: '1'
    }, {
      ordinalDecimal: '4294967296'
    }, {
      byteCountDecimal: '-1'
    }, {
      byteCountDecimal: '00'
    }, {
      sha256: 'A'.repeat(64)
    }, {
      kind: 'unknown'
    }, {
      ordinalDecimal: '0\n'
    }, {
      byteCountDecimal: String(content.length) + '\n'
    }, {
      sha256: 'a'.repeat(64) + '\n'
    }]) {
      await failure(control, command('beginInput', {
        ...base,
        ...delta
      }), 'host_sequence_invalid');
    }
    await failure(control, command('beginInput', {
      ...base,
      byteCountDecimal: '262145'
    }), 'host_limit_exceeded');
    const token = await begin(control, 'semantic_configuration', content, 0, '0'.repeat(64));
    const foreign = await begin(other, 'semantic_configuration', content);
    assert.notEqual(token, foreign);
    await failure(control, command('appendInput', {
      upload: foreign,
      offsetDecimal: '0'
    }), 'host_sequence_invalid', 'host', messages.host_sequence_invalid, 'TQ==');
    await failure(control, command('abortInput', {
      upload: foreign
    }), 'host_sequence_invalid');
    await append(control, token, 0, content);
    await failure(control, command('commitInput', {
      upload: token
    }), 'host_digest_mismatch');
    await failure(control, command('commitInput', {
      upload: token
    }), 'host_sequence_invalid');
    const replacement = await begin(control, 'semantic_configuration', content);
    assert.notEqual(replacement, token);
    assert.notEqual(replacement, foreign);
    await failure(control, command('abortInput', {
      upload: token
    }), 'host_sequence_invalid');
    await append(control, replacement, 0, content);
    assert.equal(await success(control, command('commitInput', {
      upload: replacement
    })), null);
    await failure(control, command('beginInput', {
      ...base,
      kind: 'semantic_batch',
      byteCountDecimal: '1048577'
    }), 'host_limit_exceeded');
    await failure(control, command('beginInput', {
      ...base,
      kind: 'semantic_batch',
      ordinalDecimal: '1'
    }), 'host_sequence_invalid');
    const batchReceipt = await upload(control, 'semantic_batch', fixture.cases[0].semantic_batches_utf8[0]);
    assert.equal(batchReceipt.state, 'completed');
    await failure(other, command('appendInput', {
      upload: token,
      offsetDecimal: '0'
    }), 'host_sequence_invalid', 'host', messages.host_sequence_invalid, 'TQ==');
    assert.equal(await success(other, command('abortInput', {
      upload: foreign
    })), null);
  } finally {
    await dispose(control, host);
    await dispose(other, otherHost);
  }
});
test('verified ordinary semantic and render errors carry exact stages, consume uploads and preserve retry frontiers', async () => {
  const item = fixture.cases[0],
    host = createShadowTestPorts(),
    control = createDailyShadowControl(host.ports);
  try {
    await open(control);
    let token = await begin(control, 'semantic_configuration', Buffer.from('{invalid'));
    await append(control, token, 0, Buffer.from('{invalid'));
    await failure(control, command('commitInput', {
      upload: token
    }), 'invalid_semantic_config', 'semantic', 'semantic configuration is invalid');
    await failure(control, command('abortInput', {
      upload: token
    }), 'host_sequence_invalid');
    assert.equal(await upload(control, 'semantic_configuration', item.semantic_configuration_utf8), null);
    const wrong = JSON.parse(item.semantic_batches_utf8[0]);
    wrong.batch_index = 1;
    token = await begin(control, 'semantic_batch', Buffer.from(JSON.stringify(wrong)));
    await append(control, token, 0, Buffer.from(JSON.stringify(wrong)));
    await failure(control, command('commitInput', {
      upload: token
    }), 'semantic_sequence_invalid', 'semantic', 'semantic input sequence is invalid');
    await failure(control, command('semanticDescriptor'), 'host_sequence_invalid');
    assert.equal((await upload(control, 'semantic_batch', item.semantic_batches_utf8[0])).state, 'completed');
    const descriptor = await success(control, command('semanticDescriptor'));
    await failure(control, command('beginInput', {
      kind: 'render_configuration',
      ordinalDecimal: '0',
      byteCountDecimal: '262145',
      sha256: '0'.repeat(64)
    }), 'host_limit_exceeded');
    const timezone = JSON.parse(item.render_configuration_utf8);
    timezone.calendar_time_zone = 'Etc/UTC';
    token = await begin(control, 'render_configuration', Buffer.from(JSON.stringify(timezone)));
    await append(control, token, 0, Buffer.from(JSON.stringify(timezone)));
    await failure(control, command('commitInput', {
      upload: token
    }), 'host_scope_unsupported');
    assert.deepEqual(await success(control, command('semanticDescriptor')), descriptor);
    assert.equal(await upload(control, 'render_configuration', item.render_configuration_utf8), null);
    await failure(control, command('beginInput', {
      kind: 'render_batch',
      ordinalDecimal: '0',
      byteCountDecimal: '2097153',
      sha256: '0'.repeat(64)
    }), 'host_limit_exceeded');
    const invalid = JSON.parse(item.render_batches_utf8[0]);
    invalid.days[0].metrics[0].public_value = -1;
    token = await begin(control, 'render_batch', Buffer.from(JSON.stringify(invalid)));
    await append(control, token, 0, Buffer.from(JSON.stringify(invalid)));
    await failure(control, command('commitInput', {
      upload: token
    }), 'render_presentation_mismatch', 'render', 'render presentation does not match semantic output');
    assert.deepEqual(await upload(control, 'render_batch', item.render_batches_utf8[0]), {
      nextBatchIndex: 1,
      finalBatchAccepted: true
    });
    assert.equal((await success(control, command('finishPlan'))).artifactCount, 4);
    await failure(control, command('artifactDescriptor', {
      index: 4
    }), 'host_sequence_invalid');
    for (const fields of [{
      offsetDecimal: '00',
      maximumBytes: 1
    }, {
      offsetDecimal: '0',
      maximumBytes: 0
    }, {
      offsetDecimal: '0',
      maximumBytes: 65537
    }, {
      offsetDecimal: '999999',
      maximumBytes: 1
    }]) {
      await failure(control, command('readSemanticResult', fields), 'host_sequence_invalid');
    }
  } finally {
    await dispose(control, host);
  }
});
test('abort is scoped transport cleanup and nonfinal semantic uploads use exact independent transport/domain ordinals', async () => {
  const item = fixture.cases[0],
    host = createShadowTestPorts(),
    control = createDailyShadowControl(host.ports);
  try {
    await open(control);
    const config = Buffer.from(item.semantic_configuration_utf8);
    const aborted = await begin(control, 'semantic_configuration', config);
    await append(control, aborted, 0, config.subarray(0, 13));
    assert.equal(await success(control, command('abortInput', {
      upload: aborted
    })), null);
    await failure(control, command('appendInput', {
      upload: aborted,
      offsetDecimal: '13'
    }), 'host_sequence_invalid', 'host', messages.host_sequence_invalid, 'TQ==');
    assert.equal(host.inspection().hashCount, 0);
    assert.equal(await upload(control, 'semantic_configuration', config), null);
    const first = JSON.parse(item.semantic_batches_utf8[0]);
    first.final_batch = false;
    first.records = [];
    const progress = await upload(control, 'semantic_batch', JSON.stringify(first));
    assert.equal(progress.state, 'processing');
    assert.equal(progress.nextBatchIndex, 1);
    const prior = await success(control, command('semanticDescriptor'));
    const original = Buffer.from(item.semantic_batches_utf8[0]);
    const token = await begin(control, 'semantic_batch', original, 1);
    await append(control, token, 0, original);
    await failure(control, command('commitInput', {
      upload: token
    }), 'semantic_sequence_invalid', 'semantic', 'semantic input sequence is invalid');
    assert.deepEqual(await success(control, command('semanticDescriptor')), prior);
    const final = JSON.parse(item.semantic_batches_utf8[0]);
    final.batch_index = 1;
    const completed = await upload(control, 'semantic_batch', JSON.stringify(final), 1);
    assert.equal(completed.state, 'completed');
    assert.equal(completed.nextBatchIndex, 2);
    // Distinct two-batch transaction scenario; original capture fixture remains byte-exact in the journey above.
    const expected = {
      ...JSON.parse(item.semantic_result_utf8),
      next_batch_index: 2
    };
    assert.deepEqual(JSON.parse(await readAll(control, 'readSemanticResult', completed.result)), expected);
  } finally {
    await dispose(control, host);
  }
});
test('one in-flight exchange rejects busy calls while synchronous cancellation reaches the real semantic parser', async () => {
  const item = fixture.cases[0],
    host = createShadowTestPorts();
  let block = false,
    entered,
    release,
    yieldCount = 0,
    pending;
  const ready = new Promise(resolve => {
    entered = resolve;
  });
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const ports = {
    ...host.ports,
    async yieldToHost() {
      yieldCount++;
      if (block) {
        entered();
        await gate;
      }
      await host.ports.yieldToHost();
    }
  };
  const control = createDailyShadowControl(ports);
  try {
    await open(control);
    assert.equal(await upload(control, 'semantic_configuration', item.semantic_configuration_utf8), null);
    const content = Buffer.from(' '.repeat(70000) + item.semantic_batches_utf8[0]);
    const token = await begin(control, 'semantic_batch', content);
    for (let offset = 0; offset < content.length; offset += 65536) await append(control, token, offset, content.subarray(offset, offset + 65536));
    block = true;
    pending = exchange(control, command('commitInput', {
      upload: token
    }));
    await ready;
    await failure(control, command('semanticDescriptor'), 'host_busy');
    await failure(control, command('disposeSession'), 'host_busy');
    await failure(control, command('cancelSession'), 'host_busy');
    const before = yieldCount;
    control.cancel();
    assert.equal(yieldCount, before, 'out-of-band cancellation performs no native callbacks');
    block = false;
    release();
    const response = await pending;
    assert.equal(response.ok, true);
    assert.equal(response.result.state, 'cancelled');
    const result = JSON.parse(await readAll(control, 'readSemanticResult', response.result.result));
    assert.equal(result.state, 'cancelled');
    await failure(control, command('finishPlan'), 'host_sequence_invalid');
  } finally {
    block = false;
    release();
    if (pending) await pending;
    await dispose(control, host);
  }
});
test('callback failures sanitize the envelope, retire the controller and clean owned capabilities', async () => {
  const item = fixture.cases[0];
  for (const point of ['seal', 'update']) {
    const host = createShadowTestPorts();
    let unavailable = false;
    const injected = () => {
      throw new Error('synthetic-private-payload-marker');
    };
    const ports = {
      ...host.ports,
      sha256: {
        ...host.ports.sha256,
        async update(...args) {
          if (unavailable && point === 'update') injected();
          return host.ports.sha256.update(...args);
        }
      },
      spool: {
        ...host.ports.spool,
        async seal(...args) {
          if (unavailable && point === 'seal') injected();
          return host.ports.spool.seal(...args);
        }
      }
    };
    const control = createDailyShadowControl(ports);
    try {
      await open(control);
      assert.equal(await upload(control, 'semantic_configuration', item.semantic_configuration_utf8), null);
      const content = Buffer.from(item.semantic_batches_utf8[0]),
        token = await begin(control, 'semantic_batch', content);
      if (point === 'seal') await append(control, token, 0, content);
      unavailable = true;
      if (point === 'seal') await failure(control, command('commitInput', {
        upload: token
      }), 'host_unavailable');else await failure(control, command('appendInput', {
        upload: token,
        offsetDecimal: '0'
      }), 'host_unavailable', 'host', messages.host_unavailable, content.toString('base64'));
      await failure(control, command('semanticDescriptor'), 'host_disposed');
      await failure(control, command('open', {
        operation
      }), 'host_disposed');
      assert.equal(host.inspection().hashCount, 0);
      assert.equal(host.inspection().spools.length, 0);
    } finally {
      unavailable = false;
      await dispose(control, host);
    }
  }
});
test('cancel/dispose lifecycle never reopens owners and drops active incomplete input hashes', async () => {
  const host = createShadowTestPorts(),
    control = createDailyShadowControl(host.ports);
  await open(control);
  const content = Buffer.from(fixture.cases[0].semantic_configuration_utf8);
  const token = await begin(control, 'semantic_configuration', content);
  await append(control, token, 0, content.subarray(0, 9));
  assert.ok(host.inspection().hashCount > 0);
  await dispose(control, host);
  for (const request of [command('open', {
    operation
  }), command('semanticDescriptor'), command('appendInput', {
    upload: token,
    offsetDecimal: '9'
  }), command('cancelSession')]) {
    await failure(control, request, 'host_disposed');
  }
  control.cancel();
  const nextHost = createShadowTestPorts(),
    next = createDailyShadowControl(nextHost.ports);
  try {
    await open(next);
    assert.equal(await success(next, command('cancelSession')), null);
    assert.equal(await upload(next, 'semantic_configuration', content), null);
    const receipt = await upload(next, 'semantic_batch', fixture.cases[0].semantic_batches_utf8[0]);
    assert.equal(receipt.state, 'cancelled');
    assert.equal(JSON.parse(await readAll(next, 'readSemanticResult', receipt.result)).state, 'cancelled');
  } finally {
    await dispose(next, nextHost);
  }
});

test('coarse Android SDK sleep summaries produce exact semantic bytes and four ordered artifacts', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-coarse-sleep-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), '036dd01c92b36bdf6370e1ab6b02ae5a73fe3444d75872314901bac984baced4');
  const item = JSON.parse(raw);
  assert.equal(item.capture_count, 1);
  assert.equal(JSON.parse(item.artifact_plan_utf8).items.length, 4);
  await assertCapturedControlCase(createDailyShadowControl, item);
});

test('Android SDK workout summaries produce exact semantic bytes and four ordered artifacts', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-workout-summary-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), '5ab63924947bb21c35616f97c68b70273a84552f572b2bfe5697997057b82ba2');
  const item = JSON.parse(raw);
  assert.equal(item.capture_count, 1);
  assert.equal(JSON.parse(item.artifact_plan_utf8).items.length, 4);
  await assertCapturedControlCase(createDailyShadowControl, item);
});

test('frozen Android local summaries preserve the native UTC and Los Angeles capture authorities', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-nonautc-local-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), '11190b0c18dde231e9b57eb1f2c032c6a906588ec62cdcd3b993650e1b338381');
  const { cases } = JSON.parse(raw);
  assert.deepEqual(cases.map(item => item.calendar_time_zone), ['UTC', 'America/Los_Angeles']);
  for (const item of cases) {
    assert.equal(item.capture_count, 1);
    const context = JSON.parse(item.capture_context_utf8);
    assert.equal(context.calendarTimeZoneIdentifier, item.calendar_time_zone);
    assert.equal(context.sleepDayAttribution, 'night_begins');
    assert.equal(JSON.parse(item.semantic_configuration_utf8).calendar_time_zone, item.calendar_time_zone);
    assert.equal(JSON.parse(item.render_configuration_utf8).calendar_time_zone, item.calendar_time_zone);
    assert.equal(JSON.parse(item.artifact_plan_utf8).items.length, 4);
    await assertCapturedControlCase(createDailyShadowControl, item);
  }
});

test('historical Android JSON keeps the exact native summary and legacy step sample', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-step-detail-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), '8184ed6e9b5a4dafa9bfbbc0f5ff2acf23ddc4b90b10230d1e158b2bd94ecce1');
  const { cases } = JSON.parse(raw);
  assert.deepEqual(cases.map(item => item.id), ['steps-summary-control', 'steps-granular']);
  for (const item of cases) {
    assert.equal(item.all_incumbent_artifact_bytes_match, true);
    const artifacts = JSON.parse(item.artifact_plan_utf8).items;
    assert.equal(artifacts.length, 1);
    const [artifact] = artifacts;
    assert.equal(artifact.media_type, 'application/json');
    const rendered = JSON.parse(Buffer.from(artifact.content_base64, 'base64'));
    assert.equal('stepSamples' in rendered.activity, item.id === 'steps-granular');
    await assertCapturedControlCase(createDailyShadowControl, item);
  }
});

test('historical Android grouped detail preserves all four native artifact formats', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-grouped-detail-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), 'a7af6e5fd367776f99ae7d3e3b579babbc7c3fb60d9c97a1cb9c7ffe34f7966a');
  const { cases } = JSON.parse(raw);
  assert.deepEqual(cases.map(item => item.id), ['full-day-summary-control', 'full-day-granular']);
  for (const item of cases) {
    assert.equal(item.all_incumbent_artifact_bytes_match, true);
    const plan = JSON.parse(item.artifact_plan_utf8);
    assert.deepEqual(plan.items.map(artifact => artifact.relative_path.split('.').at(-1)), ['md', 'md', 'json', 'csv']);
    await assertCapturedControlCase(createDailyShadowControl, item);
  }
});

test('historical Android fidelity variants and rich workouts preserve all four native formats', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-rich-detail-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), '9eb66f60df9826c594ae2db2565abd920366a66c81226af9086b27f8501560d1');
  const { cases } = JSON.parse(raw);
  assert.deepEqual(cases.map(item => item.id), ['fidelity-default', 'fidelity-android-aliases', 'workout-summary', 'workout-granular']);
  for (const item of cases) {
    assert.equal(item.all_incumbent_artifact_bytes_match, true);
    const plan = JSON.parse(item.artifact_plan_utf8);
    assert.deepEqual(plan.items.map(artifact => artifact.relative_path.split('.').at(-1)), ['md', 'md', 'json', 'csv']);
    await assertCapturedControlCase(createDailyShadowControl, item);
  }
});

test('Berlin frozen-v4 mixed sleep detail preserves exact local formats and native clock', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-mixed-policy-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), 'd8adcd2693ce8b3acf6100840665ed69460ec933f02afbbe598dde413d7ab507');
  const { cases } = JSON.parse(raw);
  const formats = {
    'sleep-detailed-all-formats': ['md', 'md', 'json', 'csv'],
    'heart-summary-json-csv': ['json', 'csv'],
    'sleep-sessions-markdown-bases': ['md', 'md'],
    'berlin-global-detail-json-control': ['json'],
  };
  assert.deepEqual(cases.map(item => item.id), Object.keys(formats));
  for (const item of cases) {
    assert.equal(item.all_incumbent_artifact_bytes_match, true);
    const plan = JSON.parse(item.artifact_plan_utf8);
    assert.deepEqual(plan.items.map(artifact => artifact.relative_path.split('.').at(-1)), formats[item.id]);
    assert.equal(JSON.parse(item.semantic_configuration_utf8).calendar_time_zone, 'Europe/Berlin');
    assert.equal(JSON.parse(item.render_configuration_utf8).calendar_time_zone, 'Europe/Berlin');
    await assertCapturedControlCase(createDailyShadowControl, item);
  }
});
