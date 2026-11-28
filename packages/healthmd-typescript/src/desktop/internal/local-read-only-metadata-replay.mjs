import { createHash } from 'node:crypto';
import { decodePrivateBase64 } from './private-json-frames.mjs';

// Input digests and output bounds from the synthetic Rust LocalReadOnly stdio witnesses.
const metadataWitnesses = new Map([
  ['92858bba36f74d39cc70999c4ee9fedf3fffc238bf5adc841fb4684592393812', 137_959],
  ['7b0dffc4cb928496b3fbc3311b7465cc55cd1d2297f5a11d28583567018c6a26', 98_542],
  ['e7e83ea5ee4aeb8f912c839ebc486cbc7faa59b4a59157448bed9c88ba92d4a1', 52_076],
]);

export async function replayLocalReadOnlyMetadata(frame) {
  if (frame.role !== 'mcp_local_read_only_metadata_replay' || frame.version !== 1 ||
      Object.keys(frame).length !== 3 || !Object.hasOwn(frame, 'transcript')) {
    throw Error('invalid metadata replay');
  }
  const input = decodePrivateBase64(frame.transcript, 4096);
  const outputLimit = metadataWitnesses.get(createHash('sha256').update(input).digest('hex'));
  if (outputLimit === undefined) throw Error('invalid metadata replay');
  const { serveSyntheticLocalReadOnlyMetadataSession } = await import('../mcp-local-direct-capabilities-conformance.js');
  const scope = Object.freeze({ version: 1, route: 'local_read_only_mcp_metadata_session', hasRead: true });
  const sha = createHash('sha256');
  let bytes = 0;
  await serveSyntheticLocalReadOnlyMetadataSession(scope, (async function* () { yield input; })(), async line => {
    bytes += Buffer.byteLength(line);
    if (bytes > outputLimit) throw Error('oversized metadata replay');
    sha.update(line);
  });
  return { bytes, sha256: sha.digest('hex') };
}
