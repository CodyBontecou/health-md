// Kotlin's Char.isWhitespace includes Java space characters and control separators.
const kotlinWhitespace = /[\u0009-\u000d\u001c-\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;
const lines = /\r\n|\n|\r/u;
const heading = /^#{1,6}[ \t\v\f]+[^\u0085\u2028\u2029]*(?![\s\S])/u;
const managedHeadings = new Set([
  'sleep', 'activity', 'heart', 'vitals', 'body', 'nutrition', 'mobility',
  'reproductive health', 'mindfulness', 'workouts',
]);

function trimEnd(value: string): string {
  let end = value.length;
  while (end > 0 && kotlinWhitespace.test(value.charAt(end - 1))) end--;
  return value.slice(0, end);
}

function trimStart(value: string): string {
  let start = 0;
  while (start < value.length && kotlinWhitespace.test(value.charAt(start))) start++;
  return value.slice(start);
}

function splitFrontmatter(content: string) {
  if (content.startsWith('---')) {
    const opening = content.indexOf('\n');
    const closing = opening < 0 ? -1 : content.indexOf('\n---', opening + 1);
    if (closing >= 0) {
      const end = content.indexOf('\n', closing + 4);
      return {
        frontmatter: content.slice(opening + 1, closing),
        body: end < 0 ? '' : content.slice(end + 1),
      };
    }
  }
  return { frontmatter: '', body: content };
}

function frontmatterFields(existing: string, generated: string) {
  const fields = new Map<string, string>();
  for (const source of [existing, generated]) {
    for (const line of source.split(lines)) {
      const value = trimEnd(trimStart(line));
      if (value.startsWith('#')) continue;
      const colon = value.indexOf(':');
      if (colon > 0) fields.set(trimEnd(value.slice(0, colon)), trimStart(value.slice(colon + 1)));
    }
  }
  return fields;
}

type Section = { heading: string; lines: string[] };

function parseBody(body: string) {
  const preamble: string[] = [];
  const sections: Section[] = [];
  let current: Section | undefined;
  for (const line of body.split(lines)) {
    if (heading.test(line)) {
      current = { heading: line, lines: [] };
      sections.push(current);
    } else {
      (current?.lines ?? preamble).push(line);
    }
  }
  return { preamble: trimEnd(preamble.join('\n')), sections };
}

function managedKey(value: string): string | undefined {
  const match = value.toLowerCase().replace(/[^a-z0-9 ]/gu, '').replace(/ +/gu, ' ').trim();
  if (match.startsWith('health data')) return 'health data';
  return managedHeadings.has(match) ? match : undefined;
}

function mergeBody(existing: string, generated: string): string {
  const incumbent = parseBody(existing);
  const replacement = parseBody(generated);
  if (!replacement.sections.length) return existing;
  if (!incumbent.sections.length) return generated;

  const pending = new Map<string, Section>();
  for (const section of replacement.sections) {
    const key = managedKey(section.heading);
    if (key !== undefined) pending.set(key, section);
  }
  const sections = incumbent.sections.map(section => {
    const key = managedKey(section.heading);
    if (key === undefined) return section;
    const next = pending.get(key);
    pending.delete(key);
    return next ?? section;
  });
  sections.push(...pending.values());

  const preamble = incumbent.preamble || replacement.preamble;
  const content = sections.map(section => trimEnd(section.heading) + '\n' + trimEnd(section.lines.join('\n')) + '\n').join('\n');
  return preamble ? preamble + '\n\n' + content : content;
}

/** Matches the Android Kotlin writer's UPDATE semantics for Markdown and Bases. */
export function mergeAndroidMarkdown(existing: string, generated: string): string {
  if (!trimEnd(existing)) return generated;
  const incumbent = splitFrontmatter(existing);
  const replacement = splitFrontmatter(generated);
  const fields = frontmatterFields(incumbent.frontmatter, replacement.frontmatter);
  const yaml = [...fields].map(([key, value]) => value ? `${key}: ${value}` : `${key}:`).join('\n');
  const frontmatter = yaml ? '---\n' + trimEnd(yaml) + '\n---\n\n' : '';
  return frontmatter + trimEnd(mergeBody(incumbent.body, replacement.body)) + '\n';
}
