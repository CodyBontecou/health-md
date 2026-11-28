import {
  appleMarkdownPhysicalLines, mergeAppleMarkdownDocument, renderAppleMarkdownLines, splitAppleMarkdownFrontmatter,
} from './apple-markdown-document.js';
import type { AppleMarkdownMergeOutcome, AppleMarkdownPhysicalLine } from './apple-markdown-document.js';
import { parseAppleYamlPropertyBlocks } from './apple-markdown-yaml-blocks.js';
import type { AppleYamlPropertyBlock } from './apple-markdown-yaml-blocks.js';
import { appleYamlAnchorReferences } from './apple-markdown-yaml-anchors.js';

function identity(block: AppleYamlPropertyBlock): string {
  return block.domain + ':' + block.key;
}

const rejected: AppleMarkdownMergeOutcome = Object.freeze({ outcome: 'rejected' });

export function mergeAppleMarkdownFrontmatter(existing: string, generated: string): AppleMarkdownMergeOutcome {
  const previous = splitAppleMarkdownFrontmatter(appleMarkdownPhysicalLines(existing));
  const next = splitAppleMarkdownFrontmatter(appleMarkdownPhysicalLines(generated));
  if (previous === undefined) return { outcome: 'merged', content: next === undefined ? '' : generated };
  if (next === undefined) return { outcome: 'merged', content: existing };
  const incoming = parseAppleYamlPropertyBlocks(next.properties);
  if (incoming === undefined) return rejected;
  if (incoming.length === 0) return { outcome: 'merged', content: existing };
  const incumbent = parseAppleYamlPropertyBlocks(previous.properties);
  if (incumbent === undefined) return rejected;

  const ending = previous.opening.ending || '\n';
  const replacements = new Map<string, AppleMarkdownPhysicalLine[]>();
  for (const block of incoming) {
    const lines = next.properties.slice(block.start, block.end).map(line => ({ content: line.content, ending }));
    replacements.set(identity(block), lines);
  }

  const replacedAnchors = new Set<string>();
  const retainedAliases = new Set<string>();
  for (const block of incumbent) {
    const references = appleYamlAnchorReferences(previous.properties.slice(block.start, block.end));
    if (references === undefined) return rejected;
    if (replacements.has(identity(block))) {
      for (const anchor of references.anchors) replacedAnchors.add(anchor);
    } else {
      for (const alias of references.aliases) retainedAliases.add(alias);
    }
  }
  for (const alias of retainedAliases) if (replacedAnchors.has(alias)) return rejected;

  const chunks = [previous.opening.content + previous.opening.ending];
  const emitted = new Set<string>();
  let cursor = 0;
  for (const block of incumbent) {
    chunks.push(renderAppleMarkdownLines(previous.properties.slice(cursor, block.start)));
    const key = identity(block);
    const replacement = replacements.get(key);
    if (replacement === undefined) {
      chunks.push(renderAppleMarkdownLines(previous.properties.slice(block.start, block.end)));
    } else if (!emitted.has(key)) {
      chunks.push(renderAppleMarkdownLines(replacement));
      emitted.add(key);
    }
    cursor = block.end;
  }
  chunks.push(renderAppleMarkdownLines(previous.properties.slice(cursor)));
  for (const [key, lines] of replacements) {
    if (!emitted.has(key)) chunks.push(renderAppleMarkdownLines(lines));
  }
  chunks.push(previous.closing.content + previous.closing.ending, renderAppleMarkdownLines(previous.body));
  return { outcome: 'merged', content: chunks.join('') };
}

/** Plans the Apple Update text before native publication. */
export function mergeAppleMarkdownUpdate(
  existing: string, generated: string, preservePreamble: boolean,
): AppleMarkdownMergeOutcome {
  return mergeAppleMarkdownDocument(existing, generated, preservePreamble, mergeAppleMarkdownFrontmatter);
}
