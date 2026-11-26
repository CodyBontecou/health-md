import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  admitGeneratedFilePath, generatedFilePathKey, generatedFilePathKeysConflict,
} from '../dist/operations/internal/generated-file-path.js';
import { desktopPathScalarDigest } from '../dist/generated/desktop-path-unicode.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/desktop-generated-file-paths-v1.json', import.meta.url)));

test('desktop generated paths match the native lexical and collision fixtures', () => {
  for (const path of fixture.accepted) assert.notEqual(admitGeneratedFilePath(path), undefined, path);
  for (const path of fixture.rejected) assert.equal(admitGeneratedFilePath(path), undefined, path);
  for (const [left, right, conflicts] of fixture.aliases) {
    assert.equal(generatedFilePathKeysConflict(admitGeneratedFilePath(left), admitGeneratedFilePath(right)), conflicts);
  }
  assert.notEqual(admitGeneratedFilePath('é'.repeat(2048)), undefined);
  assert.equal(admitGeneratedFilePath('é'.repeat(2049)), undefined);
  assert.equal(admitGeneratedFilePath('\ud800.md'), undefined);
});

if (process.env.HEALTHMD_FULL_UNICODE_DIGEST === '1') {
  test('all Unicode scalars produce the exact framed desktop Rust digest', () => {
    const digest = createHash('sha256');
    const prefix = Buffer.alloc(12);
    for (let scalar = 0; scalar <= 0x10ffff; scalar++) {
      if (scalar >= 0xd800 && scalar <= 0xdfff) continue;
      const key = Buffer.from(generatedFilePathKey(String.fromCodePoint(scalar)), 'utf8');
      prefix.writeUInt32BE(scalar);
      prefix.writeBigUInt64BE(BigInt(key.length), 4);
      digest.update(prefix).update(key);
    }
    assert.equal(digest.digest('hex'), desktopPathScalarDigest);
  });
}
