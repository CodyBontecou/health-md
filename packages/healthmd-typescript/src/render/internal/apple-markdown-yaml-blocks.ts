import type { AppleMarkdownPhysicalLine } from './apple-markdown-document.js';
import { isAppleYamlMarkerAt, parseAppleYamlPropertyHeader } from './apple-markdown-yaml-keys.js';
import type { AppleYamlPropertyHeader } from './apple-markdown-yaml-keys.js';
import {
  appleYamlBlockScalarEnd, appleYamlContinuationScalar, appleYamlIndentationlessSequenceStart,
  appleYamlLeadingIndentation, appleYamlNode, parseAppleYamlBlockScalar, skipAppleYamlHorizontalSpace,
} from './apple-markdown-yaml-scalars.js';
import {
  appleYamlHasOnlyTrailingTrivia, appleYamlIsCommentStart, appleYamlMarker, appleYamlQuoteAt, appleYamlQuoteEnd,
} from './apple-markdown-yaml-lexing.js';
import type { AppleYamlQuote } from './apple-markdown-yaml-lexing.js';

export interface AppleYamlPropertyBlock {
  readonly key: string;
  readonly domain: AppleYamlPropertyHeader['domain'];
  readonly start: number;
  readonly end: number;
}

class FlowCollection {
  private readonly closers: string[] = [];
  private quote: AppleYamlQuote | undefined;

  get isOpen(): boolean {
    return this.closers.length > 0;
  }

  scan(line: string): boolean {
    let offset = 0;
    while (offset < line.length) {
      if (this.quote !== undefined) {
        const end = appleYamlQuoteEnd(line, offset, this.quote);
        if (end === undefined) return true;
        this.quote = undefined;
        offset = end;
        continue;
      }
      const character = appleYamlMarker(line, offset);
      if (character === '#' && appleYamlIsCommentStart(line, offset)) break;
      if (character === "'" || character === '"') this.quote = character;
      else if (character === '[') this.closers.push(']');
      else if (character === '{') this.closers.push('}');
      else if (character === ']' || character === '}') {
        if (this.closers.pop() !== character) return false;
        if (!this.isOpen) return appleYamlHasOnlyTrailingTrivia(line, offset + 1);
      }
      offset++;
    }
    return true;
  }
}

function isFlowStart(node: string): boolean {
  const marker = appleYamlMarker(node, 0);
  return marker === '[' || marker === '{';
}

function flowNodeInContinuation(line: string): string | undefined {
  let start = skipAppleYamlHorizontalSpace(line);
  if (isAppleYamlMarkerAt(line, start, '-')) {
    const afterDash = start + 1;
    const next = skipAppleYamlHorizontalSpace(line, afterDash);
    if (afterDash === line.length || next !== afterDash) start = next;
  }
  const candidate = line.slice(start);
  const header = isFlowStart(candidate) ? undefined : parseAppleYamlPropertyHeader(candidate);
  const node = appleYamlNode(header?.value ?? candidate);
  return node !== undefined && isFlowStart(node) ? node : undefined;
}

function hasTabAfterSequenceDash(line: string): boolean {
  const dash = appleYamlLeadingIndentation(line);
  if (dash === undefined || !isAppleYamlMarkerAt(line, dash, '-')) return false;
  let offset = dash + 1;
  while (isAppleYamlMarkerAt(line, offset, ' ')) offset++;
  return line[offset] === '\t';
}

function isTrivia(line: string): boolean {
  const start = skipAppleYamlHorizontalSpace(line);
  return start === line.length || isAppleYamlMarkerAt(line, start, '#');
}

function isOwnedContinuation(line: string, allowsSequence: boolean): boolean {
  return skipAppleYamlHorizontalSpace(line) > 0
    || (allowsSequence && appleYamlIndentationlessSequenceStart(line) !== undefined);
}

function nonScalarEnd(
  lines: readonly AppleMarkdownPhysicalLine[], start: number, value: string,
): number | undefined {
  const initial = appleYamlNode(value);
  if (initial === undefined) return undefined;
  const flow = new FlowCollection();
  let quote = appleYamlQuoteAt(initial, 0);
  if (isFlowStart(initial) && !flow.scan(initial)) return undefined;
  if (quote !== undefined) {
    const end = appleYamlQuoteEnd(initial, 1, quote);
    if (end !== undefined) {
      if (!appleYamlHasOnlyTrailingTrivia(initial, end)) return undefined;
      quote = undefined;
    }
  }
  const allowsSequence = initial === '' || isAppleYamlMarkerAt(initial, 0, '#');
  let index = start;
  while (index < lines.length) {
    const line = lines[index]!.content;
    if (appleYamlLeadingIndentation(line) === undefined) return undefined;
    if (quote !== undefined) {
      const end = appleYamlQuoteEnd(line, 0, quote);
      if (end !== undefined) {
        if (!appleYamlHasOnlyTrailingTrivia(line, end)) return undefined;
        quote = undefined;
      }
      index++;
      continue;
    }
    if (flow.isOpen) {
      if (!flow.scan(line)) return undefined;
      index++;
      continue;
    }
    if (hasTabAfterSequenceDash(line)) return undefined;
    const trivia = isTrivia(line);
    if (!trivia && isOwnedContinuation(line, allowsSequence)) {
      const scalar = appleYamlContinuationScalar(line);
      if (scalar !== undefined) {
        const end = appleYamlBlockScalarEnd(lines, index + 1, scalar.header, scalar.baseIndentation);
        if (end === undefined) return undefined;
        index = end;
      } else {
        const node = flowNodeInContinuation(line);
        if (node !== undefined && !flow.scan(node)) return undefined;
        index++;
      }
      continue;
    }
    if (trivia) {
      // Include intervening trivia only when owned content resumes.
      let next = index + 1;
      while (next < lines.length && isTrivia(lines[next]!.content)) {
        if (appleYamlLeadingIndentation(lines[next]!.content) === undefined) return undefined;
        next++;
      }
      if (next < lines.length && isOwnedContinuation(lines[next]!.content, allowsSequence)) {
        index = next;
        continue;
      }
      break;
    }
    if (parseAppleYamlPropertyHeader(line) === undefined) return undefined;
    break;
  }
  return flow.isOpen || quote !== undefined ? undefined : index;
}

/** Finds ranges of complete properties. A malformed document has no safe splice ranges. */
export function parseAppleYamlPropertyBlocks(
  lines: readonly AppleMarkdownPhysicalLine[],
): AppleYamlPropertyBlock[] | undefined {
  const blocks: AppleYamlPropertyBlock[] = [];
  let start = 0;
  while (start < lines.length) {
    const line = lines[start]!.content;
    const indentation = appleYamlLeadingIndentation(line);
    if (indentation === undefined) return undefined;
    if (isTrivia(line)) {
      start++;
      continue;
    }
    if (indentation !== 0) return undefined;
    const header = parseAppleYamlPropertyHeader(line);
    if (header === undefined) return undefined;
    const scalar = parseAppleYamlBlockScalar(header.value);
    if (scalar.kind === 'invalid') return undefined;
    const end = scalar.kind === 'header'
      ? appleYamlBlockScalarEnd(lines, start + 1, scalar.header, 0)
      : nonScalarEnd(lines, start + 1, header.value);
    if (end === undefined) return undefined;
    blocks.push({ key: header.key, domain: header.domain, start, end });
    start = end;
  }
  return blocks;
}
