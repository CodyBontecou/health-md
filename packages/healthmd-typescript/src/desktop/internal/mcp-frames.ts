// Private compiled host bound. Production MCP framing uses a separate boundary.
const maximumFrameBytes = 1024 * 1024;

/** Delivers independently owned frames and waits for the final frame before returning. */
export async function pumpAgentDataConformanceFrames(
  input: AsyncIterable<Uint8Array>,
  handle: (frame: Uint8Array) => Promise<void>,
): Promise<void> {
  let pending = new Uint8Array(0);
  let length = 0;

  function append(bytes: Uint8Array): void {
    const needed = length + bytes.length;
    if (needed > maximumFrameBytes) throw Error('private frame bound');
    if (needed > pending.length) {
      const capacity = Math.min(maximumFrameBytes, Math.max(needed, pending.length * 2));
      const grown = new Uint8Array(capacity);
      grown.set(pending.subarray(0, length));
      pending = grown;
    }
    pending.set(bytes, length);
    length = needed;
  }

  async function emit(): Promise<void> {
    const frame = pending.slice(0, length);
    length = 0;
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
  if (length !== 0) await emit();
}
