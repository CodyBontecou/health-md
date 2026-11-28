import { scalarAt } from '../../encoding/utf8.js';
import {
  appleMarkdownPhysicalLines, renderAppleMarkdownLines, splitAppleMarkdownFrontmatter,
} from './apple-markdown-document.js';
import type { AppleMarkdownPhysicalLine } from './apple-markdown-document.js';
import { mergeAppleMarkdownFrontmatter } from './apple-markdown-update.js';
import { parseAppleYamlPropertyBlocks } from './apple-markdown-yaml-blocks.js';
import { writeScopedNoteStage } from '../scoped-note-frontmatter.js';
import type { ScopedNoteRenderPlan } from '../scoped-note-frontmatter.js';

interface AppleScopedNoteMergeInput {
  readonly profile: 'apple-v8' | 'apple-v11';
  readonly existing: string;
  /** The exact Apple v1 capture patch admitted by the native scoped policy. */
  readonly patch: string;
  readonly injectSections: boolean;
}

const maximumBytes = 8 * 1024 * 1024;
const tombstone = 'healthmd_daily_injection_v2';
const headings = new Set([
  'sleep', 'activity', 'heart', 'vitals', 'body', 'nutrition',
  'mindfulness', 'mobility', 'hearing', 'workouts', 'medications',
]);
// Rust str::trim recognizes Unicode White_Space rather than ECMAScript trim.
const headingStartWhitespace = /^[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;

function utf8Bytes(text: string): number {
  if (typeof text !== 'string' || text.length > maximumBytes) throw Error('invalid_apple_scoped_note');
  let length = 0;
  for (let at = 0; at < text.length;) {
    const next = scalarAt(text, at);
    if (next === undefined || next.scalar === 0) throw Error('invalid_apple_scoped_note');
    const { scalar } = next;
    length += scalar < 0x80 ? 1 : scalar < 0x800 ? 2 : scalar < 0x10000 ? 3 : 4;
    if (length > maximumBytes) throw Error('apple_scoped_note_too_large');
    at = next.next;
  }
  return length;
}

function headingLevel(text: string): number {
  const trimmed = text.replace(headingStartWhitespace, '');
  const heading = /^#+ /u.exec(trimmed);
  // Trailing spaces alone are trimmed by Rust and do not form a heading.
  if (heading === null || trimmed.slice(heading[0].length).replace(headingStartWhitespace, '') === '') return 0;
  return heading[0].length - 1;
}

function headingName(text: string): string {
  return text.replace(/[^A-Za-z0-9 ]/gu, '').trim().replace(/ +/gu, ' ').toLowerCase();
}

function sectionLevel(text: string): number {
  for (const line of text.split('\n')) {
    const level = headingLevel(line);
    if (level > 0 && headings.has(headingName(line))) return level;
  }
  return 2;
}

function sections(
  lines: readonly AppleMarkdownPhysicalLine[], level: number, keys: Map<string, number>,
) {
  const preamble: string[] = [];
  const chunks: { key: number; heading: string; body: string[] }[] = [];
  let section: (typeof chunks)[number] | undefined;
  for (const line of lines) {
    const raw = line.content + line.ending;
    if (headingLevel(line.content) !== level) {
      (section?.body ?? preamble).push(raw);
      continue;
    }
    const name = headingName(line.content);
    let key = keys.get(name);
    if (key === undefined) {
      key = keys.size;
      keys.set(name, key);
    }
    section = { key, heading: raw, body: [] };
    chunks.push(section);
  }
  return { preamble: preamble.join(''), sections: chunks.map(row => ({ ...row, body: row.body.join('') })) };
}

function render(plan: ScopedNoteRenderPlan): string {
  const parts: string[] = [];
  writeScopedNoteStage(plan, { utf8ByteLength: utf8Bytes, write: fragment => parts.push(fragment) });
  return parts.join('');
}

/** Renders the merge after the native owner has admitted the Apple profile and patch. */
export function mergeAppleScopedNote(input: AppleScopedNoteMergeInput): string {
  const { profile, existing, patch, injectSections } = input;
  if ((profile !== 'apple-v8' && profile !== 'apple-v11') || typeof injectSections !== 'boolean') {
    throw Error('invalid_apple_scoped_note');
  }
  utf8Bytes(existing);
  utf8Bytes(patch);
  const incoming = splitAppleMarkdownFrontmatter(appleMarkdownPhysicalLines(patch));
  if (incoming === undefined) throw Error('invalid_apple_scoped_note');
  const blocks = parseAppleYamlPropertyBlocks(incoming.properties);
  if (blocks === undefined) throw Error('invalid_apple_scoped_note');
  const properties = blocks.some(block => block.domain === 'string' && block.key === tombstone)
    ? incoming.properties
    : [...incoming.properties, { content: tombstone + ': null', ending: '\n' } as const];
  const envelope = renderAppleMarkdownLines([incoming.opening, ...properties, incoming.closing]);
  const previousLines = appleMarkdownPhysicalLines(existing);
  const previous = splitAppleMarkdownFrontmatter(previousLines);
  if (!injectSections && previous === undefined) {
    return render({ kind: 'frontmatter', plan: { kind: 'plain', generated: envelope, existing } });
  }

  const subject = previous === undefined ? ''
    : injectSections ? renderAppleMarkdownLines([previous.opening, ...previous.properties, previous.closing]) : existing;
  const merged = mergeAppleMarkdownFrontmatter(subject, envelope);
  if (merged.outcome === 'rejected') throw Error('invalid_apple_scoped_note');
  if (!injectSections) {
    utf8Bytes(merged.content);
    return merged.content;
  }
  const keys = new Map<string, number>();
  const old = sections(previous?.body ?? previousLines, sectionLevel(existing), keys);
  const normalizedPatch = envelope + renderAppleMarkdownLines(incoming.body);
  const fresh = sections(incoming.body, sectionLevel(normalizedPatch), keys);
  const boundaryLineEnding = previousLines.find(line => line.ending !== '')?.ending || incoming.opening.ending || '\n';
  return render({ kind: 'sections', plan: {
    frontmatter: { kind: 'plain', generated: merged.content, existing: '' },
    preamble: old.preamble, boundaryLineEnding, existing: old.sections, incoming: fresh.sections,
  } });
}
