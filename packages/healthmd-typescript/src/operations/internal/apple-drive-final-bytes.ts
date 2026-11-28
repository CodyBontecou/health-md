import { decodeUtf8, encodeUtf8 } from '../../encoding/utf8.js';
import { mergeAppleMarkdownUpdate } from '../../render/internal/apple-markdown-update.js';
import { isAppleYamlMarkerAt as isStandaloneAppleCharacterAt } from '../../render/internal/apple-markdown-yaml-keys.js';

type WriteIntent = 'overwrite' | 'append' | 'markdown_update' | 'daily_note_merge';

interface NativeDailyNotePolicy {
  readonly recordProfile: 'apple-v8' | 'apple-v11';
  /** Validates the frozen policy and applies the native scoped-note merge to this baseline. */
  merge(existing: string): string;
}

interface FinalByteInput {
  readonly intent: WriteIntent;
  /** A missing baseline here has already passed native destination admission. */
  readonly baseline: Uint8Array | null;
  readonly fragment: Uint8Array;
  readonly dailyNotePolicy?: NativeDailyNotePolicy;
}

type FinalByteDecision =
  | { readonly outcome: 'merged'; readonly bytes: Uint8Array }
  | { readonly outcome: 'remote_conflict' };

const separator = Uint8Array.of(10, 10);
const conflict: FinalByteDecision = Object.freeze({ outcome: 'remote_conflict' });

function decodeAppleText(bytes: Uint8Array): string | undefined {
  const text = decodeUtf8(bytes);
  // Foundation's UTF-8 initializer discards a single leading byte-order mark.
  return text?.startsWith('\ufeff') ? text.slice(1) : text;
}

function matchesAt(bytes: Uint8Array, fragment: Uint8Array, start: number): boolean {
  return fragment.every((byte, index) => bytes[start + index] === byte);
}

function appendBytes(baseline: Uint8Array, fragment: Uint8Array): Uint8Array {
  const suffix = baseline.length - fragment.length - separator.length;
  if ((baseline.length === fragment.length && matchesAt(baseline, fragment, 0))
    || (suffix >= 0 && matchesAt(baseline, separator, suffix)
      && matchesAt(baseline, fragment, suffix + separator.length))) {
    return new Uint8Array(baseline);
  }
  const joined = new Uint8Array(baseline.length + separator.length + fragment.length);
  joined.set(baseline);
  joined.set(separator, baseline.length);
  joined.set(fragment, baseline.length + separator.length);
  return joined;
}

function containsScopedCapture(text: string): boolean {
  for (const marker of ['healthmd_injection_kind', 'healthmd_daily_injection_v']) {
    for (let start = text.indexOf(marker); start >= 0; start = text.indexOf(marker, start + 1)) {
      const end = start + marker.length - 1;
      if (isStandaloneAppleCharacterAt(text, start, marker.charAt(0))
        && isStandaloneAppleCharacterAt(text, end, marker.charAt(marker.length - 1))) return true;
    }
  }
  return false;
}

/** Composes already-admitted bytes before the native Drive runner persists the final spool. */
export function mergeAppleDriveFinalBytes(input: FinalByteInput): FinalByteDecision {
  const { intent, baseline, fragment, dailyNotePolicy } = input;
  if (intent === 'overwrite' || (baseline === null && intent !== 'daily_note_merge')) {
    return { outcome: 'merged', bytes: new Uint8Array(fragment) };
  }

  const prior = baseline ?? new Uint8Array(0);
  const existing = decodeAppleText(prior);
  const generated = decodeAppleText(fragment);
  if (existing === undefined || generated === undefined) return conflict;
  if (intent === 'append') return { outcome: 'merged', bytes: appendBytes(prior, fragment) };

  const preservePreamble = intent === 'daily_note_merge';
  if (preservePreamble) {
    const scoped = containsScopedCapture(existing) || containsScopedCapture(generated);
    if (dailyNotePolicy !== undefined) {
      // Even an ordinary v8 note must pass the native policy's validation.
      const merged = dailyNotePolicy.merge(existing);
      if (dailyNotePolicy.recordProfile === 'apple-v11' || scoped) {
        const bytes = encodeUtf8(merged);
        return bytes === undefined ? conflict : { outcome: 'merged', bytes };
      }
    } else if (scoped) {
      return conflict;
    }
  }
  const result = mergeAppleMarkdownUpdate(existing, generated, preservePreamble);
  if (result.outcome === 'rejected') return conflict;
  const bytes = encodeUtf8(result.content);
  return bytes === undefined ? conflict : { outcome: 'merged', bytes };
}
