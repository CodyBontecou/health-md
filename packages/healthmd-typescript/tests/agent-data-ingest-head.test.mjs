import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  classifyAgentDataIngestListener, prepareAgentDataIngestHttpRequest,
} from '../dist/operations/agent-data-ingest-head.js';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const runner = dist + '/desktop/internal/private-agent-data-runner.mjs';
const digest = value => createHash('sha256').update(value).digest('hex');
const bytes = readFileSync(new URL('./fixtures/agent-data-ingest-head-native-v1.json', import.meta.url));
assert.equal(digest(bytes), '6e333977757508465a947ab6da60acb4da9a451953f7f5ff7b5a4db7f4b28b6d');
const native = JSON.parse(bytes);
const reasons = { 200: 'OK', 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
  413: 'Payload Too Large', 415: 'Unsupported Media Type' };
const messages = new Map([
  ['healthmd: the Agent Data database path must be absolute\n', 'relative_database_path'],
  ['healthmd: the ingestion gateway must bind to loopback; terminate TLS in a co-resident reverse proxy\n', 'non_loopback_bind'],
  ['healthmd: the unauthenticated ingestion gateway accepts only loopback Host and Origin values\n', 'unauthenticated_remote_policy'],
]);

function installed(policy, request) {
  const input = [
    { probe: 1 }, { version: 1, role: 'ingest_http_head_compare' },
    { policy, request: request === null ? null : request.toString('base64') }, { close: true },
  ].map(value => JSON.stringify(value)).join('\n') + '\n';
  const child = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${dist}`, runner], {
    input, encoding: 'utf8', env: { PATH: '' }, timeout: 10_000,
  });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.equal(child.stderr, '');
  const [probe, result, extra] = child.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(probe.version, 1);
  assert.equal(extra, undefined);
  return result;
}

const malformed = { code: 'bad_request', message: 'the ingestion request could not be parsed; v1 accepts HTTP/1.1 requests only' };
function headerResponse(status, json) {
  const body = json === undefined ? '' : JSON.stringify(json);
  const media = json === undefined ? '' : 'Content-Type: application/json\r\n';
  return Buffer.from(`HTTP/1.1 ${status} ${reasons[status]}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n` +
    `Connection: close\r\n${media}\r\n${body}`);
}

function assertResponse(row, response) {
  if (row.dispatch !== undefined) {
    assert.deepEqual(response, { kind: 'upload', ...row.dispatch });
    return;
  }
  const { kind } = response;
  assert.ok(['closed', 'malformed', 'forbidden', 'transport_error', 'manifest_refusal'].includes(kind));
  let wire;
  if (kind === 'closed') wire = Buffer.alloc(0);
  else if (kind === 'malformed') wire = headerResponse(400, malformed);
  else if (kind === 'forbidden') wire = headerResponse(403);
  else if (kind === 'transport_error') wire = headerResponse(response.status, response.body);
  else wire = headerResponse(200, { outcome: 'rejected', rejection: { code: response.code },
    schema: 'healthmd.agent_ingest_response', schema_version: 1 });
  assert.deepEqual(wire, Buffer.from(row.native_wire_base64, 'base64'));
}

for (const row of native.startup) {
  test(`Ingest listener matches native startup policy for ${row.name}`, async () => {
    const listener = messages.get(row.stderr);
    assert.ok(listener);
    assert.equal(classifyAgentDataIngestListener(row.policy), listener);
    assert.deepEqual(installed(row.policy, null), { listener });
    const probe = Buffer.from('GET /wrong HTTP/1.1\r\nHost: localhost\r\n\r\n');
    const result = await prepareAgentDataIngestHttpRequest(probe, row.policy,
      () => assert.fail('started reading a request before listener admission'), async () => {});
    assert.deepEqual(result, { kind: 'listener_refusal', listener });
    assert.deepEqual(installed(row.policy, probe), { listener });
  });
}

for (const row of native.requests) {
  test(`Ingest HTTP head matches native gateway for ${row.name}`, async () => {
    const request = Buffer.concat(row.request.flatMap(([piece, count]) => Array(count).fill(Buffer.from(piece, 'base64'))));
    assert.equal(classifyAgentDataIngestListener(row.policy), 'loopback_configuration');
    const response = await prepareAgentDataIngestHttpRequest(
      request, row.policy, value => Buffer.from(value).toString('utf8'), async () => {},
    );
    const projection = response.kind === 'upload' ? {
      kind: response.kind, manifestSha256: response.manifest.sha256,
      manifestByteCount: response.manifest.byteCount, artifactSha256: digest(response.artifact),
      artifactByteCount: response.artifact.byteLength,
    } : response;
    assertResponse(row, projection);
    const shadow = installed(row.policy, request);
    assert.equal(shadow.listener, 'loopback_configuration');
    assertResponse(row, shadow.result);
  });
}
