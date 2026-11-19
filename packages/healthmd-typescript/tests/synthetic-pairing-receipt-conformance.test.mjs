import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PrivateSyntheticPairingReceiptScope,
  projectSuccessfulSyntheticPairingReceipt as project,
} from '../dist/desktop/synthetic-pairing-receipt-conformance.js';

const success = (port) => Object.freeze({ version: 1, outcome: 'paired', port });
const refuse = (...args) => assert.throws(() => project(...args), {
  name: PrivateSyntheticPairingReceiptScope.name,
  message: 'Private synthetic pairing receipt unavailable.',
});

test('only the public port varies and the CLI JSON has native field order and newline', () => {
  const marker = Object.freeze(Object.assign(Object.create(null), success(63445)));
  assert.equal(project(marker), [
    '{',
    '  "device": {',
    '    "installation_id": "01234567-89ab-4cde-8012-3456789ac301",',
    '    "name": "Synthetic iPhone refreshed",',
    '    "platform": "ios"',
    '  },',
    '  "listener": {',
    '    "addresses": [],',
    '    "port": 63445,',
    '    "service_type": null,',
    '    "transport": "manual-ip"',
    '  },',
    '  "schema": "healthmd.direct_pairing_result",',
    '  "schema_version": 1,',
    '  "status": "success"',
    '}',
    '',
  ].join('\n'));
  for (const port of [1, 65535]) {
    assert.equal(JSON.parse(project(success(port))).listener.port, port);
  }
});

test('rejects the wrong authority and argument count', () => {
  for (const candidate of [
    undefined,
    null,
    Object.freeze({ version: 2, outcome: 'paired', port: 1 }),
    Object.freeze({ version: 1, outcome: 'denied', port: 1 }),
    Object.freeze({ version: 1, outcome: 'completed', port: 1 }),
    Object.freeze({ version: 1, outcome: 'paired' }),
    { ...success(1) },
    Object.freeze({ ...success(1), role: 'cli' }),
    Object.freeze({ ...success(1), [Symbol()]: true }),
    Object.freeze(Object.create(success(1))),
  ]) refuse(candidate);
  refuse();
  refuse(success(1), undefined);
});

test('refuses non-integer, out-of-range and active port values', () => {
  let calls = 0;
  const getter = Object.freeze({
    version: 1, outcome: 'paired',
    get port() { calls += 1; return 1; },
  });
  const active = Object.freeze({
    valueOf() { calls += 1; return 1; },
  });
  for (const port of [0, -1, 65536, NaN, Infinity, 1.25, '1', 1n, active]) {
    refuse(success(port));
  }
  refuse(getter);
  assert.equal(calls, 0);
});
