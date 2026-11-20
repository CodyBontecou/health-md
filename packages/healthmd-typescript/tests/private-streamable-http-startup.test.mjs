import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  evaluatePrivateStreamableHttpStartup as evaluate,
  privateStreamableHttpStartupDenial as denial,
} from '../dist/desktop/private-streamable-http-startup.js';

const native = JSON.parse(readFileSync(new URL('./fixtures/private-streamable-http-startup-native-v1.json', import.meta.url)));
const command = ['mcp', 'serve-http'];

test('the independently validated Origin denial matches both observed native executions', () => {
  assert.equal(evaluate(native.argv), 'unauthenticated_remote_policy');
  const result = denial(native.argv);
  assert.equal(native.observations.length, 2);
  assert.notEqual(native.observations[0].commandSha256, native.observations[1].commandSha256);
  for (const observed of native.observations) {
    assert.equal(result.exitCode, observed.exit);
    assert.equal(Buffer.byteLength(result.stdout), observed.stdoutBytes);
    assert.equal(Buffer.byteLength(result.stderr), observed.stderrBytes);
    assert.equal(createHash('sha256').update(result.stderr).digest('hex'), observed.stderrSha256);
  }
});

test('default loopback and admitted IPv4/IPv6 bind, Host, and loopback client Origin have no denial', () => {
  for (const flags of [[], [
    '--bind', '[::1]:0', '--allowed-host', 'LOCALHOST:8787', '--allowed-host', '[::1]:8787',
    '--allowed-origin', 'http://127.0.0.1:3000',
  ], ['--bind', '127.20.1.2:8787', '--allowed-origin', 'https://localhost:443']]) {
    assert.equal(evaluate([...command, ...flags]), 'loopback_configuration');
    assert.equal(denial([...command, ...flags]), undefined);
  }
});

test('changing the configuration changes the policy, including bind precedence', () => {
  assert.equal(evaluate([...command, '--allowed-host', 'proxy.example.invalid']), 'unauthenticated_remote_policy');
  assert.equal(evaluate([...command, '--allowed-origin', 'http://192.0.2.10:80']), 'unauthenticated_remote_policy');
  assert.equal(evaluate([...native.argv.slice(0, 3), '0.0.0.0:0', ...native.argv.slice(4)]), 'non_loopback_bind');
  assert.equal(denial([...command, '--bind', '0.0.0.0:0']), undefined);
});

test('out of scope selectors, options and authority syntax cannot obtain a result', () => {
  const controls = [
    ['mcp', 'serve'], [...command, '--oauth-resource', 'https://browser.example.invalid'],
    [...command, '--bind', '127.0.0.1'], [...command, '--bind', '127.0.0.1:65536'],
    [...command, '--bind', '127.0.0.1:0', '--bind', '[::1]:0'],
    [...command, '--allowed-host', 'localhost\n'], [...command, '--allowed-origin'],
    [...command, '--allowed-origin', 'http://localhost/path'],
    [...command, '--allowed-origin', 'http://[::1]:3000'],
    [...command, '--allowed-host', 'external.example'],
    [...command, '--allowed-host', 'localhost@browser.example.invalid'],
  ];
  for (const argv of controls) {
    assert.equal(evaluate(argv), 'outside_scope');
    assert.equal(denial(argv), undefined);
  }
});
