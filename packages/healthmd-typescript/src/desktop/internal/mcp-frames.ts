// Keep the private host bound separate from the scoped incumbent transport probe.
const privateMaximumFrameBytes = 1024 * 1024;
export const incumbentMaximumFrameBytes = 2 * 1024 * 1024;

/** Lossy decoding can replace each invalid input byte with three UTF-8 bytes. */
export const incumbentMaximumDecodedBytes = 3 * incumbentMaximumFrameBytes;

/** Delivers independently owned frames and waits for the final frame before returning. */
export function pumpAgentDataConformanceFrames(
  input: AsyncIterable<Uint8Array>,
  handle: (frame: Uint8Array) => Promise<void>,
): Promise<void> {
  return pumpFrames(input, handle, privateMaximumFrameBytes, false);
}

/** Incumbent byte framing emits a parse-error sentinel for an oversized line, then resumes. */
export function pumpIncumbentAgentDataFrames(
  input: AsyncIterable<Uint8Array>,
  handle: (frame: Uint8Array) => Promise<void>,
): Promise<void> {
  return pumpFrames(input, handle, incumbentMaximumFrameBytes, true);
}

async function pumpFrames(
  input: AsyncIterable<Uint8Array>,
  handle: (frame: Uint8Array) => Promise<void>,
  maximum: number,
  recoverOverflow: boolean,
): Promise<void> {
  let pending = new Uint8Array(0);
  let length = 0;
  let overflow = false;

  function append(bytes: Uint8Array): void {
    if (overflow) return;
    const needed = length + bytes.length;
    if (needed > maximum) {
      if (!recoverOverflow) throw Error('private frame bound');
      length = 0;
      overflow = true;
      return;
    }
    if (needed > pending.length) {
      const capacity = Math.min(maximum, Math.max(needed, pending.length * 2));
      const grown = new Uint8Array(capacity);
      grown.set(pending.subarray(0, length));
      pending = grown;
    }
    pending.set(bytes, length);
    length = needed;
  }

  async function emit(): Promise<void> {
    const frame = overflow ? new Uint8Array([0x7B]) : pending.slice(0, length);
    length = 0;
    overflow = false;
    await handle(frame);
  }

  for await (const chunk of input) {
    let start = 0;
    for (let end = 0; end < chunk.length; end++) {
      if (chunk[end] !== 10) continue;
      append(chunk.subarray(start, end));
      await emit();
      start = end + 1;
    }
    append(chunk.subarray(start));
  }
  if (length !== 0 || overflow) await emit();
}

// Rust str::trim follows Unicode White_Space, including NEL and excluding U+FEFF.
const rustWhitespace = /[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/u;

export function trimIncumbentStdioText(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && rustWhitespace.test(text.charAt(start))) start++;
  while (start < end && rustWhitespace.test(text.charAt(end - 1))) end--;
  return text.slice(start, end);
}
