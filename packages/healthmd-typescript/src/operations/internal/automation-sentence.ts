const automationSentenceTokens = ['when', 'range', 'metrics', 'where', 'formats', 'note'] as const;
export type AutomationSentenceToken = typeof automationSentenceTokens[number];

type Choices = Readonly<Partial<Record<AutomationSentenceToken, string>>>;
// Native emphasis uses grapheme boundaries on Apple and code units on Android.
const splitSensitive = /[\p{M}\p{Cf}\p{Sk}\p{Regional_Indicator}\u0D4E\u1100-\u11FF\uA960-\uA97F\uD7B0-\uD7FF\r\n]/u;
export type AutomationDayPeriod = 'morning' | 'afternoon' | 'evening' | 'night';

export function automationDayPeriod(hour: number): AutomationDayPeriod | undefined {
  if (!Number.isSafeInteger(hour)) return undefined;
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 21) return 'evening';
  return 'night';
}

export type AutomationSentenceSegment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'choice'; readonly token: AutomationSentenceToken; readonly text: string };

function isToken(name: string): name is AutomationSentenceToken {
  return automationSentenceTokens.some((token) => token === name);
}

/** Resolves the shared native grammar, returning undefined for ambiguous templates or emphasis. */
export function projectAutomationSentence(
  template: string,
  values: Choices,
  emphasis: Choices = {},
): readonly AutomationSentenceSegment[] | undefined {
  const groupPattern = /\[([^\[\]]*)\]/gu;
  const placeholderPattern = /\{([^{}\[\]]*)\}/gu;
  const delimiters = /[\[\]{}]/u;
  if (/[\[\]{}][\p{M}\u200C\u200D]|[\p{Cf}\u0D4E][\[\]{}]/u.test(template)) return undefined;
  if (delimiters.test(template.replace(/\[[^\[\]]*\]|\{[^{}\[\]]*\}/gu, ''))) return undefined;

  const segments: AutomationSentenceSegment[] = [];
  function appendText(text: string): void {
    if (text === '') return;
    const last = segments.at(-1);
    if (last?.kind === 'text') segments[segments.length - 1] = { kind: 'text', text: last.text + text };
    else segments.push({ kind: 'text', text });
  }

  let rejected = false;
  const resolved = template.replace(groupPattern, (_, group: string) => {
    let complete = true;
    for (const [, name = ''] of group.matchAll(placeholderPattern)) {
      // Native implementations disagree on unknown placeholders in optional groups.
      if (!isToken(name)) rejected = true;
      else if (values[name] === undefined) complete = false;
    }
    if (delimiters.test(group.replace(placeholderPattern, ''))) rejected = true;
    return complete ? group : '';
  });
  if (rejected) return undefined;

  let cursor = 0;
  for (const match of resolved.matchAll(placeholderPattern)) {
    const [placeholder, token = ''] = match;
    appendText(resolved.slice(cursor, match.index));
    cursor = match.index + placeholder.length;
    if (!isToken(token)) {
      appendText(placeholder);
      continue;
    }
    const value = values[token];
    if (value === undefined) {
      appendText(placeholder);
      continue;
    }
    const part = emphasis[token];
    if (!part || part === value) {
      segments.push({ kind: 'choice', token, text: value });
      continue;
    }
    // Keep partial emphasis to text where the two native searches agree.
    if (splitSensitive.test(part) || splitSensitive.test(value) ||
        part !== part.normalize('NFC') || value !== value.normalize('NFC')) return undefined;
    const index = value.indexOf(part);
    if (index < 0) segments.push({ kind: 'choice', token, text: value });
    else {
      appendText(value.slice(0, index));
      segments.push({ kind: 'choice', token, text: part });
      appendText(value.slice(index + part.length));
    }
  }
  appendText(resolved.slice(cursor));
  return segments;
}
