import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { replayDirectV1Corpus, replayDirectV1ExportRequestWire, replayDirectV1Finalization, replayDirectV1PartitionDisposition, replayDirectV1PartitionProgress, replayDirectV1RetainedResult, replayDirectV1SessionBinding, replayDirectV1TransferNegotiation } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

const fixturePath = process.env.HEALTHMD_TEST_DIRECT_V3_SWIFT_FIXTURE ??
  new URL('../../../packages/contracts/direct-protocol/v3/fixtures/swift-reference.json', import.meta.url);
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
const runtime = new URL('../dist/', import.meta.url);
const entry = new URL('desktop/internal/private-export-result-runner.mjs', runtime);
const { requestID, createdAt, detailLevel, query } = fixture.query_request.queryRequest._0;
const { platform, protocolVersions, query: capabilities } = fixture.hello.hello._0;
const frame = {
  version: 1, role: 'direct_v3_query_request_compare', requestId: requestID, createdAt, detailLevel,
  query: Buffer.from(JSON.stringify(query)).toString('base64'),
  peer: { platform, protocolVersions, query: capabilities },
};

function replay(value, ...end) {
  const stdin = [{ probe: 1 }, value, ...end].map(row => JSON.stringify(row) + '\n').join('');
  const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=' + fileURLToPath(runtime),
    fileURLToPath(entry)], { input: stdin, encoding: 'utf8', timeout: 5_000 });
  assert.ifError(result.error);
  assert.equal(result.stderr, '');
  const [probe, ...verdicts] = result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(probe.version, 1);
  assert.ok(Array.isArray(probe.loadedLibraries));
  return { code: result.status, verdicts };
}

test('protected request replay returns only the canonical digest and limits after close', () => {
  const wire = Buffer.from(JSON.stringify(fixture.query_request));
  assert.deepEqual(replay(frame, { close: true }), { code: 0, verdicts: [{
    admitted: true, maximumItems: 250, maximumBytes: 262_144,
    wireBytes: wire.length, wireSha256: createHash('sha256').update(wire).digest('hex'),
  }] });
  const refused = { ...frame, peer: { ...frame.peer, protocolVersions: [1] } };
  assert.deepEqual(replay(refused, { close: true }), { code: 0, verdicts: [{ admitted: false }] });
});

test('protected request replay fails closed on crossed envelopes, base64 and trailing frames', () => {
  for (const [value, ...end] of [
    [frame], [frame, { close: true }, {}], [frame, { close: false }],
    [{ ...frame, peer: { ...frame.peer, unknown: 1 } }, { close: true }],
    [{ ...frame, query: 'A===' }, { close: true }],
  ]) {
    assert.deepEqual(replay(value, ...end), { code: 1, verdicts: [] });
  }
});

test('protected reply replay receives exact bytes and emits health-free verdicts', () => {
  const makeReply = (value, maximumBytes = 262_144) => ({
    version: 1, role: 'direct_v3_query_reply_compare', requestId: requestID,
    maximumItems: 250, maximumBytes, wire: Buffer.from(value).toString('base64'),
  });
  const input = makeReply(JSON.stringify(fixture.query_response));
  const body = fixture.query_response.queryResponse._0.response;
  const bytes = Buffer.byteLength(JSON.stringify(body));
  assert.deepEqual(replay(input, { close: true }), {
    code: 0, verdicts: [{ status: 'bounded_page', items: 0, responseBytes: bytes }],
  });
  const rejection = makeReply(JSON.stringify(fixture.query_rejected));
  assert.deepEqual(replay(rejection, { close: true }), {
    code: 0, verdicts: [{ status: 'rejected', code: 'query_unavailable', retryable: true }],
  });
  for (const malformed of [{ ...input, maximumBytes: bytes - 1 }, makeReply('{"queryResponse":')]) {
    assert.deepEqual(replay(malformed, { close: true }), { code: 0, verdicts: [{ status: 'malformed' }] });
  }
  assert.deepEqual(replay(input, { close: true }, {}), { code: 1, verdicts: [] });
  assert.deepEqual(replay({ ...input, wire: '%%%=' }, { close: true }), { code: 1, verdicts: [] });
});

