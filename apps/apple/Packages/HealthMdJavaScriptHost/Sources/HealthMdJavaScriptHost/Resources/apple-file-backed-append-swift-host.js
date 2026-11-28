globalThis.HealthMdAppleFileBackedAppendSwiftHost = (() => {
"use strict";
const modules = Object.create(null);
modules["operations/internal/apple-file-backed-append.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAppleFileBackedAppend = planAppleFileBackedAppend;
const maximumByteCount = (1n << 64n) - 1n;
const maximumReadBytes = 128 * 1024;
const separator = Uint8Array.of(0x0a, 0x0a);
const separatorBytes = BigInt(separator.length);
function validByteCount(value) {
    return typeof value === 'bigint' && value >= 0n && value <= maximumByteCount;
}
function equalBytes(left, right) {
    return left.length === right.length && left.every((byte, index) => byte === right[index]);
}
/** Plan a file-backed Apple Append using byte observations from the native owner.
 * A null destination is absent. An observed empty file remains a destination.
 * Native callers still own publication and validate that the observation is current.
 */
async function planAppleFileBackedAppend(input, ports, cancellation) {
    function checkpoint() {
        if (cancellation.isCancelled())
            throw Error('cancelled');
    }
    async function readExact(read, offset, length) {
        checkpoint();
        const bytes = await read(offset, length);
        checkpoint();
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length)
            throw Error('invalid_append_read');
        // Own the observation before another native call can reuse its buffer.
        return new Uint8Array(bytes);
    }
    async function sourceMatches(offset, sourceBytes) {
        for (let compared = 0n; compared < sourceBytes;) {
            const remaining = sourceBytes - compared;
            const length = Number(remaining < maximumReadBytes ? remaining : maximumReadBytes);
            const left = await readExact(ports.readDestination, offset + compared, length);
            const right = await readExact(ports.readSource, compared, length);
            if (!equalBytes(left, right))
                return false;
            compared += BigInt(length);
        }
        return true;
    }
    checkpoint();
    const { destinationBytes, sourceBytes } = input;
    if (!validByteCount(sourceBytes) || (destinationBytes !== null && !validByteCount(destinationBytes))) {
        throw Error('invalid_append_byte_count');
    }
    if (destinationBytes === null)
        return { action: 'create', outputBytes: sourceBytes };
    const appendedBlockBytes = sourceBytes + separatorBytes;
    let duplicate = false;
    if (destinationBytes === sourceBytes) {
        duplicate = await sourceMatches(0n, sourceBytes);
    }
    else if (destinationBytes >= appendedBlockBytes) {
        const start = destinationBytes - appendedBlockBytes;
        const marker = await readExact(ports.readDestination, start, separator.length);
        duplicate = equalBytes(marker, separator) && await sourceMatches(start + separatorBytes, sourceBytes);
    }
    checkpoint();
    if (duplicate)
        return { action: 'keep', outputBytes: destinationBytes };
    const outputBytes = destinationBytes + appendedBlockBytes;
    if (outputBytes > maximumByteCount)
        throw Error('append_size_overflow');
    return { action: 'append', outputBytes };
}

return Object.freeze(exports);
})();

return (() => {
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

})();
