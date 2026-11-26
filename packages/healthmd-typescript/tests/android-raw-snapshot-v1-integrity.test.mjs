import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  writeAndroidRawSnapshotV1LogicalPreimage,
  writeAndroidRawSnapshotV1ManifestPreimage,
  writeAndroidRawSnapshotV1RecordPreimage,
} from '@healthmd/typescript-preview/operations/android-raw-snapshot-v1-integrity';

const options = { maximumBytes: 120_000, yieldToHost: async () => {} };
const fixture = name => readFileSync(new URL(`./fixtures/android-raw-snapshot-v1-integrity/${name}`, import.meta.url));
const bytes = text => Buffer.from(text, 'utf8');
const sha256 = content => createHash('sha256').update(content).digest('hex');

function nativeFrames(ndjson) {
  const lines = ndjson.toString('utf8').split('\n');
  assert.equal(lines.pop(), '');
  const frames = { records: [], issues: [] };
  for (const line of lines) {
    const { kind } = JSON.parse(line);
    const expression = {
      header: /^\{"header":(.*),"kind":"header"\}$/,
      record: /^\{"kind":"record","record":(.*)\}$/,
      issue: /^\{"issue":(.*),"kind":"issue"\}$/,
      manifest: /^\{"kind":"manifest","manifest":(.*)\}$/,
    }[kind];
    const [, original] = expression.exec(line);
    if (kind === 'record') frames.records.push(original);
    else if (kind === 'issue') frames.issues.push(original);
    else frames[kind] = original;
  }
  return frames;
}

function source(header, records, issues) {
  async function* stream(rows) {
    for (const row of rows) yield bytes(row);
  }
  return { header: bytes(header), records: stream(records), issues: stream(issues) };
}

async function checksum(write, input) {
  const digest = createHash('sha256');
  await write(input, { async write(chunk) { digest.update(chunk); } }, options);
  return digest.digest('hex');
}

