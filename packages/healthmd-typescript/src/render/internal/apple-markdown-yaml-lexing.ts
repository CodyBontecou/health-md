import { isAppleYamlMarkerAt } from './apple-markdown-yaml-keys.js';
import { skipAppleYamlHorizontalSpace } from './apple-markdown-yaml-scalars.js';

export type AppleYamlQuote = "'" | '"';

export function appleYamlMarker(text: string, offset: number): string {
  const character = text.charAt(offset);
  return isAppleYamlMarkerAt(text, offset, character) ? character : '';
}

export function appleYamlQuoteAt(text: string, offset: number): AppleYamlQuote | undefined {
  const marker = appleYamlMarker(text, offset);
  return marker === '"' || marker === "'" ? marker : undefined;
}

/** Finds the offset following a closing quote on this physical line. */
export function appleYamlQuoteEnd(text: string, start: number, quote: AppleYamlQuote): number | undefined {
  for (let offset = start; offset < text.length; offset++) {
    if (quote === '"' && isAppleYamlMarkerAt(text, offset, '\\')) {
      // A physical line ending after a backslash consumes the escape.
      offset++;
    } else if (isAppleYamlMarkerAt(text, offset, quote)) {
      if (quote === "'" && isAppleYamlMarkerAt(text, offset + 1, "'")) {
        offset++;
      } else {
        return offset + 1;
      }
    }
  }
  return undefined;
}

export function appleYamlIsCommentStart(text: string, offset: number): boolean {
  if (!isAppleYamlMarkerAt(text, offset, '#')) return false;
  if (offset === 0) return true;
  const previous = appleYamlMarker(text, offset - 1);
  return previous !== '' && ' \t,[{'.includes(previous);
}

export function appleYamlHasOnlyTrailingTrivia(text: string, offset: number): boolean {
  const next = skipAppleYamlHorizontalSpace(text, offset);
  return next === text.length || isAppleYamlMarkerAt(text, next, '#');
}
