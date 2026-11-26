import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  verifyAndroidRawSnapshotV1Json,
  verifyAndroidRawSnapshotV1Ndjson,
} from '@healthmd/typescript-preview/operations/android-raw-snapshot-v1-integrity';

const original = readFileSync(new URL('./fixtures/android-raw-snapshot-v1-integrity/populated.ndjson', import.meta.url));
const text = original.toString('utf8');
const lines = text.trimEnd().split('\n');
const artifactSha256 = createHash('sha256').update(original).digest('hex');
const logicalSha256 = JSON.parse(lines.at(-1)).manifest.logicalChecksumSha256;
const nativeJson = readFileSync(new URL('./fixtures/android-raw-snapshot-v1-integrity/populated.json', import.meta.url));
const jsonText = nativeJson.toString('utf8');
const jsonSha256 = createHash('sha256').update(nativeJson).digest('hex');
const options = { maximumBytes: 65_536, async yieldToHost() {} };

function hashPort() {
  const hashes = new Map();
  let discarded = 0;
  return {
    async create() { const handle = Symbol(); hashes.set(handle, createHash('sha256')); return handle; },
    async update(handle, bytes) { assert.ok(bytes.length > 0 && bytes.length <= 65_536); hashes.get(handle).update(bytes); },
    async finish(handle) { const digest = hashes.get(handle).digest('hex'); hashes.delete(handle); return digest; },
    async discard(handle) { assert.equal(hashes.delete(handle), true); discarded++; },
    get open() { return hashes.size; },
    get discarded() { return discarded; },
  };
}

test('streamed native NDJSON verifies across UTF-8 and newline boundaries', async () => {
  const marker = original.indexOf(Buffer.from('𐀀'));
  assert.ok(marker > 0);
  async function* read() {
    let start = 0;
    for (const end of [marker + 1, marker + 2, marker + 3, marker + 4, original.length - 1, original.length]) {
      yield original.subarray(start, end);
      start = end;
    }
  }
  const port = hashPort();
  const maximumBytes = Math.max(...lines.map(line => Buffer.byteLength(line) + 1));
  assert.deepEqual(await verifyAndroidRawSnapshotV1Ndjson(read(), port, { ...options, maximumBytes }, artifactSha256),
    { artifactSha256, logicalSha256 });
  assert.equal(port.open, 0);
  await assert.rejects(verifyAndroidRawSnapshotV1Ndjson([original], port, { ...options, maximumBytes: maximumBytes - 1 }),
    /too_large/);
  assert.equal(port.open, 0);
});

test('damaged records, counts, framing and digest claims fail closed', async () => {
  const mutations = [
    [text.slice(0, -1), /ndjson_framing/],
    [lines.slice(0, -1).join('\n') + '\n', /manifest_missing/],
    [text + '\n', /ndjson_framing/],
    [[lines[0], lines[3], lines[1], lines[2], ...lines.slice(4)].join('\n') + '\n', /ndjson_framing/],
    [text.replace(',"kind":"header"}', ',"extra":0,"kind":"header"}'), /ndjson_framing/],
    [text.replace('"format":"NDJSON"', '"format":"JSON"'), /v1_header/],
    [text.replace('1.0E-6', '1.0E-5'), /record_checksum/],
    [text.replace('"issueCount":2', '"issueCount":3'), /v1_counts/],
    [text.replace('"count":2,"wireType":"steps"', '"count":3,"wireType":"steps"'), /type_counts/],
    [text.replace('First key, second emitted', 'First key, changed issue'), /logical_checksum/],
    [text.replace('"duplicateCount":1', '"duplicateCount":2'), /manifest_checksum/],
    [text.replace('"artifactChecksumSha256":null', `"artifactChecksumSha256":"${'0'.repeat(64)}"`), /artifact_checksum/],
  ];
  for (const [mutation, reason] of mutations) {
    assert.notEqual(mutation, text, reason.source);
    const port = hashPort();
    await assert.rejects(verifyAndroidRawSnapshotV1Ndjson([Buffer.from(mutation)], port, options, artifactSha256), reason);
    assert.equal(port.open, 0);
  }
  // CRLF is valid line framing, but differs from the pinned physical bytes.
  await assert.rejects(verifyAndroidRawSnapshotV1Ndjson([Buffer.from(text.replaceAll('\n', '\r\n'))],
    hashPort(), options, artifactSha256), /artifact_checksum/);
});

