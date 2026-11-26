interface ExistingProperty {
  readonly key: number;
  readonly text: string;
}

interface IncomingProperty {
  readonly key: number;
  readonly lines: readonly string[];
}

type LineEnding = '\r\n' | '\r' | '\n';
type AppendText = (fragment: string) => void;
const maximumStageBytes = 8 * 1024 ** 2;

export type ScopedNoteFrontmatterInput =
  | { readonly kind: 'plain'; readonly existing: string; readonly generated: string }
  | {
    readonly kind: 'splice';
    readonly opening: string;
    readonly closing: string;
    readonly suffix: string;
    readonly lineEnding: LineEnding;
    readonly existing: readonly (string | ExistingProperty)[];
    readonly incoming: readonly IncomingProperty[];
  };

function text(value: unknown): value is string {
  return typeof value === 'string' && !/[\0\uD800-\uDFFF]/u.test(value);
}

function key(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function fieldCount(value: unknown, count: number): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === count;
}

function validLineEnding(value: unknown): value is LineEnding {
  return value === '\n' || value === '\r\n' || value === '\r';
}

/**
 * Render the frontmatter-only splice after the native parser admits the capture and YAML.
 * Keys are request-local IDs for the native parser's equality classes.
 */
function appendScopedNoteFrontmatter(input: ScopedNoteFrontmatterInput, appendText: AppendText): void {
  if (input?.kind === 'plain' && fieldCount(input, 3) && text(input.generated) && text(input.existing)) {
    appendText(input.generated);
    if (input.existing !== '') {
      appendText('\n');
      appendText(input.existing);
    }
    return;
  }
  if (input?.kind !== 'splice' || !fieldCount(input, 7) ||
      !text(input.opening) || !text(input.closing) || !text(input.suffix) ||
      !validLineEnding(input.lineEnding) ||
      !Array.isArray(input.existing) || !Array.isArray(input.incoming)) {
    throw Error('invalid_scoped_note_frontmatter');
  }
  const replacements = new Map<number, readonly string[]>();
  for (const property of input.incoming) {
    if (!fieldCount(property, 2) || !key(property.key) ||
        !Array.isArray(property.lines) || property.lines.length === 0 ||
        !property.lines.every((line: unknown) => text(line) && !/[\r\n]/u.test(line))) {
      throw Error('invalid_scoped_note_frontmatter');
    }
    replacements.set(property.key, property.lines);
  }
  const written = new Set<number>();
  appendText(input.opening);
  const { lineEnding } = input;
  function append(lines: readonly string[]) {
    for (const line of lines) {
      appendText(line);
      appendText(lineEnding);
    }
  }
  for (const segment of input.existing) {
    if (text(segment)) {
      appendText(segment);
      continue;
    }
    if (!fieldCount(segment, 2) || !key(segment.key) || !text(segment.text)) {
      throw Error('invalid_scoped_note_frontmatter');
    }
    const replacement = replacements.get(segment.key);
    if (!replacement) {
      appendText(segment.text);
    } else if (!written.has(segment.key)) {
      append(replacement);
      written.add(segment.key);
    }
  }
  for (const [id, lines] of replacements) {
    if (!written.has(id)) append(lines);
  }
  appendText(input.closing);
  appendText(input.suffix);
}

interface Section {
  readonly key: number;
  readonly heading: string;
  readonly body: string;
}

export interface ScopedNoteSectionsInput {
  readonly frontmatter: ScopedNoteFrontmatterInput;
  readonly preamble: string;
  readonly boundaryLineEnding: LineEnding;
  readonly existing: readonly Section[];
  readonly incoming: readonly Section[];
}

function validSection(section: Section): boolean {
  return fieldCount(section, 3) && key(section.key) && text(section.heading) &&
    section.heading.length > 0 && text(section.body);
}

/** Render admitted sections using the native parser's keys and exact physical fragments. */
function appendScopedNoteSections(input: ScopedNoteSectionsInput, appendText: AppendText): void {
  if (!fieldCount(input, 5) || !text(input.preamble) || !validLineEnding(input.boundaryLineEnding) ||
      !Array.isArray(input.existing) || !Array.isArray(input.incoming) ||
      !(input.frontmatter?.kind === 'plain' && input.frontmatter.existing === '' ||
        input.frontmatter?.kind === 'splice' && input.frontmatter.suffix === '')) {
    throw Error('invalid_scoped_note_sections');
  }
  const replacements = new Map<number, Section>();
  for (const section of input.incoming) {
    if (!validSection(section)) throw Error('invalid_scoped_note_sections');
    replacements.set(section.key, section);
  }
  const { boundaryLineEnding } = input;
  let endsWithBreak = true;
  function preserve(fragment: string) {
    if (fragment === '') return;
    appendText(fragment);
    const last = fragment.charAt(fragment.length - 1);
    endsWithBreak = last === '\n' || last === '\r';
  }
  function append(fragment: string) {
    if (fragment === '') return;
    if (!endsWithBreak && !/^[\r\n]/u.test(fragment)) appendText(boundaryLineEnding);
    preserve(fragment);
  }
  appendScopedNoteFrontmatter(input.frontmatter, preserve);
  append(input.preamble);
  const used = new Set<number>();
  for (const section of input.existing) {
    if (!validSection(section)) throw Error('invalid_scoped_note_sections');
    const replacement = replacements.get(section.key) ?? section;
    append(replacement.heading);
    append(replacement.body);
    used.add(section.key);
  }
  for (const [id, section] of replacements) {
    if (used.has(id)) continue;
    append(section.heading);
    append(section.body);
  }
}

export type ScopedNoteRenderPlan =
  | { readonly kind: 'frontmatter'; readonly plan: ScopedNoteFrontmatterInput }
  | { readonly kind: 'sections'; readonly plan: ScopedNoteSectionsInput };

export interface ScopedNoteTextSink {
  utf8ByteLength(fragment: string): number;
  write(fragment: string): void;
}

/** Count original UTF-8 bytes before each write. A failed render must discard its sink. */
export function writeScopedNoteStage(input: ScopedNoteRenderPlan, sink: ScopedNoteTextSink): number {
  let stageBytes = 0;
  const append: AppendText = fragment => {
    if (fragment === '') return;
    const remaining = maximumStageBytes - stageBytes;
    if (fragment.length > remaining) throw Error('scoped note exceeds merge limit');
    const bytes = sink.utf8ByteLength(fragment);
    if (bytes > remaining) throw Error('scoped note exceeds merge limit');
    sink.write(fragment);
    stageBytes += bytes;
  };
  if (input.kind === 'sections') {
    appendScopedNoteSections(input.plan, append);
  } else if (input.kind === 'frontmatter') {
    appendScopedNoteFrontmatter(input.plan, append);
  } else {
    throw Error('invalid scoped note plan kind');
  }
  return stageBytes;
}