test('protected v3 history uses a separate authenticated binding frame', () => {
  const path = process.env.HEALTHMD_TEST_DIRECT_V3_HISTORY_FIXTURE ??
    new URL('../../../packages/contracts/query-history/v1/synthetic-response.json', import.meta.url);
  const response = JSON.parse(readFileSync(path, 'utf8'));
  const history = response.metadata.history_assessment;
  const pack = value => Buffer.from(JSON.stringify(value)).toString('base64');
  const maximumBytes = 262_144;
  const input = {
    version: 2, role: 'direct_v3_query_reply_compare', requestId: requestID, maximumItems: 250, maximumBytes,
    wire: pack({ queryResponse: { _0: { requestID, response } } }),
  };
  const scope = { metrics: history.logical_metrics, sources: history.logical_sources, dates: history.logical_dates };
  const binding = {
    query: pack(scope), trustedPeer: history.trusted_peer_installation_id, source: history.source_installation_id,
  };
  const size = Buffer.byteLength(JSON.stringify(response));
  const verdict = historyValid => ({ code: 0, verdicts: [{
    status: 'bounded_page', items: 0, responseBytes: size, historyValid,
  }] });
  assert.deepEqual(replay(input, binding, { close: true }), verdict(true));
  assert.deepEqual(replay(input, { ...binding, source: binding.trustedPeer }, { close: true }), verdict(false));
  assert.deepEqual(replay(input, { ...binding, query: pack({ ...scope, metrics: { type: 'all_available' } }) }, { close: true }), verdict(false));
  assert.deepEqual(replay({ ...input, maximumBytes: size - 1 }, binding, { close: true }),
    { code: 0, verdicts: [{ status: 'malformed' }] });
  for (const frames of [
    [{ close: true }], [binding, { close: true }, {}],
    [{ ...binding, extra: true }, { close: true }],
    [{ ...binding, query: pack([]) }, { close: true }],
  ]) assert.deepEqual(replay(input, ...frames), { code: 1, verdicts: [] });
});

const helloOracle = process.env.HEALTHMD_TEST_CLI_HELLO_ORACLE;
test('protected CLI hello closes before returning the exact native digest and negotiated offers',
  { skip: !helloOracle }, () => {
  const projections = JSON.parse(readFileSync(helloOracle));
  for (const { installationId, trustedPlatform, peer, expected } of projections) {
    const { protocolVersions, exportHistoryObservationVersions = null, scopedDailyNoteVersions = null, wake = null } = peer;
    const frame = { version: 1, role: 'direct_cli_hello_compare', installationId, trustedPlatform,
      peer: { protocolVersions, exportHistoryObservationVersions, scopedDailyNoteVersions, wake } };
    const { wire, ...offer } = expected;
    assert.deepEqual(replay(frame, { close: true }), { code: 0, verdicts: [{
      ...offer, wireBytes: Buffer.byteLength(wire), wireSha256: createHash('sha256').update(wire).digest('hex'),
    }] });
  }
  assert.equal(projections.length, 18);
});

test('protected CLI hello refuses crossed projection fields, unbounded versions and trailing frames', () => {
  const frame = {
    version: 1, role: 'direct_cli_hello_compare', installationId: requestID, trustedPlatform: 'ios',
    peer: { protocolVersions: [1, 3], exportHistoryObservationVersions: [1],
      scopedDailyNoteVersions: null, wake: { supported: true } },
  };
  const success = replay(frame, { close: true });
  assert.equal(success.code, 0);
  assert.deepEqual(Object.keys(success.verdicts[0]).sort(), [
    'expectsWakeEnrollment', 'historyObservationVersion', 'protocolVersion', 'scopedDailyNoteVersion', 'wireBytes', 'wireSha256',
  ]);
  assert.equal(success.verdicts[0].expectsWakeEnrollment, true);
  assert.equal(success.verdicts[0].historyObservationVersion, 1);
  assert.equal(success.verdicts[0].protocolVersion, 3);
  assert.equal(success.verdicts[0].scopedDailyNoteVersion, null);
  const close = { close: true };
  for (const [input, ...end] of [
    [frame], [frame, close, {}], [{ ...frame, version: 2 }, close],
    [{ ...frame, trustedPlatform: 'ipad' }, close], [{ ...frame, installationId: requestID + '\n' }, close],
    [{ ...frame, peer: { ...frame.peer, platform: 'ios' } }, close],
    [{ ...frame, peer: { ...frame.peer, protocolVersions: Array(33).fill(1) } }, close],
    [{ ...frame, peer: { ...frame.peer, scopedDailyNoteVersions: [2_147_483_648] } }, close],
    [{ ...frame, peer: { ...frame.peer, wake: { supported: true, key: 'unrequested' } } }, close],
  ]) assert.deepEqual(replay(input, ...end), { code: 1, verdicts: [] });
});

