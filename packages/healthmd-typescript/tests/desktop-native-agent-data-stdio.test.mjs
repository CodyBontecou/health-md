import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { observeAgentDataArtifacts, observeAgentDataReadChunk, observeAgentDataRecords } from '../dist/desktop/agent-data-catalog-conformance.js';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';

const root = new URL('../../../', import.meta.url);
const fixtures = new URL('apps/cli/tests/typescript-host/agent-data/fixtures/', root);
const raw = JSON.parse(readFileSync(new URL('catalog-raw-snapshot-v1.json', fixtures)));
const catalog = JSON.parse(readFileSync(new URL('catalog-rust-v1.json', fixtures)));
const five = JSON.parse(readFileSync(new URL('five-tool-session-rust-v1.json', fixtures)));
const version = readFileSync(new URL('apps/cli/Cargo.toml', root), 'utf8').match(/^version\s*=\s*"([^"]+)"/m)[1];
const grant = catalog.cases.find(entry => entry.case_id === 'full').grant_utf8;
const revision = raw.tables.store_meta.rows.find(([key]) => key === 'content_revision')[1];
const role = 'private_local_agent_data_sqlite_stdio';
const unavailable = 'healthmd: private native Agent Data stdio unavailable\n';
const usage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';

test('native terminal artifact and records observers reproduce their exact configured SQLite replies', async () => {
  const { actual } = JSON.parse(readFileSync(new URL('configured-stdio-five-tool-rust-v1.json', fixtures)));
  for (const [id, observe] of [[5, observeAgentDataArtifacts], [6, observeAgentDataRecords]]) {
    const request = actual.requests_ndjson_utf8.split('\n').find(line => line && JSON.parse(line).id === id);
    const wire = actual.stdout_utf8.split('\n').find(line => line && JSON.parse(line).id === id);
    const page = JSON.parse(wire).result.content[0].text;
    const frame = Buffer.from(request);
    assert.deepEqual(Buffer.from(await observe(frame, Buffer.from(page))), Buffer.from(wire));
    const invalid = [
      page.replace('"policy_enforced":true', '"policy_enforced":null'),
      page.replace('"next_cursor":null', '"next_cursor":"cx"'),
      page.replace('"capture_status":"complete"', '"capture_status":"unknown!"'),
    ];
    for (const altered of invalid) {
      assert.notEqual(page, altered);
      assert.equal(Buffer.byteLength(altered), Buffer.byteLength(page));
      await assert.rejects(observe(frame, Buffer.from(altered)), { message: 'agent_data_conformance_scope_not_qualified' });
    }
    await assert.rejects(observe(Buffer.from(request.replace(`"id":${id}`, '"id":9')), Buffer.from(page)),
      { message: 'agent_data_conformance_scope_not_qualified' });
  }
});

