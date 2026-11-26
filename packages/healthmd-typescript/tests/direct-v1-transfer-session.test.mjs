import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { assessDirectV1TransferSession } from '../dist/protocol/direct-v1-transfer-session.js';

const fixture = JSON.parse(readFileSync(process.env.HEALTHMD_TEST_DIRECT_V1_SESSION_FIXTURE ??
  new URL('../../../apps/cli/crates/healthmd-client/tests/fixtures/export-history-direct-job-v1.json', import.meta.url)));
const target = String(fixture.session.partitionTargetBytes);
const base = {
  mode: 'raw', request: { ...fixture.request, fingerprint: fixture.session.requestFingerprint.sha256 },
  accepted: fixture.accepted, session: { ...fixture.session, partitionTargetBytes: target },
  authenticatedPeer: fixture.accepted.peerBinding, partitionTargetBytes: target, historyVersion: 1,
};
const zone = 'America/Puerto_Rico';
const calendar = {
  recognizes: key => key === zone,
  ownerDate: (key, instant) => key === zone && ({
    '2026-01-01T04:00:00.000000000Z': '2026-01-01',
    '2026-10-23T04:00:00.000000000Z': '2026-10-23',
  })[instant] || undefined,
};

test('v1 session binds the agreed target, authenticated peer, job and body fingerprint', () => {
  assert.equal(assessDirectV1TransferSession(base, calendar), 'admitted');
  assert.equal(assessDirectV1TransferSession({ ...base, partitionTargetBytes: '33554433' }, calendar), 'unexpected_message');
  assert.equal(assessDirectV1TransferSession({ ...base, historyVersion: null }, calendar), 'unexpected_message');
  assert.equal(assessDirectV1TransferSession({
    ...base, session: { ...base.session, requestFingerprint: { ...base.session.requestFingerprint, version: 2 } },
  }, calendar), 'invalid_transfer');
  assert.equal(assessDirectV1TransferSession({
    ...base, accepted: { ...base.accepted, resolvedCanonicalSelection: { metricIDs: ['steps'] } },
  }, calendar), 'invalid_transfer');
});

test('v1 checks the retained native timezone and exact owner day through the calendar port', () => {
  assert.equal(assessDirectV1TransferSession(base, { ...calendar, recognizes: () => false }), 'invalid_transfer');
  assert.equal(assessDirectV1TransferSession(base, {
    ...calendar, ownerDate: (key, instant) => instant.startsWith('2026-01-01')
      ? '2025-12-31' : calendar.ownerDate(key, instant),
  }), 'invalid_transfer');
});

test('v1 decoded session retains signed limits, mode checks and the date-count boundary', () => {
  const { historyObservation, ...legacy } = base.accepted;
  const makeDates = count => Array.from({ length: count }, (_, day) =>
    new Date(Date.UTC(1900, 0, 1 + day)).toISOString().slice(0, 10));
  const minimum = '-9223372036854775808';
  const admitted = {
    ...base, partitionTargetBytes: minimum, session: { ...base.session, partitionTargetBytes: minimum },
    accepted: { ...legacy, resolvedDateIdentifiers: makeDates(36_600) },
  };
  assert.equal(assessDirectV1TransferSession(admitted, calendar), 'admitted');
  assert.equal(assessDirectV1TransferSession({
    ...admitted, accepted: { ...legacy, resolvedDateIdentifiers: makeDates(36_601) },
  }, calendar), 'invalid_transfer');
  assert.equal(assessDirectV1TransferSession({ ...admitted, mode: 'file' }, calendar), 'invalid_transfer');
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_SESSION_BINDING_ORACLE;
if (oracle) {
  for (const { name, input, expected, calendar } of JSON.parse(readFileSync(oracle))) {
    test('native v1 transfer session ' + name, () => {
      assert.equal(assessDirectV1TransferSession(input, {
        recognizes: zone => zone === calendar.zone && calendar.recognized,
        ownerDate: (zone, instant) => zone === calendar.zone ? calendar.ownerDates[instant] : undefined,
      }), expected);
    });
  }
}
