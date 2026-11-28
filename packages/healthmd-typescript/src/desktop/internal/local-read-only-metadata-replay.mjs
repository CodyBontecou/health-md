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
const sourceRecordsWitness = 'f978920ccd4e2c754e392fb3b8140983bc16c489dd8c81df1796f63899bf23f5';
const sourceRecordsPins = {
  requested: [290, '441289097907710effc52a5bf9d34827ae7474f4100c5a5af70432bbd3ac4302'],
  admitted: [288, '55c1d1fb73f4a8a11f9d14ac565758cabfc99236c1e876c41feed62c671d4825'],
};
const sourceRecordsOutcomes = new Map([
  ['bab9725c5356d60614ab744b13963f6fd041f4653a7ce45a0bf4ea8424670dbb',
    { bytes: 2_796, output: 4_352, schema: 'healthmd.native_validated_query_page' }],
  ['05805a3a20b43293ce74aae83c99a461946fae6ca2be0d0c959e8b8e40b55221',
    { bytes: 123, output: 1_117, schema: 'healthmd.native_validated_query_rejection' }],
]);

export async function replayLocalReadOnlyMetadata(frame) {
  if (frame.role !== 'mcp_local_read_only_metadata_replay' || frame.version !== 1 ||
      !Object.hasOwn(frame, 'transcript')) {
    throw Error('invalid metadata replay');
  }
  const input = decodePrivateBase64(frame.transcript, 4096);
  const digest = createHash('sha256').update(input).digest('hex');
  const withSource = digest === sourceWitness;
  const withDoctor = withSource || digest === doctorWitness;
  const withSourceRecords = digest === sourceRecordsWitness;
  if (Object.keys(frame).length !== (withSource ? 5 : withDoctor || withSourceRecords ? 4 : 3) ||
      (withDoctor && !Object.hasOwn(frame, 'doctorProofs')) ||
      (withSourceRecords && !Object.hasOwn(frame, 'sourceRecords')) ||
      (withSource && !Object.hasOwn(frame, 'statusProofs'))) throw Error('invalid metadata replay');
  const doctorProofs = withDoctor ? admitProofs(frame.doctorProofs, withSource ? 1 : 2,
    { source: 'unpaired', wake: 'disabled_wait_only' }) : [];
  const statusProofs = withSource ? admitProofs(frame.statusProofs, 2,
    { source: 'unpaired', deviceSelection: 'unspecified' }) : [];
  const sourceRecords = withSourceRecords ? admitSourceRecords(frame.sourceRecords) : undefined;
  const outputLimit = sourceRecords?.outcome.output ?? (withSource ? 3_701 : withDoctor ? 92_631 : metadataWitnesses.get(digest));
  if (outputLimit === undefined) throw Error('invalid metadata replay');
  const session = await import('../mcp-local-direct-capabilities-conformance.js');
  const sha = createHash('sha256');
  let bytes = 0;
  const delivered = Promise.withResolvers();
  const stream = (async function* () {
    yield input;
    // The native synthetic client keeps stdin open until the requested page is delivered.
    if (withSourceRecords) await delivered.promise;
  })();
  const write = async line => {
    bytes += Buffer.byteLength(line);
    if (bytes > outputLimit) throw Error('oversized metadata replay');
    sha.update(line);
    if (bytes === outputLimit) delivered.resolve();
  };
  const consume = proofs => {
    const proof = proofs.shift();
    if (proof === undefined) throw Error('missing native source proof');
    return proof;
  };
  if (sourceRecords) {
    const { requested, admitted, response, outcome } = sourceRecords;
    const scope = Object.freeze({ schema: 'healthmd.private_local_read_only_source_records', schemaVersion: 1,
      hasRead: true, requestedQueryJsonUtf8: requested });
    const invocation = Object.freeze({ schema: 'healthmd.native_bound_query_invocation', schemaVersion: 2,
      detailLevel: 'lossless', requestedQueryJsonUtf8: requested, admittedQueryJsonUtf8: admitted });
    await session.serveSyntheticLocalReadOnlyMetadataWithSourceRecords(scope, stream, write, async () => Object.freeze({
      schema: 'healthmd.native_bound_source_records_query', schemaVersion: 2, invocation,
      async queryValidatedPage(requestedBytes, admittedBytes) {
        if (!requested.equals(requestedBytes) || !admitted.equals(admittedBytes)) throw Error('crossed source records proof');
        return { schema: outcome.schema, schemaVersion: 2, requestedQueryJsonUtf8: requested,
          admittedQueryJsonUtf8: admitted, responseJsonUtf8: response };
      },
    }));
    if (bytes !== outputLimit) throw Error('incomplete source records replay');
  } else if (withSource) {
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

function admitSourceRecords(proof) {
  if (proof === null || typeof proof !== 'object' || Array.isArray(proof) || Object.keys(proof).length !== 3) {
    throw Error('invalid source records proof');
  }
  const queries = Object.fromEntries(Object.entries(sourceRecordsPins).map(([key, [length, digest]]) => {
    if (!Object.hasOwn(proof, key)) throw Error('invalid source records proof');
    const bytes = Buffer.from(decodePrivateBase64(proof[key], length));
    if (bytes.length !== length || createHash('sha256').update(bytes).digest('hex') !== digest) {
      throw Error('invalid source records proof');
    }
    return [key, bytes];
  }));
  if (!Object.hasOwn(proof, 'response')) throw Error('missing source records outcome');
  const response = Buffer.from(decodePrivateBase64(proof.response, 2_796));
  const outcome = sourceRecordsOutcomes.get(createHash('sha256').update(response).digest('hex'));
  if (!outcome || response.length !== outcome.bytes) throw Error('invalid source records outcome');
  return { ...queries, response, outcome };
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
