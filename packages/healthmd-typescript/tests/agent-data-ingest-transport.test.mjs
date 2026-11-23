import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareAgentDataIngestRequest } from '../dist/operations/agent-data-ingest-transport.js';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const runner = dist + '/desktop/internal/private-agent-data-runner.mjs';
const digest = value => createHash('sha256').update(value).digest('hex');
const native = readFileSync(new URL('./fixtures/agent-data-ingest-transport-native-v1.json', import.meta.url));
assert.equal(digest(native), '47a25caa26ad59396c9ceabe49fabe653f9954ed5e39f20765e4270e1c6a662b');
const reasons = { 200: 'OK', 400: 'Bad Request', 404: 'Not Found', 405: 'Method Not Allowed',
  413: 'Payload Too Large', 415: 'Unsupported Media Type' };

function compareProjection(row, projection) {
  const { readLength, ...result } = projection;
  assert.equal(readLength, row.read_length);
  const expected = Buffer.from(row.native_wire_base64, 'base64');
  if (row.dispatch !== undefined) {
    // Native provides the committed receipt or integrity refusal. This seam
    // compares the exact independently framed bytes before store dispatch.
    assert.deepEqual(result, { kind: 'upload', ...row.dispatch });
    return;
  }
  if (expected.byteLength === 0) {
    assert.deepEqual(result, { kind: 'closed' });
    return;
  }
  const [status, body] = result.kind === 'transport_error' ? [result.status, result.body] : [200, {
    outcome: 'rejected', rejection: { code: result.code },
    schema: 'healthmd.agent_ingest_response', schema_version: 1,
  }];
  assert.ok(['transport_error', 'manifest_refusal'].includes(result.kind));
  const json = JSON.stringify(body);
  const wire = `HTTP/1.1 ${status} ${reasons[status]}\r\nContent-Length: ${Buffer.byteLength(json)}\r\n` +
    `Connection: close\r\nContent-Type: application/json\r\n\r\n${json}`;
  assert.deepEqual(Buffer.from(wire), expected);
}

for (const row of JSON.parse(native).cases) {
  const { method, path, headers, body_base64, leading_spaces } = row.request;
  const body = Buffer.concat([Buffer.alloc(leading_spaces, ' '), Buffer.from(body_base64, 'base64')]);

  test(`Agent Data ingest transport matches stock Rust for ${row.name}`, async () => {
    let readLength = null;
    const result = await prepareAgentDataIngestRequest({ method, path, headers, async readBody(length) {
      assert.equal(readLength, null, 'a request reads its body at most once');
      readLength = length;
      return body.length < length ? undefined : body.subarray(0, length);
    } }, async () => {});
    const projection = result.kind === 'upload' ? {
      kind: result.kind, manifestSha256: result.manifest.sha256, manifestByteCount: result.manifest.byteCount,
      artifactSha256: digest(result.artifact), artifactByteCount: result.artifact.byteLength,
    } : result;
    compareProjection(row, { ...projection, readLength });

    const input = [
      { probe: 1 }, { version: 1, role: 'ingest_transport_compare' },
      { method, path, headers, body: body.toString('base64') }, { close: true },
    ].map(value => JSON.stringify(value)).join('\n') + '\n';
    const child = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${dist}`, runner], {
      input, encoding: 'utf8', env: { PATH: '' }, timeout: 10_000,
    });
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
    assert.equal(child.stderr, '');
    const [probe, framed] = child.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(probe.version, 1);
    compareProjection(row, framed);
  });
}
