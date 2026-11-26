interface ExistingProperty {
  readonly key: number;
  readonly text: string;
}

interface IncomingProperty {
  readonly key: number;
  readonly lines: readonly string[];
}

export type ScopedNoteFrontmatterInput =
  | { readonly kind: 'plain'; readonly existing: string; readonly generated: string }
  | {
    readonly kind: 'splice';
    readonly opening: string;
    readonly closing: string;
    readonly suffix: string;
    readonly lineEnding: '\r\n' | '\r' | '\n';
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

/**
 * Render the frontmatter-only splice after the native parser admits the capture and YAML.
 * Keys are request-local IDs for the native parser's equality classes.
 */
export function renderScopedNoteFrontmatter(input: ScopedNoteFrontmatterInput): string {
  if (input?.kind === 'plain' && fieldCount(input, 3) && text(input.generated) && text(input.existing)) {
    return input.existing === '' ? input.generated : input.generated + '\n' + input.existing;
  }
  if (input?.kind !== 'splice' || !fieldCount(input, 7) ||
      !text(input.opening) || !text(input.closing) || !text(input.suffix) ||
      !['\n', '\r\n', '\r'].includes(input.lineEnding) ||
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
  const output = [input.opening];
  const { lineEnding } = input;
  function append(lines: readonly string[]) {
    output.push(lines.join(lineEnding) + lineEnding);
  }
  for (const segment of input.existing) {
    if (text(segment)) {
      output.push(segment);
      continue;
    }
    if (!fieldCount(segment, 2) || !key(segment.key) || !text(segment.text)) {
      throw Error('invalid_scoped_note_frontmatter');
    }
    const replacement = replacements.get(segment.key);
    if (!replacement) {
      output.push(segment.text);
    } else if (!written.has(segment.key)) {
      append(replacement);
      written.add(segment.key);
    }
  }
  for (const [id, lines] of replacements) {
    if (!written.has(id)) append(lines);
  }
  output.push(input.closing, input.suffix);
  return output.join('');
}
