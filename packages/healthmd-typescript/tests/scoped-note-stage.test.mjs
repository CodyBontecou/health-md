import assert from 'node:assert/strict';
import test from 'node:test';
import { writeScopedNoteStage } from '../dist/render/scoped-note-frontmatter.js';

const limit = 8 * 1024 ** 2;
const generated = '---\n---\n';

test('scoped note output uses UTF-8 length and refuses a whole fragment before writing it', () => {
  const bytesAvailable = limit - Buffer.byteLength(generated + '\n');
  const exact = '🌊'.repeat(Math.floor(bytesAvailable / 4)) + 'x'.repeat(bytesAvailable % 4);
  const input = existing => ({ kind: 'frontmatter', plan: { kind: 'plain', generated, existing } });
  let writtenBytes = 0;
  const sink = {
    utf8ByteLength: fragment => Buffer.byteLength(fragment),
    write(fragment) { writtenBytes += Buffer.byteLength(fragment); },
  };
  assert.equal(writeScopedNoteStage(input(exact), sink), limit);
  assert.equal(writtenBytes, limit);

  writtenBytes = 0;
  assert.throws(() => writeScopedNoteStage(input(exact + 'x'), sink), /exceeds merge limit/);
  assert.equal(writtenBytes, Buffer.byteLength(generated + '\n'));
});

test('duplicate managed sections exhaust the budget before another replacement body is written', () => {
  const body = '🌊'.repeat(1024 ** 2);
  const heading = '## Activity\n';
  const existing = Array.from({ length: 10 }, () => ({ key: 1, heading, body: 'old\n' }));
  const plan = {
    frontmatter: { kind: 'plain', existing: '', generated },
    boundaryLineEnding: '\r\n', preamble: '', existing,
    incoming: [{ key: 1, heading, body }],
  };
  let bodies = 0;
  let previewBytes = 0;
  const sink = {
    utf8ByteLength: fragment => Buffer.byteLength(fragment),
    write(fragment) {
      previewBytes += Buffer.byteLength(fragment);
      if (fragment === body) bodies++;
    },
  };
  assert.throws(() => writeScopedNoteStage({ kind: 'sections', plan }, sink), /exceeds merge limit/);
  assert.equal(bodies, 1);
  assert.equal(previewBytes, Buffer.byteLength(generated + heading + body + '\r\n' + heading));
});