const transferOracle = process.env.HEALTHMD_TEST_DIRECT_V1_TRANSFER_ORACLE;
test('the sealed transfer role preserves the complete native negotiation matrix',
  { skip: !transferOracle }, () => {
  const cases = JSON.parse(readFileSync(transferOracle));
  assert.equal(cases.length, 324);
  for (const { local, peer, expected } of cases) {
    assert.deepEqual(replayDirectV1TransferNegotiation({
      version: 1, role: 'direct_v1_transfer_negotiation_compare', local, peer,
    }), { negotiated: expected });
  }
});

test('protected transfer negotiation returns exact decimal text, refuses malformed offers and requires EOF', () => {
  const offer = {
    protocolVersions: [1], binaryFrameVersions: [1], maximumInFlightChunks: 4,
    minimumPartitionBytes: '9007199254740993', preferredPartitionBytes: '9007199254740995',
    maximumPartitionBytes: '9223372036854775807',
  };
  const frame = { version: 1, role: 'direct_v1_transfer_negotiation_compare', local: offer, peer: offer };
  const close = { close: true };
  assert.deepEqual(replay(frame, close), { code: 0, verdicts: [{ negotiated: {
    protocolVersion: 1, binaryFrameVersion: 1, partitionTargetBytes: '9007199254740995', maximumInFlightChunks: 4,
  } }] });
  assert.deepEqual(replay({ ...frame, peer: { ...offer, binaryFrameVersions: [2] } }, close),
    { code: 0, verdicts: [{ negotiated: null }] });
  for (const [input, ...end] of [
    [frame], [frame, close, {}], [{ ...frame, version: 2 }, close],
    ...[
      { minimumPartitionBytes: 1 }, { preferredPartitionBytes: '1\n' }, { maximumPartitionBytes: '9223372036854775808' },
      { protocolVersions: Array(33).fill(1) }, { binaryFrameVersions: [1, 2147483648] }, { maximumInFlightChunks: 1.5 },
      { destination: 'unrequested' },
    ].map(change => [{ ...frame, peer: { ...offer, ...change } }, close]),
  ]) assert.deepEqual(replay(input, ...end), { code: 1, verdicts: [] });
});

const exportWireOracle = process.env.HEALTHMD_TEST_DIRECT_V1_EXPORT_WIRE_ORACLE;
const exportWireRole = 'direct_v1_export_request_wire_compare';
const wireFrame = body => ({ version: 1, role: exportWireRole, body });
const wireDigest = (wire, fingerprint) => ({
  fingerprint, wireBytes: wire.length, wireSha256: createHash('sha256').update(wire).digest('hex'),
});

test('the sealed v1 send role matches the exact native request matrix',
  { skip: !exportWireOracle }, async () => {
  const cases = JSON.parse(readFileSync(exportWireOracle));
  assert.equal(cases.length, 32);
  for (const { body, expected } of cases) {
    const pending = replayDirectV1ExportRequestWire(wireFrame(body));
    if (expected === null) await assert.rejects(pending);
    else assert.deepEqual(await pending, wireDigest(Buffer.from(expected.wire, 'base64'), expected.fingerprint));
  }
});