test('native chunk observer reproduces both frozen read replies and rejects incomplete or malformed chunks', async () => {
  const { actual } = JSON.parse(readFileSync(new URL('configured-stdio-five-tool-rust-v1.json', fixtures)));
  for (const id of [7, 8]) {
    const request = actual.requests_ndjson_utf8.split('\n').find(line => line && JSON.parse(line).id === id);
    const wire = actual.stdout_utf8.split('\n').find(line => line && JSON.parse(line).id === id);
    const page = JSON.parse(wire).result.content[0].text;
    const frame = Buffer.from(request);
    assert.deepEqual(Buffer.from(await observeAgentDataReadChunk(frame, Buffer.from(page))), Buffer.from(wire));
    for (const altered of [
      page.replace('"complete":true', '"complete":null'),
      page.replace('"offset":0', '"offset":1'),
      page.replace(/"data":"[A-Za-z0-9+/]/, '"data":"_'),
      page.replace(/("(?:record|artifact)_id":")[0-9a-f]/, '$1x'),
    ]) {
      assert.notEqual(page, altered);
      assert.equal(Buffer.byteLength(altered), Buffer.byteLength(page));
      await assert.rejects(observeAgentDataReadChunk(frame, Buffer.from(altered)),
        { message: 'agent_data_conformance_scope_not_qualified' });
    }
  }
});

function capture() {
  const stdout = [];
  const stderr = [];
  return { stdout, stderr, output: {
    stdout: { write(text) { stdout.push(text); } },
    stderr: { write(text) { stderr.push(text); } },
  } };
}

function lease(chunks, settings = {}) {
  const events = [];
  const frames = [];
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const token = Object.freeze({});
  let spent = false;
  const native = Object.freeze({
    role,
    async take() {
      if (spent) throw Error('consumed');
      spent = true;
      events.push('take');
      return Object.freeze({
        productVersion: version,
        records: {
          async loadGrant() {
            events.push('grant');
            if (settings.noGrant) throw Error('private details never escape');
            return { status: 'success', grantJson: grant };
          },
          async loadSnapshot() {
            events.push('snapshot');
            return { status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot',
              schemaVersion: 1, backing: 'database', indexRevision: revision, records: [] };
          },
        },
        sha256: { async create() { assert.fail('control must not hash'); } },
        cursorMac: {
          async create() { events.push('key-open'); return token; },
          async close(handle) { assert.equal(handle, token); events.push('key-close'); },
        },
        input: (async function* () {
          events.push('stdin');
          yield* chunks;
        })(),
        decodeUtf8Lossy: decoder.decode.bind(decoder),
        async write(frame) {
          events.push('write');
          if (settings.noSink) throw Error('private sink failure');
          frames.push(Buffer.from(frame));
        },
        async close() { events.push('release'); },
      });
    },
  });
  return { events, frames, capabilities: { localAgentDataStdio: native } };
}

for (const entry of [runDesktopCli, runClosedDesktopCli]) {
  test(`${entry.name} confines Agent Data serving to a valid native lease`, async () => {
    let touches = 0;
    const take = async () => { ++touches; assert.fail('out-of-scope open'); };
    const native = Object.freeze({ role, take });
    for (const argv of [
      ['mcp', 'serve-data', '--database', '/private/synthetic.sqlite', '--grant', '/private/synthetic.json'],
      ['mcp', 'serve-data', '--serve-transport', 'streamable-http'],
      ['--human', 'mcp', 'serve-data'], ['mcp', 'serve-data', '--index', '/private/synthetic'],
    ]) {
      const transcript = capture();
      assert.equal(await entry(argv, transcript.output, { localAgentDataStdio: native }), 2);
      assert.deepEqual([transcript.stdout, transcript.stderr], [[], [usage]]);
    }
    for (const cap of [{}, Object.create({ localAgentDataStdio: native })]) {
      const transcript = capture();
      assert.equal(await entry(['mcp', 'serve-data'], transcript.output, cap), 2);
      assert.deepEqual([transcript.stdout, transcript.stderr], [[], [usage]]);
    }
    const tty = capture();
    tty.output.stdout.isTTY = true;
    assert.equal(await entry(['mcp', 'serve-data'], tty.output, { localAgentDataStdio: native }), 2);
    for (const cap of [
      { localAgentDataStdio: Object.freeze({ role: 'wrong-role', take }) },
      { get localAgentDataStdio() { ++touches; assert.fail('lease getter'); } },
      { localAgentDataStdio: Object.freeze({ role, get take() { ++touches; assert.fail('method getter'); } }) },
      { localAgentDataStdio: { role, take } },
      { localAgentDataStdio: Object.freeze({ role, take, hidden: false }) },
    ]) {
      const transcript = capture();
      assert.equal(await entry(['--json', 'mcp', 'serve-data'], transcript.output, cap), 1);
      assert.deepEqual([transcript.stdout, transcript.stderr], [[], [unavailable]]);
    }
    assert.equal(touches, 0);
  });

  test(`${entry.name} owns framed MCP and closes the cursor and lease once at EOF`, async () => {
    const requests = five.inputs_ndjson_utf8.split('\n').slice(0, 4);
    const h = lease([Buffer.from(requests[0].slice(0, 12)), Buffer.from(requests[0].slice(12) + '\n'),
      Buffer.from(requests.slice(1).join('\n'))]);
    const transcript = capture();
    assert.equal(await entry(['mcp', 'serve-data'], transcript.output, h.capabilities), 0);
    const expected = five.actual.stdout_utf8.split('\n').slice(0, 3).join('\n') + '\n';
    assert.deepEqual(Buffer.concat(h.frames), Buffer.from(expected));
    assert.deepEqual(h.events, ['take', 'grant', 'snapshot', 'key-open', 'stdin',
      'write', 'write', 'write', 'key-close', 'release']);
    assert.deepEqual([transcript.stdout, transcript.stderr], [[], []]);
    assert.equal(await entry(['mcp', 'serve-data'], transcript.output, h.capabilities), 1);
    assert.deepEqual(transcript.stderr, [unavailable]);
    assert.equal(h.events.filter(item => item === 'release').length, 1);
  });

  test(`${entry.name} releases native scope on startup and write failures`, async () => {
    const startup = lease([], { noGrant: true });
    const failedOpen = capture();
    assert.equal(await entry(['mcp', 'serve-data'], failedOpen.output, startup.capabilities), 1);
    assert.deepEqual(startup.events, ['take', 'grant', 'release']);
    assert.deepEqual(failedOpen.stderr, ['healthmd: the Agent Data grant could not be read\n']);
    const line = five.inputs_ndjson_utf8.split('\n')[0];
    const sink = lease([Buffer.from(line + '\n')], { noSink: true });
    const failedWrite = capture();
    assert.equal(await entry(['mcp', 'serve-data'], failedWrite.output, sink.capabilities), 1);
    assert.deepEqual(sink.events, ['take', 'grant', 'snapshot', 'key-open', 'stdin', 'write', 'key-close', 'release']);
    assert.deepEqual([failedWrite.stdout, failedWrite.stderr], [[], [unavailable]]);
  });
}
