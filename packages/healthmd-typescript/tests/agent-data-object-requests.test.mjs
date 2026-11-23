import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { openAgentDataObjectRequests } from '../dist/desktop/internal/agent-data-object-requests.mjs';

const creds = { accessKeyId: 'SYNTHETIC_TEST', secretAccessKey: 'synthetic-test-secret' };
const time = '20130524T000000Z';

test('the complete signed listing and HEAD bytes match a stock Rust loopback capture', () => {
  const signer = openAgentDataObjectRequests('http://127.0.0.1:57002', 'very.read.bucket', '///données +%', {
    accessKeyId: 'SYNTHETIC_REWRITE', secretAccessKey: 'synthetic-rewrite-test-only',
  });
  const pinnedTime = '20261123T234933Z';
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  assert.equal(sha256(signer.list(pinnedTime, 'next /+%&=✓')),
    '85fa1e838cfcfcc9d8092b79e5d7bc60f3c09d3d2e21198c1f521a6c3f4b0c85');
  assert.equal(sha256(signer.head(pinnedTime, 'north/à & +%.json')),
    'c1bcbdfd01a578f58e85dbc954892de017841da56172a1b766d7f657de53b085');
  signer.close();
});

test('object request signing preserves opaque UTF-8 keys, prefix and signed byte ranges', () => {
  const signer = openAgentDataObjectRequests('http://[::1]:4567/', 'read.bucket', '///données & reports', creds);
  assert.deepEqual(signer.endpoint, { protocol: 'http', host: '::1', port: 4567, hostHeader: '[::1]:4567' });
  const list = signer.list(time, 'token +/%#').toString();
  assert.match(list, /^GET \/read\.bucket\?continuation-token=token%20%2B%2F%25%23&list-type=2&prefix=donn%C3%A9es%20%26%20reports%2F HTTP\/1\.1\r\n/u);
  const range = signer.get(time, 'north/../day +%.ndjson', { start: 10n, end: 99n }).toString();
  assert.match(range, /^GET \/read\.bucket\/donn%C3%A9es%20%26%20reports\/north\/\.\.\/day%20%2B%25\.ndjson HTTP\/1\.1\r\n/u);
  assert.match(range, /\r\nRange: bytes=10-99\r\n/u);
  assert.match(range, /Credential=SYNTHETIC_TEST\/20130524\/auto\/s3\/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}\r\n/u);
  assert.match(signer.head(time, 'north/day.json').toString(), /^HEAD /u);
  assert.equal(signer.put, undefined);
  assert.equal(signer.request, undefined);
  signer.close();
  assert.throws(() => signer.head(time, 'day.json'), { message: 'the object store request is invalid' });
});

test('object request scope rejects unsafe framing and out-of-range byte windows', () => {
  const https = 'https://S3.example.test:9443';
  const cases = [
    ['http://example.test', 'bucket', '', creds, /must use https/u],
    ['https://test.example/path', 'bucket', '', creds, /bare endpoint/u],
    ['https://test.example?query', 'bucket', '', creds, /bare endpoint/u],
    ['https://id@test.example', 'bucket', '', creds, /http:\/\/ or https/u],
    ['https://test.example\r\nOther:1', 'bucket', '', creds, /http:\/\/ or https/u],
    ['https://[::1]garbage', 'bucket', '', creds, /http:\/\/ or https/u],
    [https, 'bad bucket', '', creds, /bucket name is invalid/u],
    [https, 'bucket', 'bad?prefix', creds, /prefix is invalid/u],
    [https, 'bucket', '', { ...creds, secretAccessKey: '' }, /credentials are not configured/u],
    [https, 'bucket', '', { ...creds, accessKeyId: 'bad\r\nheader' }, /credentials are invalid/u],
  ];
  for (const [url, bucket, prefix, input, pattern] of cases) {
    assert.throws(() => openAgentDataObjectRequests(url, bucket, prefix, input), pattern);
  }
  const signer = openAgentDataObjectRequests(https, 'bucket', '', creds);
  assert.equal(signer.endpoint.hostHeader, 'S3.example.test:9443');
  assert.throws(() => signer.get(time, 'day.json', { start: 4n, end: 3n }), /byte range is invalid/u);
  assert.throws(() => signer.get(time, 'day.json', { start: 4n, end: 1n << 64n }), /byte range is invalid/u);
  assert.throws(() => signer.get(time, 'x'.repeat(4097)), /key is invalid/u);
  assert.throws(() => signer.list(time + '\r\n'), /request is invalid/u);
  signer.close();
});