test('protected v1 send returns only exact wire digest and body fingerprint after EOF', () => {
  const path = process.env.HEALTHMD_TEST_DIRECT_V1_SWIFT_FIXTURE ??
    new URL('../../../packages/contracts/direct-protocol/v1/fixtures/swift-reference.json', import.meta.url);
  const swift = JSON.parse(readFileSync(path));
  const frame = wireFrame(swift.request_json_base64);
  const expected = wireDigest(Buffer.from(swift.request_message_json_base64, 'base64'), swift.request_fingerprint);
  const close = { close: true };
  assert.deepEqual(replay(frame, close), { code: 0, verdicts: [expected] });
  for (const [input, ...end] of [
    [frame], [frame, close, {}], [{ ...frame, version: 2 }, close],
    [{ ...frame, sha256: expected.fingerprint }, close], [wireFrame('%%%='), close],
    [wireFrame(swift.request_message_json_base64), close],
    [wireFrame(Buffer.from(' ' + Buffer.from(frame.body, 'base64').toString()).toString('base64')), close],
  ]) assert.deepEqual(replay(input, ...end), { code: 1, verdicts: [] });
});

test('the private v1 send candidate returns exact Swift envelope bytes after EOF', () => {
  const path = process.env.HEALTHMD_TEST_DIRECT_V1_SWIFT_FIXTURE ??
    new URL('../../../packages/contracts/direct-protocol/v1/fixtures/swift-reference.json', import.meta.url);
  const swift = JSON.parse(readFileSync(path));
  const frame = { ...wireFrame(swift.request_json_base64), role: 'direct_v1_export_request_wire_candidate' };
  const close = { close: true };
  assert.deepEqual(replay(frame, close), { code: 0, verdicts: [{ wire: swift.request_message_json_base64 }] });
  for (const [input, ...end] of [
    [frame], [frame, close, {}], [{ ...frame, body: swift.request_message_json_base64 }, close],
  ]) assert.deepEqual(replay(input, ...end), { code: 1, verdicts: [] });
});

const sessionOracle = process.env.HEALTHMD_TEST_DIRECT_V1_SESSION_BINDING_ORACLE;
const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
function sessionFrame(row) {
  const input = { ...row.input };
  input.request = pick(input.request, ['jobID', 'responseMode', 'dateSelection', 'fingerprint', 'rawProfile']);
  input.session = pick(input.session, ['jobID', 'peerBinding', 'requestFingerprint', 'partitionTargetBytes']);
  if (input.accepted) {
    input.accepted = pick(input.accepted, ['jobID', 'peerBinding', 'resolvedDateIdentifiers', 'sourceDeviceName',
      'sourceTimeZoneIdentifier', 'resolvedCanonicalSelection', 'historyObservation']);
    if (input.accepted.resolvedCanonicalSelection) {
      input.accepted.resolvedCanonicalSelection = pick(input.accepted.resolvedCanonicalSelection, ['metricIDs']);
    }
    if (input.accepted.historyObservation) {
      input.accepted.historyObservation = pick(input.accepted.historyObservation, ['operation_id',
        'source_installation_id', 'destination_installation_id', 'request_binding_sha256', 'time_zone_identifier',
        'range_semantics', 'metric_ids', 'requested_start', 'requested_end', 'all_available']);
    }
  }
  return { version: 1, role: 'direct_v1_session_binding_compare', input, calendar: row.calendar };
}

test('sealed session projection reproduces all 88 native verdicts', { skip: !sessionOracle }, () => {
  const cases = JSON.parse(readFileSync(sessionOracle));
  assert.equal(cases.length, 88);
  for (const row of cases) {
    assert.deepEqual(replayDirectV1SessionBinding(sessionFrame(row)), { verdict: row.expected }, row.name);
  }
});

