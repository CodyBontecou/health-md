import type { AppleMarkdownPhysicalLine } from './apple-markdown-document.js';
import { isAppleYamlMarkerAt, parseAppleYamlPropertyHeader } from './apple-markdown-yaml-keys.js';

interface BlockScalarHeader {
  readonly indentation: number | null;
  readonly keepsTrailingBlankLines: boolean;
}

type BlockScalar =
  | { readonly kind: 'header'; readonly header: BlockScalarHeader }
  | { readonly kind: 'invalid' | 'plain' };

export function skipAppleYamlHorizontalSpace(text: string, offset = 0): number {
  while (isAppleYamlMarkerAt(text, offset, ' ') || isAppleYamlMarkerAt(text, offset, '\t')) offset++;
  return offset;
}

function countLeadingSpaces(text: string, offset = 0): number {
  let end = offset;
  while (isAppleYamlMarkerAt(text, end, ' ')) end++;
  return end - offset;
}

export function appleYamlLeadingIndentation(text: string): number | undefined {
  const count = countLeadingSpaces(text);
  return text[count] === '\t' ? undefined : count;
}

export function appleYamlIndentationlessSequenceStart(text: string): number | undefined {
  if (!isAppleYamlMarkerAt(text, 0, '-') || (text.length !== 1 && !isAppleYamlMarkerAt(text, 1, ' '))) {
    return undefined;
  }
  return 1 + countLeadingSpaces(text, 1);
}

/** Skips the supported tag and anchor prefixes before reading a YAML node. */
export function appleYamlNode(value: string): string | undefined {
  let offset = skipAppleYamlHorizontalSpace(value);
  while (isAppleYamlMarkerAt(value, offset, '!') || isAppleYamlMarkerAt(value, offset, '&')) {
    const start = offset++;
    if (value[start] === '!' && isAppleYamlMarkerAt(value, offset, '<')) {
      do {
        offset = value.indexOf('>', offset + 1);
        if (offset < 0) return undefined;
      } while (!isAppleYamlMarkerAt(value, offset, '>'));
      offset++;
    } else {
      while (offset < value.length && skipAppleYamlHorizontalSpace(value, offset) === offset) offset++;
      if (offset === start + 1) return undefined;
    }
    offset = skipAppleYamlHorizontalSpace(value, offset);
  }
  return value.slice(offset);
}

export function parseAppleYamlBlockScalar(value: string): BlockScalar {
  const node = appleYamlNode(value);
  if (node === undefined) return { kind: 'invalid' };
  if (!isAppleYamlMarkerAt(node, 0, '|') && !isAppleYamlMarkerAt(node, 0, '>')) return { kind: 'plain' };
  let indentation: number | null = null;
  let chomping: '+' | '-' | undefined;
  for (let offset = 1; offset < node.length; offset++) {
    const character = node.charAt(offset);
    if (!isAppleYamlMarkerAt(node, offset, character)) return { kind: 'invalid' };
    if (character === ' ' || character === '\t') {
      const end = skipAppleYamlHorizontalSpace(node, offset);
      if (end < node.length && !isAppleYamlMarkerAt(node, end, '#')) return { kind: 'invalid' };
      break;
    }
    if (character === '+' || character === '-') {
      if (chomping !== undefined) return { kind: 'invalid' };
      chomping = character;
    } else if (character >= '1' && character <= '9' && indentation === null) {
      indentation = Number(character);
    } else {
      return { kind: 'invalid' };
    }
  }
  return { kind: 'header', header: { indentation, keepsTrailingBlankLines: chomping === '+' } };
}

/** Returns the exclusive end of a block scalar, or undefined for ambiguous indentation. */
export function appleYamlBlockScalarEnd(
  lines: readonly AppleMarkdownPhysicalLine[], start: number, header: BlockScalarHeader, baseIndentation: number,
): number | undefined {
  let contentIndent = header.indentation === null ? null : baseIndentation + header.indentation;
  let consumedEnd = start;
  let lastNonblankEnd = start;
  for (let index = start; index < lines.length; index++) {
    const line = lines[index]!.content;
    const spaces = countLeadingSpaces(line);
    const minimum = contentIndent ?? (baseIndentation + 1);
    if (line[spaces] === '\t' && spaces < minimum) return undefined;
    if (skipAppleYamlHorizontalSpace(line, spaces) === line.length) {
      consumedEnd = index + 1;
      continue;
    }
    if (spaces < minimum) break;
    contentIndent ??= spaces;
    consumedEnd = index + 1;
    lastNonblankEnd = consumedEnd;
  }
  return header.keepsTrailingBlankLines ? consumedEnd : lastNonblankEnd;
}

export function appleYamlContinuationScalar(line: string) {
  const indentation = appleYamlLeadingIndentation(line);
  if (indentation === undefined) return undefined;
  const unindented = line.slice(indentation);
  const sequenceStart = appleYamlIndentationlessSequenceStart(unindented) ?? 0;
  const candidate = unindented.slice(sequenceStart);
  const property = parseAppleYamlPropertyHeader(candidate);
  const scalar = parseAppleYamlBlockScalar(property?.value ?? candidate);
  if (scalar.kind !== 'header') return undefined;
  const baseIndentation = property === undefined ? indentation : indentation + sequenceStart;
  return { header: scalar.header, baseIndentation };
}
