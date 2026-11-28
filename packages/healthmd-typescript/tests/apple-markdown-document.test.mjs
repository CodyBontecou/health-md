import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  appleMarkdownPhysicalLines, mergeAppleMarkdownDocument, renderAppleMarkdownLines, splitAppleMarkdownFrontmatter,
} from '../dist/render/internal/apple-markdown-document.js';
import { continuesAppleAsciiMarker } from '../dist/render/internal/apple-markdown-marker-boundaries.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fixture = readFileSync(new URL('fixtures/apple-markdown-document-native-v1.json', import.meta.url));
assert.equal(sha(fixture), '339c4c879ab473fd55d4ed3c57a68e071415da82c4c1ba1917e2b0cee79170e1');
const cases = JSON.parse(fixture);

test('Apple Markdown document matches native envelopes, body merges and rejected frontmatter', () => {
  assert.equal(cases.length, 21);
  for (const row of cases) {
    let frontmatterCalls = 0;
    const result = mergeAppleMarkdownDocument(
      row.existing, row.generated, row.preserve_preamble, (existing, generated) => {
        frontmatterCalls++;
        assert.equal(existing, row.existing_frontmatter, row.name);
        assert.equal(generated, row.generated_frontmatter, row.name);
        return row.frontmatter_result;
      },
    );
    assert.deepEqual(result, row.result, row.name);
    assert.equal(frontmatterCalls, 1, row.name);
  }
});

test('Apple physical lines and frontmatter envelope preserve exact terminators and EOF', () => {
  const native = '--- \t\r\na: x\r---\n## Notes\n\ntext\u2028without terminator';
  const lines = appleMarkdownPhysicalLines(native);
  assert.deepEqual(lines.map(line => line.ending), ['\r\n', '\r', '\n', '\n', '\n', '']);
  const { opening, properties, closing, body } = splitAppleMarkdownFrontmatter(lines);
  assert.equal(renderAppleMarkdownLines([opening, ...properties, closing, ...body]), native);
  assert.equal(splitAppleMarkdownFrontmatter(appleMarkdownPhysicalLines('---\na: x')), undefined);
});

test('Apple Markdown ASCII markers match the Swift scalar boundary snapshot', () => {
  const joined = [];
  for (let scalar = 0; scalar <= 0x10ffff; scalar++) {
    if (continuesAppleAsciiMarker(String.fromCodePoint(scalar), 0)) joined.push(scalar);
  }
  assert.equal(joined.length, 2_619);
  assert.equal(sha(JSON.stringify(joined)), '9a1c4cd23978f9a581aaee6072ed8ac27f827148d11ff84f291f38ccc3db0eec');
});