test('protected v1 session returns only a verdict and rejects extra calendar or request fields',
  { skip: !sessionOracle }, () => {
  const cases = JSON.parse(readFileSync(sessionOracle));
  const close = { close: true };
  const frame = sessionFrame(cases.find(row => row.name === 'raw-bound-history'));
  assert.deepEqual(replay(frame, close), { code: 0, verdicts: [{ verdict: 'admitted' }] });
  const crossed = sessionFrame(cases.find(row => row.name === 'file-history-start-day-crossed'));
  assert.deepEqual(replay(crossed, close), { code: 0, verdicts: [{ verdict: 'invalid_transfer' }] });
  const missing = sessionFrame(cases.find(row => row.name === 'raw-no-acceptance'));
  assert.deepEqual(replay(missing, close), { code: 0, verdicts: [{ verdict: 'unexpected_message' }] });
  for (const [candidate, ...end] of [
    [frame], [frame, close, {}], [{ ...frame, expected: 'admitted' }, close],
    [{ ...frame, input: { ...frame.input, request: { ...frame.input.request, destination: '/unused' } } }, close],
    [{ ...frame, calendar: { ...frame.calendar, ownerDates: { unbound: '2026-01-01' } } }, close],
    [{ ...frame, calendar: { ...frame.calendar, zone: 'UTC' } }, close],
  ]) assert.deepEqual(replay(candidate, ...end), { code: 1, verdicts: [] });
});

const partitionOracle = process.env.HEALTHMD_TEST_DIRECT_V1_PARTITION_ORACLE;
function partitionFrame(row) {
  const { session, committedCount, previousSHA256, retained, manifests, integrity } = row.journal;
  const [manifest] = Object.entries(manifests);
  return {
    version: 1, role: 'direct_v1_partition_disposition_compare', mode: row.mode, open: row.open,
    journal: {
      session, committedCount, previousSHA256, integrity,
      retained: retained[Number(row.open.partition.index)] ?? null,
      manifest: manifest ? { key: manifest[0], ...manifest[1] } : null,
    },
  };
}

test('sealed partition projection matches all 61 native dispositions', { skip: !partitionOracle }, () => {
  const cases = JSON.parse(readFileSync(partitionOracle));
  assert.equal(cases.length, 61);
  for (const row of cases) {
    assert.deepEqual(replayDirectV1PartitionDisposition(partitionFrame(row)), row.expected, row.name);
  }
});

test('protected partition reply contains the disposition only and requires native spool facts', { skip: !partitionOracle }, () => {
  const cases = JSON.parse(readFileSync(partitionOracle));
  const close = { close: true };
  for (const label of ['raw-fresh', 'raw-exact-replay', 'file-retained-short-spool', 'file-changed-committed-descriptor']) {
    const row = cases.find(row => row.name === label);
    assert.deepEqual(replay(partitionFrame(row), close), { code: 0, verdicts: [row.expected] });
  }
  const frame = partitionFrame(cases.find(row => row.name === 'file-exact-replay'));
  for (const [candidate, ...end] of [
    [frame], [frame, close, {}],
    [{ ...frame, journal: { ...frame.journal, integrity: null } }, close],
    [{ ...frame, journal: { ...frame.journal, bytes: 'unrequested' } }, close],
    [{ ...frame, journal: { ...frame.journal, committedCount: 16_385 } }, close],
  ]) assert.deepEqual(replay(candidate, ...end), { code: 1, verdicts: [] });
});

const progressOracle = process.env.HEALTHMD_TEST_DIRECT_V1_PARTITION_PROGRESS_ORACLE;
function progressFrame(row) {
  const common = {
    version: 1, role: 'direct_v1_partition_progress_compare', mode: row.name.split('-')[0],
    kind: row.kind, pending: row.pending,
  };
  if (row.kind === 'append') {
    const { payloadLength, ...chunk } = row.chunk;
    return { ...common, chunk: { ...chunk, payload: Buffer.alloc(payloadLength, 97).toString('base64') } };
  }
  const spool = row.expected.status === 'storage_error' ? 'storage_error'
    : row.name.endsWith('-complete') || row.name.endsWith('-zero-byte-commit') || row.name.includes('-changed-spool-')
      ? row.spool : null;
  return { ...common, completion: row.completion, spool };
}

function expectedProgress(row) {
  if (row.expected.status !== 'append') return row.expected;
  return { ...row.expected, appendBytes: row.chunk.payloadLength, appendSHA256: row.chunk.sha256 };
}

