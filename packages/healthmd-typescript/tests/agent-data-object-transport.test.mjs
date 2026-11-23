import assert from 'node:assert/strict';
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
