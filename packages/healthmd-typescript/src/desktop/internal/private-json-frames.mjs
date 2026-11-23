/** Read a private native pipe as complete LF-delimited UTF-8 JSON frames. */
export async function* readPrivateJsonFrames(input, maximumLineBytes) {
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let frame = Buffer.alloc(0);
  let length = 0;
  for await (const chunk of input) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      const nextLength = length + end - start;
      if (nextLength > maximumLineBytes) throw Error('oversized native frame');
      if (length === 0 && newline >= 0) {
        const value = JSON.parse(utf8.decode(chunk.subarray(start, end)));
        start = newline + 1;
        yield value;
        continue;
      }

      if (frame.length < nextLength) {
        const capacity = Math.min(maximumLineBytes, Math.max(4096, frame.length * 2, nextLength));
        const grown = Buffer.allocUnsafe(capacity);
        frame.copy(grown, 0, 0, length);
        frame = grown;
      }
      chunk.copy(frame, length, start, end);
      length = nextLength;
      if (newline < 0) break;
      const value = JSON.parse(utf8.decode(frame.subarray(0, length)));
      length = 0;
      start = newline + 1;
      yield value;
    }
  }
  if (length !== 0) throw Error('incomplete native frame');
}

/** Check an inner binary field's own limit before allocating its decoded bytes. */
export function decodePrivateBase64(value, maximumBytes) {
  if (typeof value !== 'string' || value.length > 4 * Math.ceil(maximumBytes / 3)) {
    throw Error('invalid native bytes');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > maximumBytes || bytes.toString('base64') !== value) {
    throw Error('invalid native bytes');
  }
  return bytes;
}
