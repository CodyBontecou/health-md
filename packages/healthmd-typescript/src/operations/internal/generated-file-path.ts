import { encodeUtf8 } from '../../encoding/utf8.js';
import { desktopPathCanonicalDecompositions } from '../../generated/desktop-path-unicode.js';
import { unicodeRenderPolicy } from '../../generated/unicode-render-policy.js';

const decompositions = new Map(desktopPathCanonicalDecompositions);
const classes = new Map(unicodeRenderPolicy.combining_classes);
const folds = new Map(unicodeRenderPolicy.full_non_turkic_casefolds);
const reserved = new Set(['con', 'prn', 'aux', 'nul', 'clock$', 'conin$', 'conout$']);

function scalars(value: string): number[] {
  return Array.from(value, character => character.codePointAt(0)!);
}

function fold(input: readonly number[]): number[] {
  const output: number[] = [];
  for (const scalar of input) {
    const replacement = folds.get(scalar);
    if (replacement) output.push(...replacement);
    else output.push(scalar);
  }
  return output;
}

function asString(input: readonly number[]): string {
  return input.map(scalar => String.fromCodePoint(scalar)).join('');
}

function nfd(input: readonly number[]): number[] {
  const output: number[] = [];
  const marks: { scalar: number; rank: number }[] = [];
  function flush() {
    // ECMAScript stable sort retains the input order within each combining class.
    marks.sort((left, right) => left.rank - right.rank);
    for (const mark of marks) output.push(mark.scalar);
    marks.length = 0;
  }
  function append(scalar: number) {
    const rank = classes.get(scalar);
    if (rank !== undefined) marks.push({ scalar, rank });
    else {
      if (marks.length !== 0) flush();
      output.push(scalar);
    }
  }
  for (const scalar of input) {
    if (scalar >= 0xac00 && scalar <= 0xd7a3) {
      // Hangul NFD has one leading, one vowel and optionally one trailing jamo.
      const syllable = scalar - 0xac00;
      append(0x1100 + Math.floor(syllable / 588));
      append(0x1161 + Math.floor((syllable % 588) / 28));
      const trailing = syllable % 28;
      if (trailing !== 0) append(0x11a7 + trailing);
    } else {
      const decomposition = decompositions.get(scalar);
      if (decomposition) {
        for (const part of decomposition) append(part);
      } else append(scalar);
    }
  }
  if (marks.length !== 0) flush();
  return output;
}

/** Rust desktop identity policy. The caller validates UTF-8 representability first. */
export function generatedFilePathKey(value: string): string {
  return asString(nfd(fold(nfd(scalars(value)))));
}

/** Validate a portable relative path and compute its collision key. No filesystem access. */
export function admitGeneratedFilePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096 ||
      /[\\:<>"|?*\u0000-\u001f\u007f-\u009f]/u.test(value)) return undefined;
  const bytes = encodeUtf8(value);
  if (!bytes || bytes.length > 4096) return undefined;
  for (const segment of value.split('/')) {
    if (!segment || segment.endsWith('.') || segment.endsWith(' ')) return undefined;
    const stem = asString(fold(scalars(segment.split('.', 1)[0]!)));
    if (reserved.has(stem) || /^(?:com|lpt)[0-9¹²³]$/u.test(stem)) return undefined;
  }
  return generatedFilePathKey(value);
}

export function generatedFilePathKeysConflict(left: string, right: string): boolean {
  return left === right || left.startsWith(right + '/') || right.startsWith(left + '/');
}

/** Track declarations in the current exchange. Native storage owns retained declarations. */
export class GeneratedFilePaths {
  private readonly keys = new Map<string, { path: string; key: string }>();

  admit(id: string, path: string): boolean {
    const prior = this.keys.get(id);
    if (prior) return prior.path === path;
    const key = admitGeneratedFilePath(path);
    if (key === undefined) return false;
    for (const claimed of this.keys.values()) {
      if (generatedFilePathKeysConflict(claimed.key, key)) return false;
    }
    this.keys.set(id, { path, key });
    return true;
  }
}