test('sealed progress projection matches 52 native cases and refuses both oversized payloads', { skip: !progressOracle }, async () => {
  const cases = JSON.parse(readFileSync(progressOracle));
  assert.equal(cases.length, 54);
  for (const row of cases) {
    const frame = progressFrame(row);
    if (row.name.endsWith('-chunk-over-limit')) {
      await assert.rejects(replayDirectV1PartitionProgress(frame), /invalid native bytes/);
    } else {
      assert.deepEqual(await replayDirectV1PartitionProgress(frame), expectedProgress(row), row.name);
    }
  }
});

test('protected partition progress needs a closed stream and coherent spool facts', { skip: !progressOracle }, () => {
  const cases = JSON.parse(readFileSync(progressOracle));
  const close = { close: true };
  for (const name of ['raw-exact-chunk-limit', 'file-extra-empty-chunk', 'raw-complete', 'file-missing-spool']) {
    const row = cases.find(row => row.name === name);
    assert.deepEqual(replay(progressFrame(row), close), { code: 0, verdicts: [expectedProgress(row)] });
  }
  const frame = progressFrame(cases.find(row => row.name === 'raw-complete'));
  const chunk = progressFrame(cases.find(row => row.name === 'file-first-chunk'));
  for (const [candidate, ...end] of [
    [frame], [frame, close, {}],
    [{ ...frame, spool: null }, close],
    [{ ...frame, completion: { ...frame.completion, jobID: '00000000-0000-0000-0000-000000000000' } }, close],
    [{ ...frame, spool: { ...frame.spool, path: 'unused' } }, close],
    [{ ...chunk, chunk: { ...chunk.chunk, payload: 'YWJj=' } }, close],
    [{ ...chunk, pending: { ...chunk.pending, receivedBytes: 0 } }, close],
  ]) assert.deepEqual(replay(candidate, ...end), { code: 1, verdicts: [] });
});

const finalizationOracle = process.env.HEALTHMD_TEST_DIRECT_V1_FINALIZATION_ORACLE;
function finalizationFrame(row) {
  const { journal, request, inspection, durable } = row;
  return { version: 1, role: 'direct_v1_finalization_compare', journal, request, inspection, durable };
}

function expectedFinalization(row) {
  return {
    status: row.expectedStatus,
    ...(row.expectedAcknowledgement ? { acknowledgement: row.expectedAcknowledgement } : {}),
    ...(row.expectedOutcome ? { outcome: row.expectedOutcome } : {}),
  };
}

test('sealed finalization projection matches all native raw and file outcomes', { skip: !finalizationOracle }, async () => {
  const cases = JSON.parse(readFileSync(finalizationOracle));
  assert.equal(cases.length, 44);
  for (const row of cases) {
    assert.deepEqual(await replayDirectV1Finalization(finalizationFrame(row)), expectedFinalization(row), row.name);
  }
});

test('protected finalization requires coherent corpus and durable facts on a closed input', { skip: !finalizationOracle }, () => {
  const cases = JSON.parse(readFileSync(finalizationOracle));
  const close = { close: true };
  for (const name of ['raw-empty', 'file-partial-outcome', 'file-missing', 'raw-crossed-tail']) {
    const row = cases.find(row => row.name === name);
    assert.deepEqual(replay(finalizationFrame(row), close), { code: 0, verdicts: [expectedFinalization(row)] });
  }
  const raw = finalizationFrame(cases.find(row => row.name === 'raw-ready'));
  const crossed = finalizationFrame(cases.find(row => row.name === 'raw-crossed-tail'));
  for (const [candidate, ...end] of [
    [raw], [raw, close, {}],
    [{ ...raw, durable: null }, close],
    [{ ...raw, inspection: null }, close],
    [{ ...crossed, inspection: 'verified' }, close],
    [{ ...crossed, durable: raw.durable }, close],
    [{ ...raw, durable: { ...raw.durable, mode: 'file', skippedNotes: false } }, close],
    [{ ...raw, durable: { ...raw.durable, path: 'unused' } }, close],
    [{ ...raw, request: { ...raw.request, totalBytes: 0 } }, close],
  ]) assert.deepEqual(replay(candidate, ...end), { code: 1, verdicts: [] });
});

