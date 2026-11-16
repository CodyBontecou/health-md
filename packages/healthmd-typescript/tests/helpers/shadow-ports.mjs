import { createHash, randomBytes } from 'node:crypto';

const CHUNK = 65_536;
const DEFAULTS = Object.freeze({ semanticResultBytes: 33_554_432, artifactBytes: 8_388_608, apiArtifactBytes: 33_554_432,
  totalArtifactBytes: 33_554_432, nativeSpoolBytes: 67_108_864 });
const failure = code => Object.assign(new Error(code), { code });
function decimal(text) {
  if (typeof text !== 'string' || text.length > 16 || !/^(0|[1-9][0-9]*)$/.test(text)) throw failure('host_sequence_invalid');
  const value = BigInt(text);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw failure('host_limit_exceeded');
  return Number(value);
}
function chunk(bytes) {
  if (!(bytes instanceof Uint8Array)) throw failure('host_sequence_invalid');
  if (bytes.byteLength > CHUNK) throw failure('host_limit_exceeded');
}

/** Synthetic, process-local test authority only. No filesystem, network or credential capability. */
export function createShadowTestPorts({ limits: overrides = {} } = {}) {
  const limits = { ...DEFAULTS };
  for (const [name, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(DEFAULTS, name) || !Number.isSafeInteger(value) || value < 0 || value > DEFAULTS[name]) throw failure('host_limit_exceeded');
    limits[name] = value;
  }
  let disposed = false;
  let totalBytes = 0;
  let artifactBytes = 0;
  const hashes = new Map();
  const spools = new Map();
  const alive = () => { if (disposed) throw failure('host_disposed'); };
  const own = (map, handle) => {
    alive();
    const entry = map.get(handle);
    if (!entry) throw failure('host_sequence_invalid');
    return entry;
  };
  const handle = prefix => prefix + randomBytes(32).toString('hex');
  const ports = Object.freeze({
    sha256: Object.freeze({
      async create() {
        alive(); const id = handle('sha256:'); hashes.set(id, { hash: createHash('sha256'), bytes: 0 }); return id;
      },
      async update(id, bytes) {
        const entry = own(hashes, id); chunk(bytes);
        if (entry.bytes + bytes.length > limits.nativeSpoolBytes) throw failure('host_limit_exceeded');
        entry.hash.update(bytes); entry.bytes += bytes.length;
      },
      async finish(id) {
        const entry = own(hashes, id); const digest = entry.hash.digest('hex'); hashes.delete(id); return digest;
      },
      async discard(id) { own(hashes, id); hashes.delete(id); },
    }),
    spool: Object.freeze({
      async begin(purpose, maximumByteCountDecimal) {
        alive();
        if (purpose !== 'semantic_result' && purpose !== 'artifact' && purpose !== 'api_artifact') throw failure('host_scope_unsupported');
        const maximum = decimal(maximumByteCountDecimal);
        if (maximum > limits[purpose === 'artifact' ? 'artifactBytes' : purpose === 'api_artifact' ? 'apiArtifactBytes' : 'semanticResultBytes']) throw failure('host_limit_exceeded');
        const id = handle('spool:');
        spools.set(id, { purpose, maximum, bytes: 0, chunks: [], hash: createHash('sha256'), sealed: false });
        return id;
      },
      async append(id, offsetDecimal, bytes) {
        const entry = own(spools, id);
        if (entry.sealed || decimal(offsetDecimal) !== entry.bytes) throw failure('host_sequence_invalid');
        chunk(bytes);
        if (entry.bytes + bytes.length > entry.maximum || totalBytes + bytes.length > limits.nativeSpoolBytes ||
          entry.purpose !== 'semantic_result' && artifactBytes + bytes.length > limits.totalArtifactBytes) throw failure('host_limit_exceeded');
        // Validate every boundary before copying or mutating any committed state.
        const owned = new Uint8Array(bytes);
        entry.hash.update(owned);
        if (owned.length > 0) entry.chunks.push(owned);
        entry.bytes += owned.length;
        totalBytes += owned.length;
        if (entry.purpose !== 'semantic_result') artifactBytes += owned.length;
      },
      async seal(id, descriptor) {
        const entry = own(spools, id);
        if (entry.sealed || !descriptor || decimal(descriptor.byteCountDecimal) !== entry.bytes) throw failure('host_sequence_invalid');
        if (typeof descriptor.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(descriptor.sha256) || entry.hash.copy().digest('hex') !== descriptor.sha256) throw failure('host_digest_mismatch');
        entry.sealed = true;
        entry.hash = undefined;
      },
      async read(id, offsetDecimal, maximumBytes) {
        const entry = own(spools, id);
        if (!entry.sealed) throw failure('host_sequence_invalid');
        const offset = decimal(offsetDecimal);
        if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > CHUNK) throw failure('host_limit_exceeded');
        if (offset > entry.bytes) throw failure('host_sequence_invalid');
        const output = new Uint8Array(Math.min(maximumBytes, entry.bytes - offset));
        let position = 0; let written = 0;
        for (const bytes of entry.chunks) {
          const begin = Math.max(0, offset - position);
          const count = Math.min(bytes.length - begin, output.length - written);
          if (count > 0) { output.set(bytes.subarray(begin, begin + count), written); written += count; }
          position += bytes.length;
          if (written === output.length) break;
        }
        return output;
      },
      async drop(id) {
        const entry = own(spools, id); totalBytes -= entry.bytes;
        if (entry.purpose !== 'semantic_result') artifactBytes -= entry.bytes;
        entry.chunks.length = 0; spools.delete(id);
      },
    }),
    async yieldToHost() { alive(); await new Promise(resolve => setImmediate(resolve)); alive(); },
  });
  return Object.freeze({ ports,
    inspection() { return Object.freeze({ disposed, totalBytes, artifactBytes, hashCount: hashes.size,
      spools: Object.freeze([...spools.values()].map(({ purpose, maximum, bytes, sealed }) => Object.freeze({ purpose, maximum, bytes, sealed }))) }); },
    async dispose() { disposed = true; hashes.clear(); spools.clear(); totalBytes = 0; artifactBytes = 0; },
  });
}
