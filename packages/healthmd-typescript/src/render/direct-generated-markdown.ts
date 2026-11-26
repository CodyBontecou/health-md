const leadingWhitespace = /^[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;
const whitespace = /[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;

const knownHeadings = new Set([
  'sleep', 'activity', 'heart', 'vitals', 'body', 'nutrition', 'mindfulness', 'mobility',
  'hearing', 'workouts', 'medications',
]);

function trim(text: string): string {
  const start = leadingWhitespace.exec(text)?.[0].length ?? 0;
  let end = text.length;
  while (end > start && whitespace.test(text.charAt(end - 1))) end--;
  return text.slice(start, end);
}

function* lines(text: string) {
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline + 1;
    yield { start, end, content: text.slice(start, newline < 0 ? end : newline) };
    start = end;
  }
}

function* nativeLines(text: string) {
  for (const { end, content } of lines(text)) {
    yield text[end - 1] === '\n' && content.endsWith('\r') ? content.slice(0, -1) : content;
  }
}

function headingLevel(text: string): number {
  return /^(#+) /u.exec(text.replace(leadingWhitespace, ''))?.[1]?.length ?? 0;
}

function headingName(text: string): string {
  return text.replace(/^[# ]+/u, '').replace(/[^A-Za-z0-9 ]/gu, '').trim().replace(/ +/gu, ' ').toLowerCase();
}

function detectSectionLevel(text: string): number {
  for (const line of nativeLines(text)) {
    const level = headingLevel(line);
    if (level !== 0 && knownHeadings.has(headingName(line))) return level;
  }
  return 2;
}

type Section = { name: string; text: string };

function parse(text: string) {
  const level = detectSectionLevel(text);
  // Rust's split('\n') keeps the final empty piece and rendering appends LF to every piece.
  const document = text + '\n';
  const records = lines(document);
  const line = records.next();
  let bodyStart = 0;
  if (!line.done && trim(line.value.content) === '---') {
    for (const record of records) {
      if (trim(record.content) === '---') {
        bodyStart = record.end;
        break;
      }
    }
  }

  const sections: Section[] = [];
  let preambleEnd = document.length;
  let sectionStart = -1;
  let name = '';
  for (const record of lines(document.slice(bodyStart))) {
    if (headingLevel(record.content) !== level) continue;
    const start = bodyStart + record.start;
    if (sectionStart < 0) preambleEnd = start;
    else sections.push({ name, text: document.slice(sectionStart, start) });
    sectionStart = start;
    name = headingName(record.content);
  }
  if (sectionStart >= 0) sections.push({ name, text: document.slice(sectionStart) });
  return { frontmatter: document.slice(0, bodyStart), preamble: document.slice(bodyStart, preambleEnd), sections };
}

function frontmatterProperties(frontmatter: string): Map<string, string> {
  const fields = new Map<string, string>();
  let key: string | undefined;
  let value = '';
  let multiline = false;
  function save() {
    if (key === undefined) return;
    const start = /^\n+/u.exec(value)?.[0].length ?? 0;
    let end = value.length;
    while (end > start && value.charAt(end - 1) === '\n') end--;
    fields.set(key, value.slice(start, end));
  }
  for (const line of nativeLines(frontmatter)) {
    const trimmed = trim(line);
    if (trimmed === '---' || trimmed === '' && !multiline) continue;
    const colon = line.indexOf(':');
    if (colon >= 0 && (!multiline || !line.startsWith(' '))) {
      save();
      key = trim(line.slice(0, colon));
      value = trim(line.slice(colon + 1));
      multiline = value === '' || value === '|' || value === '>' ||
        value.startsWith('[') && !value.endsWith(']');
    } else if (multiline && key !== undefined) {
      if (value !== '') value += '\n';
      value += line;
      if (value.startsWith('[') && line.includes(']')) multiline = false;
    }
  }
  save();
  return fields;
}

function mergeFrontmatter(existing: string, incoming: string): string {
  const fields = frontmatterProperties(existing);
  const generated = frontmatterProperties(incoming);
  if (fields.size === 0) return incoming;
  if (generated.size === 0) return existing;
  for (const [key, value] of generated) fields.set(key, value);
  const output = ['---\n'];
  for (const [key, value] of fields) {
    if (!value.includes('\n') || value.startsWith('|\n') || value.startsWith('>\n')) {
      const rendered = value.replace(/^([|>])\n+/u, '$1\n');
      output.push(key + ': ' + rendered + '\n');
    } else {
      output.push(key + ':\n' + value + '\n');
    }
  }
  output.push('---\n');
  return output.join('');
}

/** Legacy desktop merge. The receiver admits any scoped-note role before calling this renderer. */
export function mergeDirectGeneratedMarkdown(existing: string, incoming: string, preservePreamble: boolean): string {
  const previous = parse(existing);
  const next = parse(incoming);
  const replacements = new Map(next.sections.map(section => [section.name, section.text]));
  const output = [
    mergeFrontmatter(previous.frontmatter, next.frontmatter),
    preservePreamble ? previous.preamble : next.preamble,
  ];
  for (const section of previous.sections) {
    output.push(replacements.get(section.name) ?? section.text);
    replacements.delete(section.name);
  }
  return output.concat([...replacements.values()]).join('');
}