test('stream failure and cooperative cancellation close all native digests', async () => {
  const failure = Error('synthetic stop');
  let closed = false;
  async function* broken() {
    try {
      yield Buffer.from(lines[0] + '\n');
      throw failure;
    } finally {
      closed = true;
    }
  }
  const port = hashPort();
  await assert.rejects(verifyAndroidRawSnapshotV1Ndjson(broken(), port, options), error => error === failure);
  assert.equal(closed, true);
  assert.equal(port.open, 0);
  assert.equal(port.discarded, 2);
  await assert.rejects(verifyAndroidRawSnapshotV1Ndjson([original], port, {
    ...options, async yieldToHost() { throw failure; },
  }), error => error === failure);
  assert.equal(port.open, 0);
});

test('bounded JSON preserves the native number spellings and matches the NDJSON logical checksum', async () => {
  const marker = nativeJson.indexOf(Buffer.from('𐀀'));
  assert.ok(marker > 0);
  const chunks = [nativeJson.subarray(0, marker + 1), nativeJson.subarray(marker + 1, marker + 3),
    nativeJson.subarray(marker + 3)];
  const port = hashPort();
  assert.deepEqual(await verifyAndroidRawSnapshotV1Json(chunks, port, { ...options, maximumBytes: nativeJson.length }, jsonSha256),
    { artifactSha256: jsonSha256, logicalSha256 });
  assert.equal(port.open, 0);
  await assert.rejects(verifyAndroidRawSnapshotV1Json(chunks, port, { ...options, maximumBytes: nativeJson.length - 1 }),
    /too_large/);
  assert.equal(port.open, 0);
});

test('JSON permits rearranged root keys while binding the digest to the exact document', async () => {
  const [, header, records, issues, manifest] =
    /^\{"header":(.*?),"records":(\[.*?\]),"issues":(\[.*?\]),"manifest":(.*)\}$/.exec(jsonText);
  const reordered = Buffer.from(`{ "manifest":${manifest},"issues":${issues},"records":${records},"header":${header} }\n`);
  const port = hashPort();
  const result = await verifyAndroidRawSnapshotV1Json([reordered], port, options);
  assert.equal(result.logicalSha256, logicalSha256);
  assert.equal(result.artifactSha256, createHash('sha256').update(reordered).digest('hex'));
  await assert.rejects(verifyAndroidRawSnapshotV1Json([reordered], port, options, jsonSha256), /artifact_checksum/);
  assert.equal(port.open, 0);
});

test('JSON rejects incomplete envelopes, extra or repeated members and crossed checksums', async () => {
  const mutations = [
    [jsonText.slice(0, -1), /malformed/],
    [jsonText + '{}', /malformed/],
    [jsonText.replace('{"header":', '{"extra":0,"header":'), /json_framing/],
    [jsonText.replace('{"header":', '{"header":null,"header":'), /json_framing/],
    [jsonText.replace('"records":[', '"records":[1,'), /json_framing/],
    [jsonText.replace('"format":"JSON"', '"format":"NDJSON"'), /v1_header/],
    [jsonText.replace('1.0E-6', '1e-6'), /record_checksum/],
    [jsonText.replace('"recordCount":2', '"recordCount":3'), /v1_counts/],
    [jsonText.replace('"duplicateCount":1', '"duplicateCount":2'), /manifest_checksum/],
  ];
  const port = hashPort();
  for (const [mutation, reason] of mutations) {
    assert.notEqual(mutation, jsonText, reason.source);
    await assert.rejects(verifyAndroidRawSnapshotV1Json([Buffer.from(mutation)], port, options, jsonSha256), reason);
    assert.equal(port.open, 0);
  }
  await assert.rejects(verifyAndroidRawSnapshotV1Json([original], port, options), /malformed/);
  assert.equal(port.open, 0);
});

