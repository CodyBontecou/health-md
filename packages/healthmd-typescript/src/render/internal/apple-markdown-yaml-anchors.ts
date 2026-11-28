import type { AppleMarkdownPhysicalLine } from './apple-markdown-document.js';
import { appleYamlBlockScalarEnd, appleYamlContinuationScalar } from './apple-markdown-yaml-scalars.js';
import { appleYamlIsCommentStart, appleYamlMarker, appleYamlQuoteAt, appleYamlQuoteEnd } from './apple-markdown-yaml-lexing.js';
import type { AppleYamlQuote } from './apple-markdown-yaml-lexing.js';

interface AnchorReferences {
  readonly anchors: Set<string>;
  readonly aliases: Set<string>;
}

function tokenEnd(line: string, start: number, delimiters: string): number {
  let index = start;
  while (index < line.length) {
    const marker = appleYamlMarker(line, index);
    if (marker !== '' && delimiters.includes(marker)) break;
    index++;
  }
  return index;
}

class AnchorLexer {
  quote: AppleYamlQuote | undefined;

  scan(line: string, references: AnchorReferences): boolean {
    let expectsNode = this.quote === undefined;
    let index = 0;
    while (index < line.length) {
      if (this.quote !== undefined) {
        const close = appleYamlQuoteEnd(line, index, this.quote);
        if (close === undefined) return true;
        this.quote = undefined;
        index = close;
        continue;
      }
      const marker = appleYamlMarker(line, index);
      if (marker === '#' && appleYamlIsCommentStart(line, index)) break;
      if (marker === ' ' || marker === '\t') {
        index++;
        continue;
      }
      const quote = appleYamlQuoteAt(line, index);
      if (quote !== undefined) {
        this.quote = quote;
        expectsNode = false;
        index++;
        continue;
      }
      const start = index + 1;
      if (expectsNode && marker === '!') {
        if (appleYamlMarker(line, start) === '<') {
          const close = tokenEnd(line, start + 1, '>');
          if (close === line.length) return false;
          index = close + 1;
        } else {
          index = tokenEnd(line, start, ' \t[]{},');
          if (index === start) return false;
        }
        continue;
      }
      if (expectsNode && (marker === '&' || marker === '*')) {
        index = tokenEnd(line, start, ' \t[]{},#?:');
        if (index === start) return false;
        const name = line.slice(start, index).normalize('NFC');
        (marker === '&' ? references.anchors : references.aliases).add(name);
        expectsNode = marker === '&';
        continue;
      }
      const next = appleYamlMarker(line, start);
      if (marker === '[' || marker === '{' || marker === ',') {
        expectsNode = true;
      } else if (marker === ':') {
        expectsNode = start === line.length || next === ' ' || next === '\t' || next === '[' || next === '{';
      } else if (expectsNode && (marker === '-' || marker === '?')) {
        expectsNode = next === ' ' || next === '\t';
      } else {
        expectsNode = false;
      }
      index++;
    }
    return true;
  }
}

/** Scans only structural YAML text, skipping comments, quoted data and block-scalar payloads. */
export function appleYamlAnchorReferences(
  lines: readonly AppleMarkdownPhysicalLine[],
): AnchorReferences | undefined {
  const references: AnchorReferences = { anchors: new Set(), aliases: new Set() };
  const lexer = new AnchorLexer();
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!.content;
    const quoteWasOpen = lexer.quote !== undefined;
    if (!lexer.scan(line, references)) return undefined;
    const scalar = !quoteWasOpen && lexer.quote === undefined ? appleYamlContinuationScalar(line) : undefined;
    index++;
    if (scalar !== undefined) {
      const end = appleYamlBlockScalarEnd(lines, index, scalar.header, scalar.baseIndentation);
      if (end === undefined) return undefined;
      index = end;
    }
  }
  return references;
}
