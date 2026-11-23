/** One connection owns its remaining buffered bytes until the response is sent. */
export function ingestSocketReader(socket) {
  const stream = socket.iterator({ destroyOnReturn: false });
  let remaining = Buffer.alloc(0);
  async function fill() {
    if (remaining.length !== 0) return true;
    const next = await stream.next();
    if (next.done) return false;
    remaining = next.value;
    return true;
  }
  function take(size) {
    const bytes = remaining.subarray(0, size);
    remaining = remaining.subarray(size);
    return bytes;
  }
  return {
    async readLine(limit) {
      const parts = [];
      let count = 0;
      while (await fill()) {
        const newline = remaining.indexOf(10);
        const lineBytes = newline < 0 ? remaining.length : newline;
        if (count + lineBytes > limit) return;
        const slice = take(lineBytes + Number(newline >= 0));
        parts.push(slice);
        count += slice.length;
        if (newline >= 0) return Buffer.concat(parts, count);
      }
      if (count !== 0) return Buffer.concat(parts, count);
    },
    async readBody(length) {
      const body = Buffer.allocUnsafe(length);
      let count = 0;
      while (count < length) {
        if (!await fill()) return;
        const slice = take(Math.min(length - count, remaining.length));
        slice.copy(body, count);
        count += slice.length;
      }
      return body;
    },
    async drain() {
      while (await fill()) remaining = Buffer.alloc(0);
    },
  };
}
