import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
const backingFixture = readFileSync(new URL('stdio-backings-rust-v1.json', fixtures));
assert.equal(createHash('sha256').update(backingFixture).digest('hex'), 'a05da926690442556223c75106f2f8a1dbd6ac8c4de439fa67f4a21195123f53');
const backings = JSON.parse(backingFixture);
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
  const backing = settings.backing ?? 'database';
  const indexRevision = settings.revision ?? revision;
  const snapshot = { status: 'success', schemaVersion: 1, backing, indexRevision };
  let replyWritten;
  let spent = false;
  const native = Object.freeze({
    role: settings.role ?? role,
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
            return { ...snapshot, schema: 'healthmd.native_agent_data_catalog_snapshot', records: [] };
          },
          async loadRecordsSnapshot() {
            events.push('records-snapshot');
            return { ...snapshot, schema: 'healthmd.native_agent_data_records_snapshot', records: [], artifacts: [] };
          },
          async loadArtifactsSnapshot() {
            events.push('artifacts-snapshot');
            return { ...snapshot, schema: 'healthmd.native_agent_data_artifacts_snapshot', artifacts: [] };
          },
          async readVerifiedArtifact() { assert.fail('empty backing cannot provide payloads'); },
        },
        sha256: settings.synchronized ? {
          async create() { return createHash('sha256'); },
          async update(hash, bytes) { hash.update(bytes); },
          async finish(hash) { return hash.digest('hex'); },
          async discard() {},
        } : {
          async create() { assert.fail('control must not hash'); },
        },
        cursorMac: {
          async create() { events.push('key-open'); return token; },
          async close(handle) { assert.equal(handle, token); events.push('key-close'); },
        },
        input: (async function* () {
          events.push('stdin');
          for (const chunk of chunks) {
            if (!settings.synchronized) { yield chunk; continue; }
            const written = Promise.withResolvers();
            replyWritten = written.resolve;
            yield chunk;
            await written.promise;
          }
        })(),
        decodeUtf8Lossy: decoder.decode.bind(decoder),
        async write(frame) {
          events.push('write');
          if (settings.noSink) throw Error('private sink failure');
          frames.push(Buffer.from(frame));
          replyWritten?.();
        },
        async close() { events.push('release'); },
      });
    },
  });
  return { events, frames, capabilities: { localAgentDataStdio: native } };
}

for (const entry of [runDesktopCli, runClosedDesktopCli]) {
  for (const row of backings.cases) {
    test(`${entry.name} serves the exact native ${row.source} stdio transcript through a bound lease`, { timeout: 5000 }, async () => {
      const role = `private_local_agent_data_${row.source}_stdio`;
      const chunks = backings.requests_ndjson_utf8.trimEnd().split('\n').map(line => Buffer.from(line + '\n'));
      const h = lease(chunks, { role, backing: row.source, revision: row.revision, synchronized: true });
      const transcript = capture();
      assert.equal(await entry(['mcp', 'serve-data'], transcript.output, h.capabilities), 0);
      assert.deepEqual(Buffer.concat(h.frames), Buffer.from(row.responses_ndjson_utf8));
      assert.deepEqual([transcript.stdout, transcript.stderr], [[], []]);
      assert.deepEqual(h.events.slice(-2), ['key-close', 'release']);
      assert.equal(h.events.filter(event => event === 'release').length, 1);

      const crossed = lease(chunks, { role, backing: row.source === 'directory' ? 'object_store' : 'directory',
        revision: row.revision, synchronized: true });
      assert.equal(await entry(['mcp', 'serve-data'], transcript.output, crossed.capabilities), 1);
      assert.deepEqual(crossed.frames, []);
      assert.deepEqual(crossed.events, ['take', 'grant', 'snapshot', 'release']);
      assert.deepEqual(transcript.stderr, ['healthmd: the Agent Data index could not be loaded\n']);
    });
  }

  test(`${entry.name} confines Agent Data serving to a valid native lease`, async () => {
    let touches = 0;
    const take = async () => { ++touches; assert.fail('out-of-scope open'); };
    const native = Object.freeze({ role, take });
    for (const argv of [
      ['mcp', 'serve-data', '--database', '/private/synthetic.sqlite', '--grant', '/private/synthetic.json'],
      ['mcp', 'serve-data', '--directory', '/private/synthetic', '--grant', '/private/synthetic.json'],
      ['mcp', 'serve-data', '--object-store-url', 'https://synthetic.invalid', '--bucket', 'test',
        '--grant', '/private/synthetic.json'],
    ]) {
      const transcript = capture();
      assert.equal(await entry(argv, transcript.output, { localAgentDataStdio: native }), 2);
      assert.deepEqual([transcript.stdout, transcript.stderr], [[], [usage]]);
    }
    for (const cap of [{}, Object.create({ localAgentDataStdio: native })]) {
      const transcript = capture();
      assert.equal(await entry(['mcp', 'serve-data'], transcript.output, cap), 2);
      assert.equal(JSON.parse(transcript.stdout.join('')).error_kind, 'missing_required_argument');
      assert.deepEqual(transcript.stderr, []);
    }
    const tty = capture();
    tty.output.stdout.isTTY = true;
    assert.equal(await entry(['mcp', 'serve-data'], tty.output, { localAgentDataStdio: native }), 2);
    assert.match(tty.stdout.join(''), /Error: Invalid request/);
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