const corpusOracle = process.env.HEALTHMD_TEST_DIRECT_V1_CORPUS_ORACLE;
const openCorpus = row => ({ op: 'open', itemID: row.corpus.manifests[0].itemID, ok: true });
const appendCorpus = (index, ok = true) => ({ op: 'append', index, ok });
const corpusDigest = sha256 => ({ op: 'digest', sha256 });
const corpusIdentity = date => ({
  op: 'identity', ok: true, value: { schema: 'healthmd.health_data', schemaVersion: 8, date },
});

function corpusFrame(row, facts) {
  return { version: 1, role: 'direct_v1_corpus_compare', corpus: row.corpus, facts };
}

test('sealed corpus compares native ordered spool facts with raw and file decisions', { skip: !corpusOracle }, async () => {
  const cases = JSON.parse(readFileSync(corpusOracle));
  for (const [name, facts] of [
    ['raw-v8', row => [openCorpus(row), appendCorpus('0'), corpusDigest(row.corpus.manifests[0].sha256),
      corpusIdentity(row.corpus.resolvedDates[0])]],
    ['raw-crossed-date', row => [openCorpus(row), appendCorpus('0'), corpusDigest(row.corpus.manifests[0].sha256),
      corpusIdentity('2026-01-02')]],
    ['raw-empty-day', () => []],
    ['raw-incomplete', row => [openCorpus(row), appendCorpus('0'),
      corpusDigest(createHash('sha256').update(row.spools['0']).digest('hex'))]],
    ['file-two-segments', row => [openCorpus(row), appendCorpus('0'), appendCorpus('1'),
      corpusDigest(row.corpus.manifests[0].sha256)]],
    ['file-gap-after-missing', row => [openCorpus(row), appendCorpus('0', false)]],
  ]) {
    const row = cases.find(candidate => candidate.name === name);
    assert.deepEqual(await replayDirectV1Corpus(corpusFrame(row, facts(row))), row.expected, name);
  }
});

test('protected corpus rejects crossed, missing or surplus facts on a closed stream', { skip: !corpusOracle }, () => {
  const cases = JSON.parse(readFileSync(corpusOracle));
  const close = { close: true };
  const row = cases.find(candidate => candidate.name === 'file-two-segments');
  const frame = corpusFrame(row, [openCorpus(row), appendCorpus('0'), appendCorpus('1'),
    corpusDigest(row.corpus.manifests[0].sha256)]);
  const missing = cases.find(candidate => candidate.name === 'raw-missing-spool');
  const unavailable = corpusFrame(missing, [openCorpus(missing), appendCorpus('0', false)]);
  assert.deepEqual(replay(frame, close), { code: 0, verdicts: [row.expected] });
  assert.deepEqual(replay(unavailable, close), { code: 0, verdicts: [missing.expected] });
  const [open, first, second, final] = frame.facts;
  for (const [candidate, ...end] of [
    [frame], [frame, close, {}],
    [{ ...frame, facts: [open, second, first, final] }, close],
    [{ ...frame, facts: [open, first, second] }, close],
    [{ ...frame, facts: [{ ...open, itemID: 'crossed' }, first, second, final] }, close],
    [{ ...frame, facts: [open, first, second, final, final] }, close],
    [{ ...frame, facts: [open, { ...first, path: 'unused' }, second, final] }, close],
    [{ ...frame, facts: [open, { ...first, bytes: 'unused' }, second, final] }, close],
  ]) assert.deepEqual(replay(candidate, ...end), { code: 1, verdicts: [] });
});

const retainedResultOracle = process.env.HEALTHMD_TEST_DIRECT_V1_RETAINED_RESULT_ORACLE;
function retainedResultFrame(row) {
  return { version: 1, role: 'direct_v1_retained_result_compare', job: row.job, facts: row.facts };
}

test('sealed retained-result projection matches all native recovery outcomes', { skip: !retainedResultOracle }, async () => {
  const cases = JSON.parse(readFileSync(retainedResultOracle));
  assert.equal(cases.length, 40);
  for (const row of cases) {
    assert.deepEqual(await replayDirectV1RetainedResult(retainedResultFrame(row)), row.expected, row.name);
  }
});