test('the JSON and NDJSON captures reproduce the Kotlin record, logical, and manifest checksums', async () => {
  const json = fixture('populated.json');
  const ndjson = fixture('populated.ndjson');
  assert.equal(sha256(json), '4e91dc48a7af583d5857fa4b69b50cbaf385fc1a85678f1500931a26f838de84');
  assert.equal(sha256(ndjson), '2982568af0efcb7ca8faabeaeba086e23dd86326388c1861b3015851047b4423');
  const { header, records, issues, manifest } = nativeFrames(ndjson);
  const [, jsonHeader] = /^\{"header":(.*?),"records":\[/.exec(json.toString('utf8'));
  assert.deepEqual(json, bytes(`{"header":${jsonHeader},"records":[${records}],"issues":[${issues}],"manifest":${manifest}}`));

  const nativeManifest = JSON.parse(manifest);
  assert.equal(nativeManifest.duplicateCount, 1);
  assert.equal(records.length, 2);
  assert.equal(issues.length, 2);
  assert.ok(records[0].includes('1.0E-6') && records[0].includes('9223372036854775807'));
  for (const record of records) {
    assert.equal(await checksum(writeAndroidRawSnapshotV1RecordPreimage, bytes(record)), JSON.parse(record).hash);
  }
  for (const formatHeader of [jsonHeader, header]) {
    assert.equal(await checksum(writeAndroidRawSnapshotV1LogicalPreimage, source(formatHeader, records, issues)),
      nativeManifest.logicalChecksumSha256);
    assert.equal(await checksum(writeAndroidRawSnapshotV1LogicalPreimage, source(formatHeader, [], [])),
      '9fbd672f463ff10402348c8a1a4c8443266aec27ed1bd01ab62e6f672142f5eb');
  }
  assert.equal(await checksum(writeAndroidRawSnapshotV1ManifestPreimage, bytes(manifest)), nativeManifest.manifestChecksumSha256);
  assert.equal(await checksum(writeAndroidRawSnapshotV1ManifestPreimage,
    bytes(manifest.replace('"artifactChecksumSha256":null', `"artifactChecksumSha256":"${sha256(json)}"`))),
  nativeManifest.manifestChecksumSha256);
  assert.notEqual(await checksum(writeAndroidRawSnapshotV1LogicalPreimage, source(header, records, [...issues].reverse())),
    nativeManifest.logicalChecksumSha256);
  assert.notEqual(await checksum(writeAndroidRawSnapshotV1RecordPreimage, bytes(records[0].replace('1.0E-6', '1e-6'))),
    JSON.parse(records[0]).hash);
});

test('canonicalization keeps exact spelling, scalar key order and only elides checksum fields at the root', async () => {
  const chunks = [];
  const sink = { async write(chunk) { chunks.push(chunk); } };
  await writeAndroidRawSnapshotV1RecordPreimage(
    bytes(' { "𐀀": 1.0E-6, "": -0.0, "hash":"first", "recordKind":"health_connect_record", "object":{"hash":0}, "hash":"last" } '),
    sink, options);
  assert.equal(Buffer.concat(chunks).toString(), '{"object":{"hash":0},"recordKind":"health_connect_record","":-0.0,"𐀀":1.0E-6}');
  chunks.length = 0;
  await writeAndroidRawSnapshotV1LogicalPreimage(source('{"request":{"format":"NDJSON"}}', ['{"a":1e+1}'], ['{"a":2}']),
    sink, options);
  assert.equal(Buffer.concat(chunks).toString(), 'header\0{"request":{"format":"JSON"}}\nrecord\0{"a":1e+1}\nissue\0{"a":2}\n');
});

test('the preimage operation rejects malformed items, wrong kinds and invalid size limits', async () => {
  const sink = { async write() { assert.fail('refused input wrote bytes'); } };
  await assert.rejects(writeAndroidRawSnapshotV1ManifestPreimage(bytes('null'), sink, options), /invalid_object/);
  await assert.rejects(writeAndroidRawSnapshotV1ManifestPreimage(bytes('{"bad":1e9999}'), sink, options), /malformed/);
  await assert.rejects(writeAndroidRawSnapshotV1ManifestPreimage(Uint8Array.of(0xc0, 0x80), sink, options), /malformed/);
  await assert.rejects(writeAndroidRawSnapshotV1ManifestPreimage(bytes('{}'), sink, { ...options, maximumBytes: 1 }), /too_large/);
  await assert.rejects(writeAndroidRawSnapshotV1ManifestPreimage(bytes('{}'), sink, { ...options, maximumBytes: NaN }), /invalid_limit/);
  await assert.rejects(writeAndroidRawSnapshotV1RecordPreimage(bytes('{"recordKind":"provider_payload"}'), sink, options),
    /invalid_provider_payload/);
  await assert.rejects(writeAndroidRawSnapshotV1LogicalPreimage(source('{"request":{"format":"CSV"}}', [], []), sink, options),
    /invalid_format/);
});

test('provider checksums use the original response bytes independently of display text and metadata', async () => {
  const payloads = [Buffer.alloc(0), bytes('{ "fixture" : [1.0E-6] }\n'),
    Uint8Array.of(0xc3, 0x28, 0xfb, 0xff), Buffer.alloc(49_153, 0xff)];
  for (const response of payloads) {
    const digest = sha256(response);
    const record = { recordKind: 'provider_payload', hash: digest, nativeIdentity: 'synthetic',
      providerPayload: { responseBytesBase64: Buffer.from(response).toString('base64'), responseSha256: digest,
        responseText: 'unused-display-field', fetchedAt: { nano: 123 } } };
    const parts = [];
    await writeAndroidRawSnapshotV1RecordPreimage(bytes(JSON.stringify(record)), {
      async write(chunk) { assert.ok(chunk.length > 0 && chunk.length <= 65_536); parts.push(chunk); },
    }, options);
    assert.deepEqual(Buffer.concat(parts), Buffer.from(response));
    if (response.length > 49_152) assert.ok(parts.length > 1);
  }
});

test('provider checksum inputs require consistent claims and canonical standard Base64', async () => {
  const digest = sha256(bytes('a'));
  const record = (encoded, responseSha256 = digest, hash = digest) => bytes(JSON.stringify({
    recordKind: 'provider_payload', hash, providerPayload: { responseBytesBase64: encoded, responseSha256 },
  }));
  const sink = { async write() { assert.fail('refused fixture wrote bytes'); } };
  for (const encoded of ['YQ', 'YR==', 'YQ=\n', 'YQ===', '====', '_w==', 'YQ==Zg==']) {
    await assert.rejects(writeAndroidRawSnapshotV1RecordPreimage(record(encoded), sink, options), /invalid_provider_bytes/);
  }
  await assert.rejects(writeAndroidRawSnapshotV1RecordPreimage(record('YQ==', '0'.repeat(64)), sink, options),
    /provider_checksum_claim/);
  await assert.rejects(writeAndroidRawSnapshotV1RecordPreimage(record('YQ==', digest + '\n', digest + '\n'), sink, options),
    /provider_checksum_claim/);
  assert.notEqual(await checksum(writeAndroidRawSnapshotV1RecordPreimage, record('Yg==')), digest);
});

test('checksum inputs are bounded by item, yield, and stop consuming after sink failure', async () => {
  let yields = 0;
  const data = 'x'.repeat(8191) + '🌿' + '\u0000'.repeat(12_000);
  const canonical = JSON.stringify({ fixture: data });
  const chunks = [];
  await writeAndroidRawSnapshotV1ManifestPreimage(bytes(canonical), {
    async write(chunk) { assert.ok(chunk.length <= 65_536); chunks.push(chunk); },
  }, { ...options, yieldToHost: async () => { yields++; } });
  assert.ok(yields > 0 && chunks.length > 1);
  assert.equal(Buffer.concat(chunks).toString(), canonical);

  const failure = new Error('checksum sink cancelled');
  let closed = false;
  async function* records() {
    try {
      yield bytes('{}');
      assert.fail('consumed more input after cancellation');
    } finally {
      closed = true;
    }
  }
  let writes = 0;
  await assert.rejects(writeAndroidRawSnapshotV1LogicalPreimage(
    { header: bytes('{"request":{"format":"JSON"}}'), records: records(), issues: [] },
    { async write() { if (++writes === 4) throw failure; } }, options), error => error === failure);
  assert.equal(closed, true);
});
