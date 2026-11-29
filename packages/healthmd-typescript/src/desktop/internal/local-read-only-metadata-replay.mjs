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
const sourceRecordsContinuationWitness = 'bf41c3fbbc4348f85ffb8a956f6b99cbf19b0c2d1856b6f48fbeec5c1c8c5a1e';
const sourceRecordsAggregateWitnesses = new Map([
  ['967c99b1e9b703743e92a0d9dd1fc9989f3a34407ec5676e6fc7e6bae49579fb', 7_703],
  ['707468d04e151a30215c33ae4db8445877435775e6ae716db9b01ebf73b6d2ee', 13_700],
]);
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
const continuationPins = {
  requested: [313, '90776721601493c95e3466b9e0390df12208928f0c70497dfbdb3bc8eecde220'],
  admitted: [311, '29dca7c3584cf82d12634d1359ae0ced7175736286573f14e20cfeb6c9c76f78'],
};
const continuationOutcomes = [
  new Map([['ad76d75681d20b7dfdeff440a00db849334d4d5566758a1a6329d9c623281b33',
    { bytes: 2_824, output: 4_385, schema: 'healthmd.native_validated_query_page' }]]),
  new Map([['edd0309e522b7433c88693bf65fc9a68d0bd0861ee12c4db122b87f0de289619',
    { bytes: 2_815, output: 7_861, schema: 'healthmd.native_validated_query_page' }]]),
];

export async function presentLiveReadOnlySourceRecords(frame, requestPage) {
  const bounded = frame.version === 3;
  if (frame.role !== 'mcp_local_read_only_source_records_traverse' || (!bounded && frame.version !== 2) ||
      Object.keys(frame).length !== (bounded ? 5 : 4) || typeof frame.apps !== 'boolean' ||
      !Object.hasOwn(frame, 'initialRequested') || typeof requestPage !== 'function') {
    throw Error('invalid live traversal');
  }
  const limits = frame.limits;
  if (bounded && (limits === null || typeof limits !== 'object' || Array.isArray(limits) ||
      Object.keys(limits).length !== 2 || !Number.isSafeInteger(limits.maximumPages) ||
      limits.maximumPages < 1 || limits.maximumPages > 16 || !Number.isSafeInteger(limits.maximumBytes) ||
      limits.maximumBytes < 16_385 || limits.maximumBytes > 2_097_152)) {
    throw Error('invalid live traversal limits');
  }
  const initial = decodePrivateBase64(frame.initialRequested, 8192);
  const { presentBoundSourceRecordsTraversal } = await import('../mcp-local-read-only-source-records-conformance.js');
  const result = await presentBoundSourceRecordsTraversal(initial, frame.apps, async requested => {
    const proof = await requestPage(Buffer.from(requested));
    if (proof === null || typeof proof !== 'object' || Array.isArray(proof) ||
        Object.keys(proof).length !== 3 || !Object.hasOwn(proof, 'requested') ||
        !Object.hasOwn(proof, 'admitted') || !Object.hasOwn(proof, 'response')) {
      throw Error('invalid source records proof');
    }
    const echoed = decodePrivateBase64(proof.requested, 8192);
    if (!echoed.equals(requested)) throw Error('crossed source records proof');
    return sourceRecordsCapability({
      requested: echoed,
      admitted: decodePrivateBase64(proof.admitted, 8192),
      response: decodePrivateBase64(proof.response, 65536),
      outcome: { schema: 'healthmd.native_validated_query_page' },
    });
  }, bounded ? limits : undefined);
  if (result.length > 16 * 1024) throw Error('oversized live traversal');
  return { result: Buffer.from(result).toString('base64') };
}

