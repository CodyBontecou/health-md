import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';

const sha256 = text => createHash('sha256').update(text).digest('hex');
const raw = readFileSync(new URL('./fixtures/desktop-query-traversal-rust-v1.json', import.meta.url));
assert.equal(sha256(raw), '0f656f50e0c2ca25f4019b32a9b0766dd61e7caff1f4d0033d9bc03cad4c944f');
const fixture = JSON.parse(raw);
// The shared collector has fast boundary tests with reduced limits. Installed
// qualification also exercises the full-size production limits.
const cases = process.env.HEALTHMD_QUERY_TRAVERSAL_FULL === '1' ? fixture.cases :
  fixture.cases.filter(item => !item.pages.some(page => page.padding_bytes !== undefined));
const hosts = [runDesktopCli, runClosedDesktopCli];
const query = ['--json', 'query', 'healthmd_workouts', '--arguments={"dates":{"type":"all_available"}}'];
const exact = (argv, queryValidatedPage) => Object.freeze({
  schema: 'healthmd.native_desktop_query', schemaVersion: 1, argv: Object.freeze([...argv]), queryValidatedPage,
});
const page = (queryJsonUtf8, response) => ({
  schema: 'healthmd.native_validated_query_page', schemaVersion: 1, queryJsonUtf8,
  responseJsonUtf8: Buffer.from(JSON.stringify(response)),
});

async function run(host, argv, capabilities, isTTY = false) {
  let stdout = '', stderr = '';
  const code = await host(argv, {
    stdout: { isTTY, write(chunk) { stdout += chunk; } },
    stderr: { write(chunk) { stderr += chunk; } },
  }, capabilities);
  return { code, stdout, stderr };
}

for (const host of hosts) {
  test(`${host.name} traverses native-validated pages with the current Rust limits`, async () => {
    for (const item of cases) {
      const argv = ['--json', '--port=0', 'query', item.operation, '--arguments='+JSON.stringify(item.arguments)];
      const requests = [];
      const adapter = exact(argv, async function (wire, detail) {
        assert.equal(this, adapter);
        const index = requests.length;
        // Native JSON object keys are compact and sorted on the wire. Retain exact bytes in the transcript.
        requests.push(`{"detail_level":${JSON.stringify(detail)},"query":${Buffer.from(wire).toString()}}`);
        const result = item.mode === 'page_limit' ? { items: [], next_cursor: `cursor-${index + 1}` }
          : { ...item.pages[index] };
        if (result.padding_bytes !== undefined) {
          result.synthetic_padding = 'x'.repeat(result.padding_bytes);
          delete result.padding_bytes;
        }
        return page(wire, result);
      });
      const actual = await run(host, argv, { directQuery: adapter });
      assert.equal(requests.length, item.calls, item.id);
      assert.equal(sha256('['+requests.join(',')+']'), item.request_sha256, item.id);
      assert.equal(actual.stderr, '', item.id);
      if (item.message !== undefined) {
        assert.equal(actual.code, 1, item.id);
        const failure = JSON.parse(actual.stdout);
        assert.equal(failure.error, 'healthmd_query_failed', item.id);
        assert.equal(failure.message, item.message, item.id);
      } else {
        assert.equal(actual.code, 0, item.id);
        assert.equal(sha256(actual.stdout), item.stdout_sha256, item.id);
      }
    }
  });
}

test('dispatch requires an exact own native binding, and malformed replies expose no page', async () => {
  let callbacks = 0, getters = 0;
  const good = exact(query, async wire => {
    callbacks++;
    return page(wire, { items: [] });
  });
  for (const host of hosts) {
    const accessor = { get directQuery() { getters++; return good; } };
    const wrongArgv = [...query, '--port=0'];
    for (const [argv, capability] of [
      [query, accessor], [wrongArgv, { directQuery: good }],
      [query, { directQuery: { ...good } }],
      [query, { directQuery: exact(query, async wire => {
        wire.fill(0);
        return page(wire, { items: [] });
      }) }],
      [query, { directQuery: exact(query, async wire => {
        const reply = page(wire, {});
        return { ...reply, get responseJsonUtf8() { getters++; return reply.responseJsonUtf8; } };
      }) }],
    ]) {
      assert.deepEqual(await run(host, argv, capability),
        { code: 1, stdout: '', stderr: 'healthmd: private native query unavailable\n' });
    }
    const inherited = await run(host, query, Object.create({ directQuery: good }));
    assert.equal(inherited.code, 2);
    assert.equal(inherited.stdout, '');
    const human = await run(host, query.slice(1), accessor, true);
    assert.deepEqual(human, { code: 1, stdout: '', stderr: 'healthmd: private native query unavailable\n' });
    assert.deepEqual(await run(host, query, { directQuery: good }, true),
      { code: 0, stdout: '{\n  "items": []\n}\n', stderr: '' });
  }
  assert.equal(callbacks, hosts.length);
  assert.equal(getters, 0);
});

test('native failure after an admitted page terminates traversal atomically', async () => {
  for (const host of hosts) {
    for (const [reason, code] of [
      ['source_unavailable', 'direct_source_unavailable'], ['wait_cancelled', 'request_cancelled'],
      ['backend', 'healthmd_query_failed'], ['initialization', 'direct_initialization_failed'],
    ]) {
      const argv = ['--json', 'query', 'healthmd_workouts',
        '--arguments={"dates":{"type":"all_available"},"all_pages":true}', '--wake-timeout=37'];
      let calls = 0;
      const actual = await run(host, argv, { directQuery: exact(argv, async wire => {
        calls++;
        if (calls === 1 && reason !== 'initialization') return page(wire, { items: [1], next_cursor: 'next' });
        return { schema: 'healthmd.native_desktop_query_failure', schemaVersion: 1,
          reason, message: 'Synthetic native failure.', queryJsonUtf8: wire };
      }) });
      assert.equal(calls, reason === 'initialization' ? 1 : 2);
      assert.equal(actual.code, 1);
      assert.equal(actual.stderr, '');
      const failure = JSON.parse(actual.stdout);
      assert.equal(failure.error, code);
      assert.equal(failure.message, 'Synthetic native failure.');
      assert.equal(failure.wake_window_seconds, reason === 'source_unavailable' ? 37 : undefined);
      assert.equal(failure.pages, undefined);
    }
  }
});
