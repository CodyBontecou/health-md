import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { ingestSocketReader } from '../dist/desktop/internal/agent-data-ingest-socket.mjs';
import { prepareAgentDataIngestHttpStream } from '../dist/operations/agent-data-ingest-head.js';

const readerFor = (...parts) => ingestSocketReader(Readable.from(parts.map(part => Buffer.from(part))));
const policy = { databaseAbsolute: true, bindHost: '127.0.0.1', allowedHosts: [], allowedOrigins: [] };
const decode = bytes => Buffer.from(bytes).toString('utf8');
const yieldToHost = async () => {};

test('the socket reader preserves partial lines, body boundaries and surplus bytes', async () => {
  const reader = readerFor('HE', 'AD\r', '\n\r\nfirst', '-second');
  assert.equal(decode(await reader.readLine(8)), 'HEAD\r\n');
  assert.equal(decode(await reader.readLine(8)), '\r\n');
  assert.equal(decode(await reader.readBody(7)), 'first-s');
  assert.equal(decode(await reader.readBody(5)), 'econd');
  assert.equal(await reader.readBody(1), undefined);
});

test('the socket reader admits exactly eight kilobytes before LF and refuses overflow', async () => {
  assert.equal((await readerFor('x'.repeat(8192), '\n').readLine(8192)).length, 8193);
  assert.equal(await readerFor('x'.repeat(8192), 'x\n').readLine(8192), undefined);
  const last = readerFor('tail');
  assert.equal(decode(await last.readLine(8192)), 'tail');
  assert.equal(await last.readLine(8192), undefined);
});

test('stream admission leaves forbidden and wrong-path bodies unread', async () => {
  for (const [host, path, result] of [['other.test', '/v1/ingest', 'forbidden'], ['localhost', '/unknown', 'transport_error']]) {
    const reader = readerFor('POST ', path + ' HTTP/1.1\r\nHost: ', host, '\r\n\r\n');
    assert.equal((await prepareAgentDataIngestHttpStream({
      readLine: reader.readLine, readBody: async () => assert.fail('body may not be read'),
    }, policy, decode, yieldToHost)).kind, result);
  }
});
