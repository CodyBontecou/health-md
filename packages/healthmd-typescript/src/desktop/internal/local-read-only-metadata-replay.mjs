import { createHash } from 'node:crypto';
import { decodePrivateBase64 } from './private-json-frames.mjs';

// Input digests and output bounds from the synthetic Rust LocalReadOnly stdio witnesses.
const metadataWitnesses = new Map([
  ['92858bba36f74d39cc70999c4ee9fedf3fffc238bf5adc841fb4684592393812', 137_959],
  ['7b0dffc4cb928496b3fbc3311b7465cc55cd1d2297f5a11d28583567018c6a26', 98_542],
  ['e7e83ea5ee4aeb8f912c839ebc486cbc7faa59b4a59157448bed9c88ba92d4a1', 52_076],
]);
const doctorWitness = '42e328777feaeb406e36eebdd9444903f4571b4f5a1ed223102d73c7b5016729';

export async function replayLocalReadOnlyMetadata(frame) {
  if (frame.role !== 'mcp_local_read_only_metadata_replay' || frame.version !== 1 ||
      !Object.hasOwn(frame, 'transcript')) {
    throw Error('invalid metadata replay');
  }
  const input = decodePrivateBase64(frame.transcript, 4096);
  const digest = createHash('sha256').update(input).digest('hex');
  const withDoctor = digest === doctorWitness;
  const outputLimit = withDoctor ? 92_631 : metadataWitnesses.get(digest);
  if (outputLimit === undefined || Object.keys(frame).length !== (withDoctor ? 4 : 3) ||
      (withDoctor && !Object.hasOwn(frame, 'doctorProofs'))) throw Error('invalid metadata replay');
  const proofs = withDoctor ? admitDoctorProofs(frame.doctorProofs) : [];
  const { serveSyntheticLocalReadOnlyMetadataSession, serveSyntheticLocalReadOnlyMetadataWithUnpairedDoctor } =
    await import('../mcp-local-direct-capabilities-conformance.js');
  const sha = createHash('sha256');
  let bytes = 0;
  const stream = (async function* () { yield input; })();
  const write = async line => {
    bytes += Buffer.byteLength(line);
    if (bytes > outputLimit) throw Error('oversized metadata replay');
    sha.update(line);
  };
  if (withDoctor) {
    const scope = Object.freeze({ version: 1, route: 'local_read_only_mcp_metadata_with_unpaired_doctor', hasRead: true });
    await serveSyntheticLocalReadOnlyMetadataWithUnpairedDoctor(scope, stream, write, Object.freeze({
      async readUnpairedDoctor() {
        const proof = proofs.shift();
        if (proof === undefined) throw Error('missing native doctor proof');
        return proof;
      },
    }));
    if (proofs.length !== 0) throw Error('unused native doctor proof');
  } else {
    const scope = Object.freeze({ version: 1, route: 'local_read_only_mcp_metadata_session', hasRead: true });
    await serveSyntheticLocalReadOnlyMetadataSession(scope, stream, write);
  }
  return { bytes, sha256: sha.digest('hex') };
}

function admitDoctorProofs(value) {
  if (!Array.isArray(value) || value.length !== 2) throw Error('invalid native doctor proofs');
  return value.map(proof => {
    if (proof === null || typeof proof !== 'object' || Array.isArray(proof) || Object.keys(proof).length !== 2 ||
        !Object.hasOwn(proof, 'source') || !Object.hasOwn(proof, 'wake') ||
        proof.source !== 'unpaired' || proof.wake !== 'disabled_wait_only') throw Error('invalid native doctor proof');
    return Object.freeze({ source: proof.source, wake: proof.wake });
  });
}
