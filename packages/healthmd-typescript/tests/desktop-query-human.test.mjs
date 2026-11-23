import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';
import { presentationForEnvironment } from '../dist/desktop/internal/structured-presentation.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const read = name => readFileSync(new URL('./fixtures/' + name, import.meta.url));
const raw = read('desktop-query-presentation-native-rust-v1.json');
assert.equal(digest(raw), '5b8b259313ae964830efc74a8f9302d3c84dde1f1595cc7f6f14cc44051e8969');
const fixture = JSON.parse(raw);
const sleep = read('private-ios-v3-sleep-sessions-native-v1.json');
assert.equal(digest(sleep), '7bdebcbc89c7290edf8365749d3a8efc27a5b6bd021eb779a3d34dff6d4190a5');
const sleepCases = JSON.parse(sleep).cases;
const frozen = (argv, queryValidatedPage) => Object.freeze({
  schema: 'healthmd.native_desktop_query', schemaVersion: 1, argv: Object.freeze([...argv]), queryValidatedPage,
});

async function run(host, argv, binding, terminal, env) {
  let stdout = '', stderr = '';
  const code = await host(argv, {
    stdout: { isTTY: terminal, write(chunk) { stdout += chunk; } },
    stderr: { write(chunk) { stderr += chunk; } },
    presentation: presentationForEnvironment(env, terminal),
  }, { directQuery: binding });
  return { stdout, stderr, code };
}

for (const host of [runDesktopCli, runClosedDesktopCli]) {
  test(`${host.name} matches Rust query presentation across output modes`, async () => {
    for (const item of fixture.cases) {
      const argv = [
        ...(item.json ? ['--json'] : []), 'query', 'healthmd_sleep_sessions',
        '--arguments='+JSON.stringify({ dates: {type:'all_available'}, all_pages:item.all_pages }),
        ...(item.human ? ['--human'] : []),
      ];
      let calls = 0;
      const binding = frozen(argv, async (queryJsonUtf8, detail) => {
        assert.equal(detail, 'lossless');
        const page = fixture.pages[item.pages[calls++]];
        if (item.exit === 1) {
          return { schema: 'healthmd.native_desktop_query_failure', schemaVersion: 1,
            queryJsonUtf8, reason: 'backend', message: 'Synthetic native refusal.' };
        }
        assert.ok(page);
        const wire = page.wire ?? sleepCases[page.existing_sleep_case].response_json_utf8;
        return { schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
          queryJsonUtf8, responseJsonUtf8: Buffer.from(wire), historyDisclosure: page.disclosure };
      });
      const actual = await run(host, argv, binding, item.tty, item.env);
      assert.equal(calls, item.pages.length || 1, item.id);
      assert.equal(actual.code, item.exit, item.id);
      assert.equal(actual.stderr, '', item.id);
      assert.equal(Buffer.byteLength(actual.stdout), item.stdout_bytes, item.id);
      assert.equal(digest(actual.stdout), item.stdout_sha256, item.id);
    }
  });
}

test('human query output refuses missing or accessor-only native disclosure', async () => {
  const argv = ['query', 'healthmd_sleep_sessions', '--human', '--arguments={"dates":{"type":"all_available"}}'];
  let gets = 0;
  for (const host of [runDesktopCli, runClosedDesktopCli]) {
    for (const accessor of [false, true]) {
      const binding = frozen(argv, async queryJsonUtf8 => {
        const reply = { schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
          queryJsonUtf8, responseJsonUtf8: Buffer.from(fixture.pages.legacy.wire) };
        return accessor ? Object.defineProperty(reply, 'historyDisclosure', {
          get() { gets++; return 'Unadmitted history text'; },
        }) : reply;
      });
      const result = await run(host, argv, binding, false, {});
      assert.equal(result.code, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, 'healthmd: private native query unavailable\n');
    }
  }
  assert.equal(gets, 0);
});
