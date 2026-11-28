(() => {
  const { planAppleFileBackedAppend } = modules["operations/internal/apple-file-backed-append.js"];

  function decimal(value) {
    if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value)) {
      throw Error("invalid_append_byte_count");
    }
    return BigInt(value);
  }

  function nibble(code) {
    if (code >= 48 && code <= 57) return code - 48;
    if (code >= 97 && code <= 102) return code - 87;
    throw Error("invalid_append_read");
  }

  async function execute(destination, source, nativeRead, isCancelled) {
    function read(side, offset, length) {
      const hex = nativeRead(side, offset.toString(), length);
      if (typeof hex !== "string" || hex.length !== 2 * length) throw Error("invalid_append_read");
      const bytes = new Uint8Array(length);
      for (let index = 0; index < length; index++) {
        bytes[index] = 16 * nibble(hex.charCodeAt(2 * index)) + nibble(hex.charCodeAt(2 * index + 1));
      }
      return Promise.resolve(bytes);
    }

    const decision = await planAppleFileBackedAppend(
      { destinationBytes: destination === null ? null : decimal(destination), sourceBytes: decimal(source) },
      {
        readDestination: (offset, length) => read("destination", offset, length),
        readSource: (offset, length) => read("source", offset, length),
      },
      { isCancelled },
    );
    return { action: decision.action, outputBytes: decision.outputBytes.toString() };
  }
  return Object.freeze({ execute });
})();
