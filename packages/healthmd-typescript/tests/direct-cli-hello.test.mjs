import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { prepareDirectCliHello } from '../dist/protocol/direct-cli-hello.js';

const id = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const peer = {
  platform: 'ios',
  protocolVersions: [1, 3, 4],
  exportHistoryObservationVersions: [1, 2],
  scopedDailyNoteVersions: [2],
  wake: { supported: true },
};

test('the peer hello alone cannot enable history or an unsupported note version', () => {
  for (const trusted of [null, 'android']) {
    const { wire, ...negotiated } = prepareDirectCliHello(id, trusted, peer);
    const local = JSON.parse(Buffer.from(wire)).hello._0;
    assert.equal(local.installationID, id.toUpperCase());
    assert.equal(local.platform, 'macos_cli');
    assert.equal(Object.hasOwn(local, 'exportHistoryObservationVersions'), false);
    assert.equal(Object.hasOwn(local, 'scopedDailyNoteVersions'), false);
    assert.deepEqual(negotiated, {
      protocolVersion: 3, historyObservationVersion: null, scopedDailyNoteVersion: null,
      expectsWakeEnrollment: true,
    });
  }
});

test('trusted Apple history and bilateral notes allow their implemented version', () => {
  const { wire, ...negotiated } = prepareDirectCliHello(id, 'ios', {
    ...peer, protocolVersions: [4], scopedDailyNoteVersions: [2, 1, 1], wake: { supported: false },
  });
  const local = JSON.parse(Buffer.from(wire)).hello._0;
  assert.deepEqual(local.exportHistoryObservationVersions, [1]);
  assert.deepEqual(local.scopedDailyNoteVersions, [1]);
  assert.deepEqual(negotiated, {
    protocolVersion: null, historyObservationVersion: 1, scopedDailyNoteVersion: 1,
    expectsWakeEnrollment: false,
  });
  assert.equal(prepareDirectCliHello(id + '\n', 'ios', peer), undefined);
});

const oracle = process.env.HEALTHMD_TEST_CLI_HELLO_ORACLE;
if (oracle) {
  for (const [index, { installationId, trustedPlatform, peer, expected }] of JSON.parse(readFileSync(oracle)).entries()) {
    test('CLI hello Rust wire and negotiation case ' + index, () => {
      const { wire, ...negotiated } = prepareDirectCliHello(installationId, trustedPlatform, peer);
      assert.deepEqual({ wire: Buffer.from(wire).toString(), ...negotiated }, expected);
    });
  }
}

const encrypted = process.env.HEALTHMD_TEST_CLI_HELLO_ENCRYPTED_ORACLE;
if (encrypted) {
  for (const [index, { installationId, trustedPlatform, peer, wire }] of JSON.parse(readFileSync(encrypted)).entries()) {
    test('CLI hello matches exact decrypted pairing frame ' + index, () => {
      assert.equal(Buffer.from(prepareDirectCliHello(installationId, trustedPlatform, peer).wire).toString(), wire);
    });
  }
}
