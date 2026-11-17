import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createShadowTestPorts } from './shadow-ports.mjs';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const operation = 'android_frozen_v4_daily_overwrite_shadow';
const messages = {
  host_sequence_invalid: 'shadow input sequence is invalid',
  host_limit_exceeded: 'shadow operation exceeds a limit',
  host_digest_mismatch: 'shadow input digest does not match',
  host_busy: 'shadow operation is busy',
  host_disposed: 'shadow operation is disposed',
  host_cancelled: 'shadow operation is cancelled',
  host_unavailable: 'shadow host is unavailable',
  host_scope_unsupported: 'shadow operation is unsupported'
};
function command(op, fields = {}) {
  return {
    version: 1,
    op,
    ...fields
  };
}
async function exchange(control, request, chunkBase64 = '') {
  const response = await control.execute(typeof request === 'string' ? request : JSON.stringify(request), chunkBase64);
  assert.equal(typeof response, 'string');
  assert.ok(Buffer.byteLength(response) <= 98304, 'transport response stays under frozen UTF-8 cap');
  assert.equal(Buffer.from(response).toString(), response, 'response is well-formed UTF-16/UTF-8');
  assert.ok(!response.includes('sha256:'), 'native SHA capability never crosses transport');
  assert.ok(!response.includes('spool:'), 'native storage capability never crosses transport');
  const envelope = JSON.parse(response);
  assert.deepEqual(Object.keys(envelope), envelope.ok ? ['ok', 'result'] : ['ok', 'error']);
  return envelope;
}
async function success(control, request, chunk = '') {
  const response = await exchange(control, request, chunk);
  assert.equal(response.ok, true, JSON.stringify(response));
  return response.result;
}
async function failure(control, request, code, stage = 'host', message = messages[code], chunk = '') {
  const response = await exchange(control, request, chunk);
  assert.deepEqual(response, {
    ok: false,
    error: {
      stage,
      code,
      message
    }
  });
  return response.error;
}
async function open(control, selectedOperation = operation) {
  assert.deepEqual(await success(control, command('open', {
    operation: selectedOperation
  })), {
    interfaceVersion: 1
  });
}
async function begin(control, kind, content, ordinal = 0, sha256 = digest(content)) {
  const result = await success(control, command('beginInput', {
    kind,
    ordinalDecimal: String(ordinal),
    byteCountDecimal: String(content.length),
    sha256
  }));
  assert.match(result.upload, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(result), ['upload', 'acceptedOffsetDecimal']);
  assert.equal(result.acceptedOffsetDecimal, '0');
  return result.upload;
}
async function append(control, upload, offset, chunk) {
  assert.ok(chunk.length <= 65536);
  assert.deepEqual(await success(control, command('appendInput', {
    upload,
    offsetDecimal: String(offset)
  }), chunk.toString('base64')), {
    acceptedOffsetDecimal: String(offset + chunk.length)
  });
}
async function upload(control, kind, input, ordinal = 0, chunkSize = 65536) {
  const content = Buffer.from(input);
  const token = await begin(control, kind, content, ordinal);
  for (let offset = 0; offset < content.length; offset += chunkSize) {
    await append(control, token, offset, content.subarray(offset, offset + chunkSize));
  }
  return success(control, command('commitInput', {
    upload: token
  }));
}
async function readAll(control, op, descriptor, fields = {}, chunkSize = 65536) {
  const chunks = [],
    length = Number(descriptor.byteCountDecimal);
  for (let offset = 0; offset < length;) {
    const result = await success(control, command(op, {
      ...fields,
      offsetDecimal: String(offset),
      maximumBytes: chunkSize
    }));
    assert.equal(result.offsetDecimal, String(offset));
    const chunk = Buffer.from(result.chunkBase64, 'base64');
    assert.equal(chunk.toString('base64'), result.chunkBase64);
    assert.ok(chunk.length > 0 && chunk.length <= chunkSize);
    chunks.push(chunk);
    offset += chunk.length;
  }
  const result = Buffer.concat(chunks);
  assert.equal(result.length, length);
  assert.equal(digest(result), descriptor.sha256);
  assert.deepEqual(await success(control, command(op, {
    ...fields,
    offsetDecimal: String(length),
    maximumBytes: 1
  })), {
    offsetDecimal: String(length),
    chunkBase64: ''
  });
  return result;
}
async function captureSemantic(control, item) {
  assert.equal(await upload(control, 'semantic_configuration', item.semantic_configuration_utf8), null);
  for (const [ordinal, batch] of item.semantic_batches_utf8.entries()) {
    const receipt = await upload(control, 'semantic_batch', batch, ordinal);
    assert.equal(receipt.state, 'completed');
    assert.equal(receipt.nextBatchIndex, ordinal + 1);
  }
}
async function dispose(control, host) {
  assert.equal(await success(control, command('disposeSession')), null);
  assert.equal(await success(control, command('disposeSession')), null);
  assert.equal(host.inspection().hashCount, 0);
  assert.equal(host.inspection().spools.length, 0);
  await host.dispose();
}
export async function assertCapturedControlCase(createDailyShadowControl, item, selectedOperation = operation) {
  assert.equal(item.capture_count, 1);
  const host = createShadowTestPorts(),
    control = createDailyShadowControl(host.ports);
  try {
    await open(control, selectedOperation);
    // Tiny chunks cross UTF-8 scalar boundaries without exposing strings to the domain.
    assert.equal(await upload(control, 'semantic_configuration', item.semantic_configuration_utf8, 0, 7), null);
    for (const [ordinal, batch] of item.semantic_batches_utf8.entries()) {
      const receipt = await upload(control, 'semantic_batch', batch, ordinal, 113);
      const finalBatch = ordinal === item.semantic_batches_utf8.length - 1;
      assert.equal(JSON.parse(batch).final_batch, finalBatch, 'immutable batch explicitly declares intermediate/final frontier');
      assert.equal(receipt.state, finalBatch ? 'completed' : 'processing');
      assert.equal(receipt.nextBatchIndex, ordinal + 1);
      const descriptor = await success(control, command('semanticDescriptor'));
      assert.deepEqual(descriptor, receipt.result);
      const semanticBytes = await readAll(control, 'readSemanticResult', descriptor, {}, 71);
      if (finalBatch) assert.deepEqual(semanticBytes, Buffer.from(item.semantic_result_utf8));
      else {
        const progress = JSON.parse(semanticBytes);
        const configuration = JSON.parse(item.semantic_configuration_utf8);
        assert.equal(progress.schema, 'healthmd.semantic_result');
        assert.equal(progress.session_id, configuration.session_id);
        assert.equal(progress.state, 'processing');
        assert.equal(progress.next_batch_index, ordinal + 1);
        // Incumbent SemanticSession::process_batch returns empty projections until final reduction.
        assert.deepEqual(progress.days, []);
        assert.deepEqual(progress.retained_extensions, []);
      }
    }
    assert.equal(await upload(control, 'render_configuration', item.render_configuration_utf8, 0, 19), null);
    for (const [ordinal, batch] of item.render_batches_utf8.entries()) {
      assert.deepEqual(await upload(control, 'render_batch', batch, ordinal, 227), {
        nextBatchIndex: ordinal + 1,
        finalBatchAccepted: true
      });
    }
    const expected = JSON.parse(item.artifact_plan_utf8);
    assert.deepEqual(await success(control, command('finishPlan')), {
      schema: expected.schema,
      artifactPlanVersion: expected.artifact_plan_version,
      requestId: expected.request_id,
      sessionId: expected.session_id,
      profile: expected.profile,
      artifactCount: expected.items.length,
      totalByteCountDecimal: String(expected.total_byte_count)
    });
    for (const [index, original] of expected.items.entries()) {
      const descriptor = await success(control, command('artifactDescriptor', {
        index
      }));
      assert.deepEqual(descriptor, {
        artifactId: original.artifact_id,
        relativePath: original.relative_path,
        mediaType: original.media_type,
        writeMode: original.write_mode,
        byteCountDecimal: String(original.byte_count),
        sha256: original.sha256
      });
      assert.deepEqual(await readAll(control, 'readArtifact', descriptor, {
        index
      }, 79), Buffer.from(original.content_base64, 'base64'));
    }
    control.cancel(); // Final artifact readout is immutable even after cancellation.
    assert.equal((await success(control, command('artifactDescriptor', {
      index: 0
    }))).artifactId, expected.items[0].artifact_id);
  } finally {
    await dispose(control, host);
  }
}
export { operation, messages, command, exchange, success, failure, open, begin, append, upload, readAll, dispose };
