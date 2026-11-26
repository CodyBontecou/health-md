import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { openAgentDataObjectTransport, parseAgentDataObjectListPage } from '../dist/desktop/internal/agent-data-object-transport.mjs';

const config = { url: 'https://localhost:43199', bucket: 'synthetic-bucket', prefix: 'fixture',
  credentials: { accessKeyId: 'SYNTHETIC', secretAccessKey: 'test-only' } };
const page = source => parseAgentDataObjectListPage(Buffer.from(source));

test('object listing preserves native entities, exact sizes, and nanosecond timestamps', () => {
  const listing = page('<ListBucketResult><Contents><Key>x/&amp;é &unknown;amp;.json</Key><Size>18446744073709551615</Size>'
    + '<LastModified>2023-11-14T22:13:20.123456789Z</LastModified><IsTruncated>false</IsTruncated></Contents>'
    + '<IsTruncated> TRUE </IsTruncated><NextContinuationToken> c&amp;d </NextContinuationToken></ListBucketResult>');
  assert.deepEqual(listing, { truncated: true, continuation: 'c&d',
    objects: [{ key: 'x/&é &unknown;amp;.json', size: 18_446_744_073_709_551_615n, modifiedNanos: 1_700_000_000_123_456_789n }] });
  assert.deepEqual(page('<Contents><Key>before.json</Key><Size>0</Size><LastModified>1969-01-01T00:00:00Z</LastModified></Contents>')
    .objects, [{ key: 'before.json', size: 0n, modifiedNanos: 0n }]);
  for (const malformed of ['<Contents>', '<Contents><Size>1</Size></Contents>',
    '<Contents><Key>x</Key><Size>18446744073709551616</Size></Contents>', '<IsTruncated>true</IsTruncated>']) {
    assert.throws(() => page(malformed), { message: 'the object store response was invalid' });
  }
});

test('invalid TLS trust and retired signing authority fail before any request', () => {
  assert.throws(() => openAgentDataObjectTransport({ ...config, extraCa: 'not a certificate' }),
    { message: 'the object store CA certificate is not valid PEM' });
  const store = openAgentDataObjectTransport(config);
  store.close();
  assert.throws(() => store.head('day.json'), { message: 'the object store request is invalid' });
});

test('a streamed GET verifies the listed byte count even when its consumer returns early', async t => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push([req.method, req.url]);
    if (req.url.endsWith('declared.ndjson')) res.setHeader('Content-Length', '4');
    res.write('abc');
    setImmediate(() => res.end('d'));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const store = openAgentDataObjectTransport({ ...config, url: 'http://127.0.0.1:' + server.address().port });
  t.after(() => store.close());
  const firstChunk = async body => {
    for await (const chunk of body) return chunk[0];
  };
  assert.equal(await store.stream('exact.ndjson', 4n, firstChunk), 97);
  const invalid = { message: 'the object store response was invalid' };
  await assert.rejects(store.stream('short.ndjson', 5n, firstChunk), invalid);
  await assert.rejects(store.stream('long.ndjson', 3n, firstChunk), invalid);
  await assert.rejects(store.stream('declared.ndjson', 5n, firstChunk), invalid);
  assert.throws(() => store.stream('too-large.ndjson', 67_108_865n, firstChunk), invalid);
  assert.deepEqual(requests, ['exact', 'short', 'long', 'declared'].map(name =>
    ['GET', '/synthetic-bucket/fixture/' + name + '.ndjson']));
});
