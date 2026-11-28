import { createHash } from 'node:crypto';
import { decodePrivateBase64 } from './private-json-frames.mjs';

// Input digests and output bounds from the synthetic Rust LocalReadOnly stdio witnesses.
const metadataWitnesses = new Map([
  ['92858bba36f74d39cc70999c4ee9fedf3fffc238bf5adc841fb4684592393812', 137_959],
  ['7b0dffc4cb928496b3fbc3311b7465cc55cd1d2297f5a11d28583567018c6a26', 98_542],
  ['e7e83ea5ee4aeb8f912c839ebc486cbc7faa59b4a59157448bed9c88ba92d4a1', 52_076],
]);
const doctorWitness = '42e328777feaeb406e36eebdd9444903f4571b4f5a1ed223102d73c7b5016729';
const sourceWitness = '9669858f8469e07701294b7f6ed1f448e2295a7af2b0ff0f83e00ec7bf7c6f2e';

export async function replayLocalReadOnlyMetadata(frame) {
  if (frame.role !== 'mcp_local_read_only_metadata_replay' || frame.version !== 1 ||
      !Object.hasOwn(frame, 'transcript')) {
    throw Error('invalid metadata replay');
  }
  const input = decodePrivateBase64(frame.transcript, 4096);
  const digest = createHash('sha256').update(input).digest('hex');
  const withSource = digest === sourceWitness;
  const withDoctor = withSource || digest === doctorWitness;
  const outputLimit = withSource ? 3_701 : withDoctor ? 92_631 : metadataWitnesses.get(digest);
  if (outputLimit === undefined || Object.keys(frame).length !== (withSource ? 5 : withDoctor ? 4 : 3) ||
      (withDoctor && !Object.hasOwn(frame, 'doctorProofs')) ||
      (withSource && !Object.hasOwn(frame, 'statusProofs'))) throw Error('invalid metadata replay');
  const doctorProofs = withDoctor ? admitProofs(frame.doctorProofs, withSource ? 1 : 2,
    { source: 'unpaired', wake: 'disabled_wait_only' }) : [];
  const statusProofs = withSource ? admitProofs(frame.statusProofs, 2,
    { source: 'unpaired', deviceSelection: 'unspecified' }) : [];
  const session = await import('../mcp-local-direct-capabilities-conformance.js');
  const sha = createHash('sha256');
  let bytes = 0;
  const stream = (async function* () { yield input; })();
  const write = async line => {
    bytes += Buffer.byteLength(line);
    if (bytes > outputLimit) throw Error('oversized metadata replay');
    sha.update(line);
  };
  const consume = proofs => {
    const proof = proofs.shift();
    if (proof === undefined) throw Error('missing native source proof');
    return proof;
  };
  if (withSource) {
    const scope = Object.freeze({ version: 1, route: 'local_read_only_mcp_metadata_with_unpaired_source', hasRead: true });
    await session.serveSyntheticLocalReadOnlyMetadataWithUnpairedSource(scope, stream, write, Object.freeze({
      doctor: Object.freeze({ async readUnpairedDoctor() { return consume(doctorProofs); } }),
      status: Object.freeze({ async readUnpairedStatus() { return consume(statusProofs); } }),
    }));
  } else if (withDoctor) {
    const scope = Object.freeze({ version: 1, route: 'local_read_only_mcp_metadata_with_unpaired_doctor', hasRead: true });
    await session.serveSyntheticLocalReadOnlyMetadataWithUnpairedDoctor(scope, stream, write, Object.freeze({
      async readUnpairedDoctor() { return consume(doctorProofs); },
    }));
  } else {
    const scope = Object.freeze({ version: 1, route: 'local_read_only_mcp_metadata_session', hasRead: true });
    await session.serveSyntheticLocalReadOnlyMetadataSession(scope, stream, write);
  }
  if (doctorProofs.length !== 0 || statusProofs.length !== 0) throw Error('unused native source proof');
  return { bytes, sha256: sha.digest('hex') };
}

function admitProofs(value, count, expected) {
  if (!Array.isArray(value) || value.length !== count) throw Error('invalid native source proofs');
  const keys = Object.keys(expected);
  return value.map(proof => {
    if (proof === null || typeof proof !== 'object' || Array.isArray(proof) || Object.keys(proof).length !== keys.length ||
        keys.some(key => !Object.hasOwn(proof, key) || proof[key] !== expected[key])) throw Error('invalid native source proof');
    return Object.freeze({ ...proof });
  });
}
