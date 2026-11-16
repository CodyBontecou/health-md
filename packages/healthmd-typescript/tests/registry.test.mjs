import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { executeRegistryRequest } from '../dist/domain/registry.js';

const corpus = JSON.parse(readFileSync(new URL('./fixtures/registry-oracle-v1.json', import.meta.url)));
const bundle = readFileSync(new URL('../dist/registry-host.js', import.meta.url), 'utf8');
const sandbox = vm.createContext(Object.create(null), {codeGeneration: {strings: false, wasm: false}});
vm.runInContext(bundle, sandbox, {timeout: 1000});

test('all frozen incumbent authorities match exact bytes in module and self-contained host', () => {
  for (const [index, c] of corpus.cases.entries()) {
    for (const execute of [executeRegistryRequest, sandbox.HealthMdRegistryHost.execute]) {
      const bytes = Buffer.from(execute(c.request_utf8));
      assert.equal(bytes.length, c.response_length, `case ${index} byte count`);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), c.response_sha256, `case ${index} digest`);
    }
  }
});

test('closed request grammar rejects malformed, duplicate, noninteger and Unicode inputs without echo', () => {
  const good = JSON.parse(corpus.cases[1].request_utf8);
  const invalid = [null, 'private payload', '{}', '[]', 'null',
    JSON.stringify({...good, extra: true}), JSON.stringify({...good, profile_id: '\ud800'}),
    corpus.cases[1].request_utf8.replace('"registry_version":1', '"registry_version":1.0'),
    corpus.cases[1].request_utf8.replace('"registry_version":1', '"registry_version":1e0'),
    corpus.cases[1].request_utf8.replace('"registry_version":1', '"registry_version":-0'),
    corpus.cases[1].request_utf8.replace('"registry_version":1', '"registry_version":4294967296'),
    corpus.cases[1].request_utf8.replace('{', '{"profile_id":"duplicate",'),
    corpus.cases[1].request_utf8.replace('{', '{"profile_\\u0069d":"duplicate",'),
    '\u00a0' + corpus.cases[1].request_utf8,
    corpus.cases[1].request_utf8.replace(':1', ':\u00a01'),
    ' '.repeat(1025), JSON.stringify({...good, profile_id: '😀'.repeat(300)})];
  for (const input of invalid) {
    assert.equal(executeRegistryRequest(input), '{"ok":false,"error":{"code":"invalid_request","message":"registry request is invalid"}}');
  }
  // Field ordering and JSON escapes are syntax, not authority differences.
  const reordered = JSON.stringify({registry_sha256: good.registry_sha256, registry_version: 1, profile_id: good.profile_id});
  assert.equal(executeRegistryRequest(reordered), executeRegistryRequest(corpus.cases[1].request_utf8));
});

test('pure bundle imports no host authority or ambient services', () => {
  assert.equal(typeof sandbox.HealthMdRegistryHost.execute, 'function');
  assert.equal(vm.runInContext('typeof process + typeof require + typeof fetch + typeof TextEncoder', sandbox), 'undefinedundefinedundefinedundefined');
  const result = JSON.parse(executeRegistryRequest(JSON.stringify({profile_id: 'unknown', registry_version: 1, registry_sha256: 'x'})));
  assert.equal(result.error.code, 'unsupported_registry_profile');
});
