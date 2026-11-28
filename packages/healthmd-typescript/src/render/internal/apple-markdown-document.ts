import { continuesAppleAsciiMarker } from './apple-markdown-marker-boundaries.js';

export interface AppleMarkdownPhysicalLine {
  readonly content: string;
  readonly ending: '' | '\n' | '\r' | '\r\n';
}

export interface AppleMarkdownFrontmatter {
  readonly opening: AppleMarkdownPhysicalLine;
  readonly properties: readonly AppleMarkdownPhysicalLine[];
  readonly closing: AppleMarkdownPhysicalLine;
  readonly body: readonly AppleMarkdownPhysicalLine[];
}

export type AppleMarkdownMergeOutcome =
  | { readonly outcome: 'merged'; readonly content: string }
  | { readonly outcome: 'rejected' };

type MergeFrontmatter = (existing: string, generated: string) => AppleMarkdownMergeOutcome;

interface Section {
  readonly name: string;
  readonly heading: string;
  readonly body: string[];
}

const headingWhitespace = /^[\u0009\u0020\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]+|[\u0009\u0020\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]+$/gu;
const delimiter = /^---[ \t]*$/u;
const managed = new Set([
  'sleep', 'activity', 'heart', 'vitals', 'body', 'nutrition',
  'mindfulness', 'mobility', 'hearing', 'workouts', 'medications',
]);

export function appleMarkdownPhysicalLines(text: string): AppleMarkdownPhysicalLine[] {
  const lines: AppleMarkdownPhysicalLine[] = [];
  const terminators = /\r\n|\r|\n/gu;
  let offset = 0;
  for (const match of text.matchAll(terminators)) {
    const ending = match[0] as Exclude<AppleMarkdownPhysicalLine['ending'], ''>;
    lines.push({ content: text.slice(offset, match.index), ending });
    offset = match.index + ending.length;
  }
  if (offset < text.length) lines.push({ content: text.slice(offset), ending: '' });
  return lines;
}

export function splitAppleMarkdownFrontmatter(
  lines: readonly AppleMarkdownPhysicalLine[],
): AppleMarkdownFrontmatter | undefined {
  const opening = lines[0];
  if (opening === undefined || !delimiter.test(opening.content)) return undefined;
  const closing = lines.findIndex((line, index) => index > 0 && delimiter.test(line.content));
  if (closing < 0) return undefined;
  return { opening, properties: lines.slice(1, closing), closing: lines[closing]!, body: lines.slice(closing + 1) };
}

export function renderAppleMarkdownLines(lines: readonly AppleMarkdownPhysicalLine[]): string {
  return lines.map(line => line.content + line.ending).join('');
}

export function appleMarkdownHeadingLevel(line: string): number {
  const trimmed = line.replace(headingWhitespace, '');
  const hashes = /^#+ /u.exec(trimmed);
  if (hashes === null || continuesAppleAsciiMarker(trimmed, hashes[0].length)) return 0;
  return hashes[0].length - 1;
}

function headingName(line: string): string {
  return line.replace(/[^A-Za-z0-9 ]/gu, '').trim().replace(/ +/gu, ' ').toLowerCase();
}

function sectionLevel(text: string): number {
  // Native level detection splits on LF, while section boundaries retain every physical terminator.
  for (const line of text.split('\n')) {
    const level = appleMarkdownHeadingLevel(line);
    if (level > 0 && managed.has(headingName(line))) return level;
  }
  return 2;
}

function parseDocument(text: string) {
  const lines = appleMarkdownPhysicalLines(text);
  const envelope = splitAppleMarkdownFrontmatter(lines);
  const frontmatter = envelope === undefined ? ''
    : renderAppleMarkdownLines([envelope.opening, ...envelope.properties, envelope.closing]);
  const level = sectionLevel(text);
  const preamble: string[] = [];
  const sections: Section[] = [];
  let section: Section | undefined;
  for (const line of envelope?.body ?? lines) {
    const raw = line.content + line.ending;
    if (appleMarkdownHeadingLevel(line.content) === level) {
      section = { name: headingName(line.content), heading: raw, body: [] };
      sections.push(section);
    } else {
      (section?.body ?? preamble).push(raw);
    }
  }
  return { frontmatter, preamble: preamble.join(''), sections, ending: lines.find(line => line.ending !== '')?.ending };
}

/** Coordinates the Apple Update document around its revision-specific frontmatter merger. */
export function mergeAppleMarkdownDocument(
  existing: string, generated: string, preservePreamble: boolean, mergeFrontmatter: MergeFrontmatter,
): AppleMarkdownMergeOutcome {
  const previous = parseDocument(existing);
  const next = parseDocument(generated);
  const frontmatter = mergeFrontmatter(previous.frontmatter, next.frontmatter);
  if (frontmatter.outcome === 'rejected') return frontmatter;

  const replacements = new Map(next.sections.map(section => [section.name, section]));
  const boundary = previous.ending ?? next.ending ?? '\n';
  const placed = new Set<string>();
  const output: string[] = [];
  let lastCharacter = '';
  function append(fragment: string) {
    if (fragment.length === 0) return;
    if (lastCharacter !== '' && lastCharacter !== '\n' && lastCharacter !== '\r'
      && fragment[0] !== '\n' && fragment[0] !== '\r') output.push(boundary);
    output.push(fragment);
    lastCharacter = fragment.charAt(fragment.length - 1);
  }
  function appendSection(section: Section) {
    append(section.heading);
    append(section.body.join(''));
  }
  append(frontmatter.content);
  append(preservePreamble ? previous.preamble : next.preamble);
  for (const section of previous.sections) {
    const replacement = replacements.get(section.name);
    if (replacement !== undefined) placed.add(section.name);
    appendSection(replacement ?? section);
  }
  for (const [name, section] of replacements) {
    if (!placed.has(name)) appendSection(section);
  }
  return { outcome: 'merged', content: output.join('') };
}