export async function replayLocalReadOnlyMetadata(frame, requestPage) {
  const live = frame.role === 'mcp_local_read_only_source_records_traverse';
  const publish = live || frame.role === 'mcp_local_read_only_source_records_publish';
  if ((!publish && frame.role !== 'mcp_local_read_only_metadata_replay') || frame.version !== 1 ||
      !Object.hasOwn(frame, 'transcript')) {
    throw Error('invalid metadata replay');
  }
  const input = decodePrivateBase64(frame.transcript, 4096);
  const digest = createHash('sha256').update(input).digest('hex');
  const withSource = digest === sourceWitness;
  const withDoctor = withSource || digest === doctorWitness;
  const continuation = digest === sourceRecordsContinuationWitness;
  const aggregateBytes = sourceRecordsAggregateWitnesses.get(digest);
  const twoPages = continuation || aggregateBytes !== undefined;
  const withSourceRecords = twoPages || digest === sourceRecordsWitness;
  if (publish && !withSourceRecords) throw Error('invalid source records publication');
  if (live && (aggregateBytes === undefined || typeof requestPage !== 'function' ||
      !Object.hasOwn(frame, 'initialRequested'))) throw Error('invalid live traversal');
  if (Object.keys(frame).length !== (withSource ? 5 : withDoctor || withSourceRecords ? 4 : 3) ||
      (withDoctor && !Object.hasOwn(frame, 'doctorProofs')) ||
      (withSourceRecords && !live && !Object.hasOwn(frame, 'sourceRecords')) ||
      (withSource && !Object.hasOwn(frame, 'statusProofs'))) throw Error('invalid metadata replay');
  const doctorProofs = withDoctor ? admitProofs(frame.doctorProofs, withSource ? 1 : 2,
    { source: 'unpaired', wake: 'disabled_wait_only' }) : [];
  const statusProofs = withSource ? admitProofs(frame.statusProofs, 2,
    { source: 'unpaired', deviceSelection: 'unspecified' }) : [];
  const sourceRecords = live ? [] : twoPages ? admitSourceRecordsContinuation(frame.sourceRecords)
    : withSourceRecords ? [admitSourceRecords(frame.sourceRecords, sourceRecordsPins, sourceRecordsOutcomes)] : [];
  const firstPageBytes = sourceRecords[0]?.outcome.output;
  const outputLimit = aggregateBytes ?? sourceRecords.at(-1)?.outcome.output ??
    (withSource ? 3_701 : withDoctor ? 92_631 : metadataWitnesses.get(digest));
  if (outputLimit === undefined) throw Error('invalid metadata replay');
  const session = await import('../mcp-local-direct-capabilities-conformance.js');
  const sha = createHash('sha256');
  let bytes = 0;
  let terminal;
  const firstDelivered = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  const stream = (async function* () {
    if (continuation) {
      const lastFrame = input.lastIndexOf(10, input.length - 2) + 1;
      yield input.subarray(0, lastFrame);
      await firstDelivered.promise;
      yield input.subarray(lastFrame);
    } else {
      yield input;
    }
    // The native synthetic client keeps stdin open until the requested page is delivered.
    if (withSourceRecords) await delivered.promise;
  })();
  const write = async line => {
    bytes += Buffer.byteLength(line);
    if (bytes > outputLimit) throw Error('oversized metadata replay');
    sha.update(line);
    if (continuation && bytes === firstPageBytes) firstDelivered.resolve();
    if (bytes === outputLimit) {
      if (publish) terminal = Buffer.from(line).toString('base64');
      delivered.resolve();
    }
  };
  const consume = proofs => {
    const proof = proofs.shift();
    if (proof === undefined) throw Error('missing native source proof');
    return proof;
  };
  if (withSourceRecords) {
    const requestedQueryJsonUtf8 = live ? admitQueryBytes(frame.initialRequested, sourceRecordsPins.requested)
      : sourceRecords[0].requested;
    const scope = Object.freeze({ schema: 'healthmd.private_local_read_only_source_records', schemaVersion: twoPages ? 2 : 1,
      hasRead: true, requestedQueryJsonUtf8 });
    let livePages = 0;
    await session.serveSyntheticLocalReadOnlyMetadataWithSourceRecords(scope, stream, write, async requested => {
      let proof;
      if (live) {
        const index = livePages++;
        if (index >= continuationOutcomes.length) throw Error('unexpected live page');
        const pins = index === 0 ? sourceRecordsPins : continuationPins;
        const expected = checkQueryBytes(Buffer.from(requested), pins.requested);
        proof = admitSourceRecords(await requestPage(expected), pins, continuationOutcomes[index]);
      } else {
        proof = consume(sourceRecords);
      }
      if (twoPages && !proof.requested.equals(requested)) throw Error('crossed source records proof');
      return sourceRecordsCapability(proof);
    });
    if (sourceRecords.length !== 0 || bytes !== outputLimit || (live && livePages !== continuationOutcomes.length)) {
      throw Error('incomplete source records replay');
    }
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
  if (publish) {
    if (terminal === undefined) throw Error('missing source records publication');
    return { terminal };
  }
  return { bytes, sha256: sha.digest('hex') };
}

function sourceRecordsCapability({ requested, admitted, response, outcome }) {
  const invocation = Object.freeze({ schema: 'healthmd.native_bound_query_invocation', schemaVersion: 2,
    detailLevel: 'lossless', requestedQueryJsonUtf8: requested, admittedQueryJsonUtf8: admitted });
  return Object.freeze({
    schema: 'healthmd.native_bound_source_records_query', schemaVersion: 2, invocation,
    async queryValidatedPage(requestedBytes, admittedBytes) {
      if (!requested.equals(requestedBytes) || !admitted.equals(admittedBytes)) throw Error('crossed source records proof');
      return { schema: outcome.schema, schemaVersion: 2, requestedQueryJsonUtf8: requested,
        admittedQueryJsonUtf8: admitted, responseJsonUtf8: response };
    },
  });
}

function admitSourceRecordsContinuation(proofs) {
  if (!Array.isArray(proofs) || proofs.length !== 2) throw Error('missing source records continuation proof');
  return [
    admitSourceRecords(proofs[0], sourceRecordsPins, continuationOutcomes[0]),
    admitSourceRecords(proofs[1], continuationPins, continuationOutcomes[1]),
  ];
}

function checkQueryBytes(bytes, [length, digest]) {
  if (bytes.length !== length || createHash('sha256').update(bytes).digest('hex') !== digest) {
    throw Error('invalid source records proof');
  }
  return bytes;
}

function admitQueryBytes(encoded, pin) {
  return checkQueryBytes(Buffer.from(decodePrivateBase64(encoded, pin[0])), pin);
}

function admitSourceRecords(proof, pins, outcomes) {
  if (proof === null || typeof proof !== 'object' || Array.isArray(proof) || Object.keys(proof).length !== 3) {
    throw Error('invalid source records proof');
  }
  const queries = Object.fromEntries(Object.entries(pins).map(([key, pin]) => {
    if (!Object.hasOwn(proof, key)) throw Error('invalid source records proof');
    return [key, admitQueryBytes(proof[key], pin)];
  }));
  if (!Object.hasOwn(proof, 'response')) throw Error('missing source records outcome');
  const maximumBytes = Math.max(...Array.from(outcomes.values(), row => row.bytes));
  const response = Buffer.from(decodePrivateBase64(proof.response, maximumBytes));
  const outcome = outcomes.get(createHash('sha256').update(response).digest('hex'));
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