test('protected retained result requires exact ordered native reads on a closed stream', { skip: !retainedResultOracle }, () => {
  const cases = JSON.parse(readFileSync(retainedResultOracle));
  const close = { close: true };
  for (const name of ['raw-other-request-fraction', 'raw-status-partial', 'file-observed', 'file-missing-sidecar-bytes']) {
    const row = cases.find(candidate => candidate.name === name);
    assert.deepEqual(replay(retainedResultFrame(row), close), { code: 0, verdicts: [row.expected] });
  }

  const frame = retainedResultFrame(cases.find(candidate => candidate.name === 'file-observed'));
  const [artifact, receipt, journal, sidecar] = frame.facts;
  const missing = retainedResultFrame(cases.find(candidate => candidate.name === 'raw-no-saved-artifact'));
  for (const [candidate, ...end] of [
    [frame], [frame, close, {}],
    [{ ...frame, facts: [artifact, journal, receipt, sidecar] }, close],
    [{ ...frame, facts: [artifact, receipt, journal] }, close],
    [{ ...missing, facts: [artifact] }, close],
    [{ ...frame, job: { ...frame.job, destination: 'unused' } }, close],
    [{ ...frame, facts: [{ ...artifact, path: 'unused' }, receipt, journal, sidecar] }, close],
    [{ ...frame, facts: [{ ...artifact, result: { ...artifact.result, bytes: 'unused' } }, receipt, journal, sidecar] }, close],
  ]) assert.deepEqual(replay(candidate, ...end), { code: 1, verdicts: [] });
});

const rawResponseOracle = process.env.HEALTHMD_TEST_DIRECT_V1_RAW_RESPONSE_ORACLE;
function rawResponseFrames(row) {
  const input = { version: 1, role: 'direct_v1_raw_response_compare', input: row.input };
  const stream = [];
  for (const day of row.input.days) {
    const chunks = row.streams[day.date];
    if (!chunks) continue;
    for (const chunk of chunks) {
      if (chunk === null) {
        stream.push({ date: day.date, failed: true });
        return [input, ...stream];
      }
      stream.push({ date: day.date, chunk });
    }
    stream.push({ date: day.date, end: true });
  }
  return [input, ...stream];
}

function rawResponseVerdict(row) {
  const { output, ...expected } = row.expected;
  return output === undefined ? expected : {
    ...expected, sha256: createHash('sha256').update(Buffer.from(output, 'base64')).digest('hex'),
  };
}

test('sealed raw response streaming matches native artifact digests and failure order', { skip: !rawResponseOracle }, () => {
  const cases = JSON.parse(readFileSync(rawResponseOracle));
  assert.equal(cases.length, 16);
  for (const row of cases) {
    assert.deepEqual(replay(...rawResponseFrames(row), { close: true }),
      { code: 0, verdicts: [rawResponseVerdict(row)] }, row.name);
  }
});

test('protected raw response refuses incomplete or crossed spool frames', { skip: !rawResponseOracle }, () => {
  const cases = JSON.parse(readFileSync(rawResponseOracle));
  const row = cases.find(candidate => candidate.name === 'canonical-profile-omits-selection');
  const [frame, first, ...rest] = rawResponseFrames(row);
  const close = { close: true };
  for (const candidate of [
    [frame],
    [frame, first, ...rest],
    [frame, { ...first, date: '2026-01-02' }, ...rest, close],
    [frame, { ...first, chunk: '' }, ...rest, close],
    [frame, { ...first, chunk: Buffer.alloc(65_537).toString('base64') }, ...rest, close],
    [frame, { date: first.date, end: true }, close],
    [frame, first, ...rest.slice(0, -1), close],
    [frame, first, ...rest, first, close],
    [frame, first, ...rest, close, {}],
    [frame, { ...first, path: 'unused' }, ...rest, close],
    [{ ...frame, input: { ...frame.input, days: [...frame.input.days, ...frame.input.days] } }, close],
  ]) assert.deepEqual(replay(...candidate), { code: 1, verdicts: [] });
});