function withTypeReports(reports) {
  const { manifest } = JSON.parse(jsonText);
  const { manifestChecksumSha256: _manifest, artifactChecksumSha256: _artifact, ...preimage } = manifest;
  preimage.typeReports = reports;
  const checksum = createHash('sha256').update(JSON.stringify(preimage)).digest('hex');
  return { ...preimage, manifestChecksumSha256: checksum, artifactChecksumSha256: null };
}

test('manifest reports account for exact wire counts even when several report keys share one wire type', async () => {
  // Keep the producer fixture and its raw record number tokens intact.
  const old = JSON.parse(jsonText).manifest;
  const steps = old.typeReports.find(row => row.typeKey === 'steps');
  const first = { ...steps, recordCount: 1 };
  const second = { ...first, typeKey: 'steps/split' };
  const empty = { ...steps, typeKey: 'steps/omitted', status: 'not_selected', recordCount: 0, issueCount: 0 };
  const cases = [
    [[first, empty, second], true],
    [[first, second, empty], false],
    [[first, { ...second, typeKey: first.typeKey }], false],
    [[first, { ...second, wireType: 'other' }], false],
    [[first], false],
    [[first, { ...second, recordCount: 2 }], false],
    [[first, { ...second, status: 'read_error' }], false],
    [[first, { ...empty, issueCount: 1 }, second], false],
    [[first, { ...second, rangeBehavior: 'unknown' }], false],
    [[first, { ...second, permission: false }], false],
    [[first, { ...second, issueCount: -1 }], false],
  ];
  for (const [reports, valid] of cases) {
    const port = hashPort();
    const manifest = JSON.stringify(withTypeReports(reports));
    const json = Buffer.from(jsonText.replace(/,"manifest":.*\}$/su, `,"manifest":${manifest}}`));
    const ndjson = Buffer.from(lines.slice(0, -1).join('\n') + `\n{"kind":"manifest","manifest":${manifest}}\n`);
    for (const [verify, bytes] of [
      [verifyAndroidRawSnapshotV1Json, json],
      [verifyAndroidRawSnapshotV1Ndjson, ndjson],
    ]) {
      const artifactSha256 = createHash('sha256').update(bytes).digest('hex');
      const result = verify([bytes], port, options, artifactSha256);
      if (valid) assert.deepEqual(await result, { artifactSha256, logicalSha256 });
      else await assert.rejects(result, /v1_type_reports/);
      assert.equal(port.open, 0);
    }
  }
});

test('matches the exact Kotlin Direct capture for its retained selected day', async () => {
  const logicalSha256 = '3179e6a82aaed32a543e10c08e4f16144499a3bcdd3dc9e8276396a8a269ac47';
  const binding = {
    providerId: 'health_connect',
    scope: 'SELECTED_RECORD_TYPES',
    selectedMetricIds: ['steps', 'weight'],
    includeExerciseRoutes: false,
    timeZoneId: 'UTC',
    startDate: '2026-07-01',
    endDate: '2026-07-01',
    snapshotStatus: 'PARTIAL',
    logicalSha256,
    calendarDateAtSecond(second, zone) {
      assert.equal(zone, 'UTC');
      if (second >= 1782864000n && second < 1782950400n) return '2026-07-01';
      return undefined;
    },
  };
  for (const [format, verify, artifactSha256] of [
    ['json', verifyAndroidRawSnapshotV1Json, 'c31e5c89c607a572310cde42e0a302a858da513e217306c225353a5b1192a830'],
    ['ndjson', verifyAndroidRawSnapshotV1Ndjson, 'c1a620646617af4bd2138064c257ebf07bc7cfc2a1f1eeb0f4e1b50bbd311a66'],
  ]) {
    const capture = readFileSync(new URL(`./fixtures/android-direct-raw-snapshot-v1/partial.${format}`, import.meta.url));
    const port = hashPort();
    assert.deepEqual(await verify([capture], port, options, artifactSha256, binding), { artifactSha256, logicalSha256 });
    await assert.rejects(verify([capture], port, options, artifactSha256,
      { ...binding, endDate: '2026-07-02' }), /request_binding/);
    assert.equal(port.open, 0);
  }
});
