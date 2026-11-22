import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';

const sha = input => createHash('sha256').update(input).digest('hex');
const bytes = readFileSync(new URL('./fixtures/android-completed-cache-refusal-native-v1.json', import.meta.url));
assert.equal(sha(bytes), '2194e3e5ff7796f2de1ab340c7fcc1c4c31e2dc9e1ca60e0444f5dd273507a05');
const evidence = JSON.parse(bytes);
assert.equal(evidence.source_receipt_sha256, 'f7338c77f15e1480f3ed7e6a6b8dd05c9db9f8197bd608ebc57cd8f7bb44d962');
assert.equal(sha(evidence.native_error_utf8), evidence.native_error_sha256);
assert.equal(Buffer.byteLength(evidence.native_error_utf8), 580);
const [first, second] = evidence.cases;
assert.notEqual(first.descriptorSha256, second.descriptorSha256);
assert.notEqual(first.cachedReceiptSha256, second.cachedReceiptSha256);
const role = 'private_completed_generated_v2_cache_refusal';
const jobId = '01234567-89ab-4cde-8012-3456789ac202';
const argv = ['--json', 'resume', jobId, '--timeout', '5', '--wake-timeout', '0'];
const invalid = [1, '', 'healthmd: private Android completed generated resume unavailable\n'];
const defaultFailure = [2, '', 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n'];
const owner = (read, rest = {}) => Object.freeze({ role, jobId, readRetainedCacheIntegrity: read, ...rest });
const offer = binding => ({ completedGeneratedCacheRefusal: binding });

async function invoke(run, capabilities, args = argv, tty = false) {
  let stdout = '', stderr = '';
  const exit = await run(args, { stdout: { isTTY: tty, write(text) { stdout += text; } },
    stderr: { write(text) { stderr += text; } } }, capabilities);
  return [exit, stdout, stderr];
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} classifies both exact retained digest mismatches once after the private read`, async () => {
    for (const view of evidence.cases) {
      let resolve, stdout = '', calls = 0;
      const reply = new Promise(release => { resolve = release; });
      const binding = owner(function (...args) {
        calls++;
        assert.equal(this, binding);
        assert.deepEqual(args, []);
        return reply;
      });
      const capabilities = offer(binding);
      const held = run(argv, { stdout: { write(text) { stdout += text; } },
        stderr: { write: assert.fail } }, capabilities);
      assert.equal(calls, 1);
      assert.equal(stdout, '');
      assert.deepEqual(await invoke(run, capabilities), invalid);
      resolve(Object.freeze(view));
      assert.equal(await held, 1);
      assert.equal(stdout, evidence.native_error_utf8);
      assert.deepEqual(await invoke(run, capabilities), invalid);
      assert.equal(calls, 1);
    }
  });

  test(`${run.name} leaves absent native authority, help and alternate invocations untouched`, async () => {
    let accessors = 0, callbacks = 0;
    const read = () => { callbacks++; return Promise.resolve(first); };
    const binding = owner(read);
    const getter = { get completedGeneratedCacheRefusal() { accessors++; return binding; } };
    assert.deepEqual(await invoke(run, {}), defaultFailure);
    assert.deepEqual(await invoke(run, offer(undefined)), defaultFailure);
    assert.deepEqual(await invoke(run, getter), invalid);
    assert.deepEqual(await invoke(run, offer(owner(read, { role: 'private_failed_v1_job_resume' }))), invalid);
    assert.deepEqual(await invoke(run, offer(owner(read, { jobId: '22222222-2222-4222-8222-222222222222' }))), invalid);
    assert.deepEqual(await invoke(run, offer(Object.freeze({ ...binding,
      get readRetainedCacheIntegrity() { accessors++; return read; } }))), invalid);
    for (const [args, tty] of [
      [argv, true], [argv.slice(1), false], [argv.slice(0, -1), false],
      [[...argv, '--help'], false], [[...argv.slice(0, -1), '1'], false],
      [[argv[0], argv[1], '22222222-2222-4222-8222-222222222222', ...argv.slice(3)], false],
    ]) {
      assert.deepEqual(await invoke(run, getter, args, tty), await invoke(run, {}, args, tty));
    }
    assert.equal(accessors, 0);
    assert.equal(callbacks, 0);
  });

  test(`${run.name} refuses healthy, incomplete and crossed scalar facts without reading protected bytes`, async () => {
    let calls = 0, accessors = 0;
    const mutations = [
      { version: 1 }, { productId: 'android_provider_native_snapshot_v1' }, { state: 'awaiting_peer_acknowledgement' },
      { jobId: '22222222-2222-4222-8222-222222222222' }, { descriptorStatus: 'failure' },
      { descriptorBytes: 449 }, { cachedReceiptBytes: 449 },
      { cachedReceiptSha256: first.descriptorSha256 }, // restored-pristine descriptor
      { cachedReceiptSha256: first.cachedReceiptSha256 + '\n' },
      { descriptorSha256: first.descriptorSha256.toUpperCase() },
      { get cachedReceiptSha256() { accessors++; return first.cachedReceiptSha256; } },
      { relativePath: 'unavailable' },
    ];
    const results = mutations.map(mutation => Object.freeze(Object.defineProperties({ ...first },
      Object.getOwnPropertyDescriptors(mutation))));
    const reads = [
      ...results.map(result => () => Promise.resolve(result)),
      () => Promise.reject(new Error('private native details')),
      () => ({ get then() { accessors++; return () => {}; } }),
    ];
    for (const read of reads) {
      const binding = owner(() => { calls++; return read(); });
      assert.deepEqual(await invoke(run, offer(binding)), invalid);
      assert.deepEqual(await invoke(run, offer(binding)), invalid);
    }
    assert.equal(calls, reads.length);
    assert.equal(accessors, 0);
  });
}
