import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ingestFreshCompleteAppleV8MalformedUpload } from '../dist/operations/agent-data-ingest-fresh.js';
import { writeDesktopJson } from '../dist/desktop/json.js';

const fixtures = new URL('../../../apps/cli/tests/typescript-host/agent-data/ingest-malformed/', import.meta.url);
const load = name => readFileSync(new URL(name, fixtures));
const manifest = load('manifest.json');
const source = JSON.parse(manifest);
const malformed = load('day.json');
const expected = load('receipt.json');
const sha256 = value => createHash('sha256').update(value).digest('hex');
assert.equal(sha256(malformed), 'b80045610cc0ee65895580163f0e8d67fef9777e2f05cb171158fac3ba1dcba1');
assert.equal(sha256(expected), 'bf0713ce24aecf1bd6641390e9c4992a2db2fabec7740c1670f3513ee62c56aa');

function scopedPorts(body = malformed, request = source) {
  const calls = [];
  return { calls, ports: {
    async readManifest() { calls.push('manifest'); return Buffer.from(JSON.stringify(request)); },
    async readArtifactByteCount() { calls.push('length'); return String(body.length); },
    async hashArtifact() { calls.push('native digest'); return sha256(body); },
    async readVerifiedArtifact() { calls.push('owned bytes'); return body; },
    async hashIndexInput(bytes) { calls.push('payload digest'); assert.deepEqual(Buffer.from(bytes), body); return sha256(bytes); },
    async yieldToHost() {},
    async promoteCompleteFresh(input, index) {
      calls.push('promote');
      assert.equal(input.ownerDate, request.owner_date);
      assert.deepEqual(index, {
        artifact: { artifact_id: request.sha256, relative_path: 'ingest/' + request.sha256,
          byte_count_decimal: String(request.byte_count), media_type: request.media_type,
          physical_format: request.physical_format, capture_status: request.completeness.type,
          schemas: [{ schema: request.artifact_schema, schema_version_decimal: String(request.artifact_schema_version) }],
          detail_levels: [], record_count_decimal: '0' },
        records: [],
      });
      return { ownerDate: input.ownerDate, revisionId: request.sha256, byteCountDecimal: input.byteCountDecimal,
        completeRevisionPresent: true, partialRevisionPresent: false };
    },
  } };
}

test('verified malformed payload derives a manifest-only index before the exact Rust accepted receipt', async () => {
  const { ports, calls } = scopedPorts();
  const actual = await ingestFreshCompleteAppleV8MalformedUpload(ports);
  const output = [];
  writeDesktopJson(actual, { stdout: { write: value => output.push(value) }, stderr: { write: assert.fail } });
  assert.deepEqual(Buffer.from(output.join('')), expected);
  assert.deepEqual(calls, ['manifest', 'length', 'native digest', 'owned bytes', 'payload digest', 'promote']);
});

test('well-formed payload never promotes the private malformed index', async () => {
  const body = Buffer.from('{}');
  const { ports, calls } = scopedPorts(body, { ...source, byte_count: body.length, sha256: sha256(body) });
  await assert.rejects(ingestFreshCompleteAppleV8MalformedUpload(ports), { message: 'Private malformed Apple-v8 ingest scope' });
  assert.deepEqual(calls, ['manifest', 'length', 'native digest', 'owned bytes', 'payload digest']);
});
