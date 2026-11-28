import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseAppleYamlPropertyBlocks } from '../dist/render/internal/apple-markdown-yaml-blocks.js';
import { appleYamlAnchorReferences } from '../dist/render/internal/apple-markdown-yaml-anchors.js';
import { mergeAppleMarkdownFrontmatter, mergeAppleMarkdownUpdate } from '../dist/render/internal/apple-markdown-update.js';

function fixture(name, sha) {
  const bytes = readFileSync(new URL('fixtures/' + name + '.json', import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha);
  return JSON.parse(bytes);
}

const blocks = fixture('apple-markdown-yaml-blocks-native-v1', '99d1c64ee2bdcd331aa90e0f3d53e0202d2ab68e851e50c42170262ec9ac3d0e');
const documents = fixture('apple-markdown-document-native-v1', '339c4c879ab473fd55d4ed3c57a68e071415da82c4c1ba1917e2b0cee79170e1');
const update = fixture('apple-markdown-update-native-v1', '60b1d4191941f24d8d8ab7e14e295d961e7c9920a9994f78b01552a9a2ac68f5');

test('Apple YAML property ranges and anchor references match Swift', () => {
  assert.equal(blocks.length, 38);
  assert.equal(blocks.filter(row => row.blocks === null).length, 14);
  for (const row of blocks) {
    const lines = row.lines.map(content => ({ content, ending: '\n' }));
    const actual = parseAppleYamlPropertyBlocks(lines)?.map(block => {
      const references = appleYamlAnchorReferences(lines.slice(block.start, block.end));
      return { ...block, references: references === undefined ? null : {
        anchors: [...references.anchors].sort(),
        aliases: [...references.aliases].sort(),
      } };
    });
    assert.deepEqual(actual ?? null, row.blocks, row.name);
  }
});

test('Apple Markdown Update matches Swift using the TypeScript YAML splice', () => {
  for (const row of documents) {
    assert.deepEqual(mergeAppleMarkdownFrontmatter(row.existing_frontmatter, row.generated_frontmatter), row.frontmatter_result, row.name);
    assert.deepEqual(mergeAppleMarkdownUpdate(row.existing, row.generated, row.preserve_preamble), row.result, row.name);
  }
});

test('Apple Markdown Update preserves aliases, trivia, duplicate ownership and source bytes as Swift does', () => {
  assert.equal(update.cases.length, 13);
  for (const row of update.cases) {
    assert.deepEqual(mergeAppleMarkdownUpdate(row.existing, row.generated, row.preserve_preamble), row.result, row.name);
  }
});

test('Apple Markdown Update matches the complete Swift property-pair matrix', () => {
  const document = (lines, ending, content) => ['---', ...lines, '---', content].join(ending);
  let cases = 0;
  let rejections = 0;
  let fingerprint = 2_166_136_261;
  for (const a of blocks) {
    const existing = document(a.lines, '\r\n', '# My Notes\r\n## Sleep\r\nolder\r\n## Journal\r\nquiet');
    for (const b of blocks) {
      const generated = document(b.lines, '\n', '# Latest\n## Sleep\nnext\n## Activity\nfresh');
      for (const preserve of [false, true]) {
        const result = mergeAppleMarkdownUpdate(existing, generated, preserve);
        const row = result.outcome === 'rejected' ? 'rejected' : 'merged:' + result.content;
        if (result.outcome === 'rejected') rejections++;
        for (let index = 0; index < row.length; index++) {
          fingerprint = Math.imul(fingerprint ^ row.charCodeAt(index), 16_777_619);
        }
        fingerprint = Math.imul(fingerprint ^ 65_536, 16_777_619);
        cases++;
      }
    }
  }
  assert.equal(cases, update.matrix_cases);
  assert.equal(rejections, update.matrix_rejections);
  assert.equal(fingerprint >>> 0, update.matrix_fingerprint);
});
