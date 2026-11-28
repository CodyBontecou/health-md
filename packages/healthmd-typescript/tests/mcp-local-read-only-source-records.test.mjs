import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  PrivateLocalReadOnlySourceRecordsScope, serveSyntheticLocalReadOnlySourceRecords,
} from '../dist/desktop/mcp-local-read-only-source-records-conformance.js';
import {
  PrivateLocalDirectCapabilitiesScope, serveSyntheticLocalReadOnlyMetadataWithSourceRecords,
} from '../dist/desktop/mcp-local-direct-capabilities-conformance.js';

const bytes = value => new TextEncoder().encode(value);
const sha = value => createHash('sha256').update(value).digest('hex');
const fixtureRaw = readFileSync(new URL('./fixtures/private-bound-source-records-native-v2.json', import.meta.url));
assert.equal(sha(fixtureRaw), '703b2b77048e056298711fbd363984aa14193b42ba7e4c0b4d12a8d2f65c52c0');
const fixture = JSON.parse(fixtureRaw);
const marker = Object.freeze({ schema: 'healthmd.private_local_read_only_source_records', schemaVersion: 1, hasRead: true,
  requestedQueryJsonUtf8: bytes(fixture.requested_query_json_utf8) });
const responseSha = 'b07d9c03ad7636d1a2d3c84b1f26fb4553c2aa2cd4b5189b2c3e0953b6644ad2';
const rejection = {
  error: 'healthmd_query_rejected',
  message: 'The iPhone rejected the bounded query. Check dates, metrics, and readiness.',
};
const transcript = readFileSync(new URL('./fixtures/mcp-local-read-only-source-records-v1.ndjson', import.meta.url), 'utf8');

function frames(args = fixture.arguments_utf8) {
  assert(transcript.includes(fixture.arguments_utf8));
  return transcript.replace(fixture.arguments_utf8, () => args).trimEnd().split('\n').map(line => line + '\n');
}
async function* input(packets = frames()) {
  for (const packet of packets) yield bytes(packet);
}
function port(invoke, cursor) {
  const bind = value => bytes(cursor === undefined ? value : JSON.stringify(JSON.parse(value), (key, item) =>
    key === 'page' ? { cursor, ...item } : item));
  const requestedQueryJsonUtf8 = bind(fixture.requested_query_json_utf8);
  const admittedQueryJsonUtf8 = bind(fixture.admitted_query_json_utf8);
  const invocation = Object.freeze({ schema: 'healthmd.native_bound_query_invocation', schemaVersion: 2,
    detailLevel: 'lossless', requestedQueryJsonUtf8, admittedQueryJsonUtf8 });
  return Object.freeze({ schema: 'healthmd.native_bound_source_records_query', schemaVersion: 2, invocation,
    async queryValidatedPage(requested, admitted) {
      assert.equal(this.invocation, invocation);
      assert.deepEqual(requested, requestedQueryJsonUtf8);
      assert.deepEqual(admitted, admittedQueryJsonUtf8);
      return invoke({ schema: 'healthmd.native_validated_query_page', schemaVersion: 2,
        requestedQueryJsonUtf8: requested, admittedQueryJsonUtf8: admitted,
        responseJsonUtf8: bytes(fixture.response_json_utf8) });
    },
  });
}

test('fixed read-only MCP returns both exact original capabilities and the native-owned compact page', async () => {
  assert.equal(sha(frames().join('')), 'f978920ccd4e2c754e392fb3b8140983bc16c489dd8c81df1796f63899bf23f5');
  let acquires = 0, calls = 0;
  const stdout = [];
  await serveSyntheticLocalReadOnlySourceRecords(marker, input(), async line => {
    const row = JSON.parse(line);
    if (row.id < 5) assert.deepEqual([acquires, calls], [0, 0]);
    stdout.push(line);
  }, async () => {
    acquires++;
    return port(reply => { calls++; return reply; });
  });
  const lines = stdout.join('');
  assert.deepEqual([acquires, calls], [1, 1]);
  assert.deepEqual([Buffer.byteLength(lines), Buffer.byteLength(stdout.at(-1))], [4352, 3455]);
  assert.equal(sha(lines), responseSha);
  assert.deepEqual(stdout.map(line => JSON.parse(line).id), [1, 2, 3, 4, 5]);
});

test('wrong caller, truncated input and changed hidden tool never acquire the native result', async () => {
  await assert.rejects(serveSyntheticLocalReadOnlySourceRecords(Object.freeze({ ...marker, hasRead: false }),
    input(), assert.fail, assert.fail), PrivateLocalReadOnlySourceRecordsScope);
  const changed = frames();
  changed[3] = changed[3].replace('healthmd_pairing_start', 'healthmd_pairing_status');
  for (const wire of [frames().slice(0, 5), changed]) {
    await assert.rejects(serveSyntheticLocalReadOnlySourceRecords(marker, input(wire), async () => {},
      assert.fail), PrivateLocalReadOnlySourceRecordsScope);
  }
});

test('wrong requested bytes, wrong operation and malformed advanced arguments never acquire the owner', async () => {
  for (const argumentsText of [
    fixture.arguments_utf8.replace('"max_items":100', '"max_items":2'),
    fixture.arguments_utf8.replace('source_record_listing', 'metric_series'),
    fixture.arguments_utf8.replace('"lossless"', '"summary"'),
    fixture.arguments_utf8.replace('{"detail_level"', '{"all_pages":false,"detail_level"'),
    fixture.arguments_utf8.replace('{"detail_level"', '{"all_pages":"false","detail_level"'),
    '{}', 'null',
  ]) {
    const ids = [];
    await assert.rejects(serveSyntheticLocalReadOnlySourceRecords(marker, input(frames(argumentsText)),
      async line => { ids.push(JSON.parse(line).id); }, assert.fail), PrivateLocalReadOnlySourceRecordsScope);
    assert.deepEqual(ids, [1, 2, 3, 4]);
  }
});

test('owns the marker bytes before reading input and rejects an accessor marker without invoking it', async () => {
  const original = bytes(fixture.requested_query_json_utf8);
  let inputOpened = false;
  async function* mutatingInput() {
    original.fill(0);
    inputOpened = true;
    yield* input();
  }
  let acquired = 0;
  const observed = [];
  await serveSyntheticLocalReadOnlySourceRecords(Object.freeze({ ...marker, requestedQueryJsonUtf8: original }),
    mutatingInput(), async line => { observed.push(line); }, async () => {
      assert(inputOpened);
      acquired++;
      return port(reply => reply);
    });
  assert.equal(acquired, 1);
  assert.equal(sha(observed.join('')), responseSha);
  inputOpened = false;
  const malformed = Object.freeze({ ...marker, get requestedQueryJsonUtf8() { assert.fail('marker getter'); } });
  await assert.rejects(serveSyntheticLocalReadOnlySourceRecords(malformed, mutatingInput(), assert.fail, assert.fail),
    PrivateLocalReadOnlySourceRecordsScope);
  assert.equal(inputOpened, false);
});

test('failed native owner or wrong echoed admission never publishes ID 5', async () => {
  for (const [wire, outcome, expectedCalls] of [
    [frames(), () => { throw Error('private refusal'); }, 1],
    [frames(), reply => ({ ...reply, admittedQueryJsonUtf8: reply.requestedQueryJsonUtf8 }), 1],
  ]) {
    const stdout = [];
    let calls = 0;
    await assert.rejects(serveSyntheticLocalReadOnlySourceRecords(marker, input(wire),
      async line => { stdout.push(line); }, async () => port(reply => { calls++; return outcome(reply); })),
    PrivateLocalReadOnlySourceRecordsScope);
    assert.equal(calls, expectedCalls);
    assert.deepEqual(stdout.map(line => JSON.parse(line).id), [1, 2, 3, 4]);
  }
});

test('the shared metadata dispatcher matches all five native replies byte for byte', async () => {
  const stdout = [];
  const delivered = Promise.withResolvers();
  async function* stream() {
    yield* input();
    await delivered.promise;
  }
  let acquired = 0;
  await serveSyntheticLocalReadOnlyMetadataWithSourceRecords(marker, stream(), async line => {
    if (JSON.parse(line).id < 5) assert.equal(acquired, 0);
    stdout.push(line);
    if (JSON.parse(line).id === 5) delivered.resolve();
  }, async () => {
    acquired++;
    return port(reply => reply);
  });
  assert.equal(acquired, 1);
  assert.equal(sha(stdout.join('')), responseSha);
});

test('the native-bound rejection returns one normal tool error and the session remains usable', { timeout: 5000 }, async () => {
  const delivered = Promise.withResolvers();
  async function* stream() {
    yield* input();
    await delivered.promise;
    yield bytes('{"jsonrpc":"2.0","id":6,"method":"ping"}\n');
  }
  const stdout = [];
  await serveSyntheticLocalReadOnlyMetadataWithSourceRecords(marker, stream(), async line => {
    stdout.push(line);
    if (JSON.parse(line).id === 5) delivered.resolve();
  }, async () => port(reply => ({ ...reply, schema: 'healthmd.native_validated_query_rejection',
    responseJsonUtf8: bytes(JSON.stringify(rejection)),
  })));
  assert.equal(sha(stdout.slice(0, 5).join('')), '805c2d13387265bc706d06aebaf779b34ae184c8954bff08c01cae13892dfefe');
  const result = JSON.parse(stdout[4]).result;
  assert.equal(result.isError, true);
  assert.equal(result.content.length, 1);
  assert.deepEqual(JSON.parse(result.content[0].text), rejection);
  assert.deepEqual(JSON.parse(stdout[5]).result, {});
});

test('a delivered native cursor permits only the same approved query with that exact cursor', { timeout: 5000 }, async () => {
  const cursor = 'opaque/é\n';
  const base = JSON.parse(fixture.arguments_utf8);
  const nextQuery = (id, nextCursor, maxItems = 100) => JSON.stringify({
    jsonrpc: '2.0', id, method: 'tools/call', params: {
      name: 'healthmd_query', arguments: { ...base,
        request: { ...base.request, page: { ...base.request.page, cursor: nextCursor, max_items: maxItems } } },
    },
  }) + '\n';
  const first = Promise.withResolvers(), second = Promise.withResolvers(), release = Promise.withResolvers();
  const ping = Promise.withResolvers();
  const replies = [];
  let acquired = 0;
  async function* stream() {
    yield* input();
    yield bytes(nextQuery(6, cursor));
    yield bytes('{"jsonrpc":"2.0","id":7,"method":"ping"}\n');
    await ping.promise;
    release.resolve();
    await first.promise;
    yield bytes(nextQuery(8, 'wrong'));
    yield bytes(nextQuery(9, cursor, 99));
    yield bytes(nextQuery(10, cursor));
    await second.promise;
    yield bytes(nextQuery(11, cursor));
  }
  const bind = value => JSON.stringify(JSON.parse(value), (key, item) =>
    key === 'page' ? { cursor, ...item } : item);
  await serveSyntheticLocalReadOnlyMetadataWithSourceRecords(Object.freeze({ ...marker, schemaVersion: 2 }),
    stream(), async line => {
      const row = JSON.parse(line);
      replies.push(row);
      if (row.id === 7) ping.resolve();
      if (row.id === 5) first.resolve();
      if (row.id === 10) second.resolve();
    }, async requested => {
      const index = acquired++;
      assert(index < 2);
      assert.deepEqual(requested, bytes(index === 0 ? fixture.requested_query_json_utf8 : bind(fixture.requested_query_json_utf8)));
      const admitted = bytes(index === 0 ? fixture.admitted_query_json_utf8 : bind(fixture.admitted_query_json_utf8));
      const invocation = Object.freeze({ schema:'healthmd.native_bound_query_invocation', schemaVersion:2,
        detailLevel:'lossless', requestedQueryJsonUtf8:requested, admittedQueryJsonUtf8:admitted });
      return Object.freeze({ schema:'healthmd.native_bound_source_records_query', schemaVersion:2, invocation,
        async queryValidatedPage(requestedBytes, admittedBytes) {
          assert.deepEqual(requestedBytes, requested);
          assert.deepEqual(admittedBytes, admitted);
          if (index === 0) await release.promise;
          return { schema:'healthmd.native_validated_query_page', schemaVersion:2,
            requestedQueryJsonUtf8:requestedBytes, admittedQueryJsonUtf8:admittedBytes,
            responseJsonUtf8:bytes(JSON.stringify({ ...JSON.parse(fixture.response_json_utf8),
              next_cursor:index === 0 ? cursor : null })),
          };
        },
      });
    });
  for (const id of [6, 8, 9, 11]) {
    assert.equal(replies.find(row => row.id === id).error.message, 'Invalid tool arguments');
  }
  for (const [id, next] of [[5, cursor], [10, null]]) {
    const result = replies.find(row => row.id === id).result;
    assert.equal(JSON.parse(result.content[0].text).next_cursor, next);
    assert.equal(result.isError, false);
  }
  assert.equal(acquired, 2);
});

for (const outcome of ['complete', 'cycle', 'rejected', 'wrong binding', 'one page', 'legacy scope']) {
  test(`explicit all_pages honors the native page boundary for ${outcome}`, { timeout: 5000 }, async () => {
    const cursor = 'opaque/é\n';
    const page = JSON.parse(fixture.response_json_utf8);
    const args = { ...JSON.parse(fixture.arguments_utf8), all_pages: outcome !== 'one page' };
    const delivered = Promise.withResolvers();
    const replies = [];
    const acquisitions = [];
    async function* stream() {
      yield* input(frames(JSON.stringify(args)));
      await delivered.promise;
      if (outcome === 'wrong binding') await new Promise(setImmediate);
    }
    await serveSyntheticLocalReadOnlyMetadataWithSourceRecords(
      Object.freeze({ ...marker, schemaVersion: outcome === 'legacy scope' ? 1 : 2 }),
      stream(), async line => {
        const reply = JSON.parse(line);
        replies.push(reply);
        if (reply.id === 5) delivered.resolve();
      }, async requested => {
        const index = acquisitions.length;
        assert(index < 2);
        const binding = index === 0 ? undefined : cursor;
        const capability = port(reply => {
          if (index === 1 && outcome === 'rejected') {
            return { ...reply, schema: 'healthmd.native_validated_query_rejection',
              responseJsonUtf8: bytes(JSON.stringify(rejection)) };
          }
          return { ...reply, responseJsonUtf8: bytes(JSON.stringify({
            ...page, next_cursor: index === 0 || outcome === 'cycle' ? cursor : null,
          })) };
        }, index === 1 && outcome === 'wrong binding' ? 'wrong' : binding);
        acquisitions.push(requested);
        if (outcome !== 'wrong binding' || index === 0) {
          assert.deepEqual(requested, capability.invocation.requestedQueryJsonUtf8);
        } else {
          delivered.resolve();
        }
        return capability;
      }).catch(error => {
        if (outcome !== 'wrong binding' || !(error instanceof PrivateLocalDirectCapabilitiesScope)) throw error;
      });
    if (outcome === 'wrong binding') {
      assert.deepEqual(replies.map(reply => reply.id), [1, 2, 3, 4]);
      assert.equal(acquisitions.length, 2);
      return;
    }
    const reply = replies.at(-1);
    assert.equal(reply.id, 5);
    if (outcome === 'legacy scope') {
      assert.equal(reply.error.message, 'Invalid tool arguments');
      assert.equal(acquisitions.length, 0);
      return;
    }
    assert.equal(acquisitions.length, outcome === 'one page' ? 1 : 2);
    const result = JSON.parse(reply.result.content[0].text);
    assert.equal(reply.result.isError, outcome === 'cycle' || outcome === 'rejected');
    if (outcome === 'cycle') {
      assert.deepEqual(result, { error: 'healthmd_protocol_error',
        message: 'The Health.md source returned an invalid pagination cursor cycle.' });
    } else if (outcome === 'rejected') {
      assert.deepEqual(result, rejection);
    } else if (outcome === 'one page') {
      assert.deepEqual(result, { ...page, next_cursor: cursor });
    } else {
      assert.deepEqual(result, { schema: 'healthmd.mcp_query_pages', schema_version: 1,
        pages: [{ ...page, next_cursor: cursor }, { ...page, next_cursor: null }],
        receipt: { page_count: 2, item_count: page.items.length * 2, packet_fact_count: 0,
          traversal_complete: true, next_cursor: null, limit_reason: null } });
    }
  });
}

test('an admission that replaces the approved cursor is denied before the native page callback', async () => {
  const base = JSON.parse(fixture.arguments_utf8);
  base.request.page.cursor = 'approved';
  const requested = bytes(fixture.requested_query_json_utf8.replace('"page":{', '"page":{"cursor":"approved",'));
  const admitted = bytes(fixture.admitted_query_json_utf8.replace('"page":{', '"page":{"cursor":"crossed",'));
  async function* stream() {
    yield* input(frames(JSON.stringify(base)));
    await new Promise(setImmediate);
  }
  const ids = [];
  await assert.rejects(serveSyntheticLocalReadOnlyMetadataWithSourceRecords(
    Object.freeze({ ...marker, schemaVersion: 2, requestedQueryJsonUtf8: requested }), stream(),
    async line => { ids.push(JSON.parse(line).id); },
    async () => Object.freeze({
      schema:'healthmd.native_bound_source_records_query', schemaVersion:2, queryValidatedPage:assert.fail,
      invocation:Object.freeze({ schema:'healthmd.native_bound_query_invocation', schemaVersion:2,
        requestedQueryJsonUtf8:requested, admittedQueryJsonUtf8:admitted, detailLevel:'lossless' }),
    })), PrivateLocalDirectCapabilitiesScope);
  assert.deepEqual(ids, [1, 2, 3, 4]);
});

test('arbitrary peer text and crossed native rejections never become tool output', async () => {
  for (const change of [
    reply => ({ ...reply, responseJsonUtf8: bytes(JSON.stringify({ ...rejection, message: 'Synthetic peer detail' })) }),
    reply => ({ ...reply, admittedQueryJsonUtf8: reply.requestedQueryJsonUtf8 }),
  ]) {
    async function* stream() {
      yield* input();
      await new Promise(setImmediate);
    }
    const ids = [];
    await assert.rejects(serveSyntheticLocalReadOnlyMetadataWithSourceRecords(marker, stream(),
      async line => { ids.push(JSON.parse(line).id); }, async () => port(reply => change({
        ...reply, schema: 'healthmd.native_validated_query_rejection', responseJsonUtf8: bytes(JSON.stringify(rejection)),
      }))), PrivateLocalDirectCapabilitiesScope);
    assert.deepEqual(ids, [1, 2, 3, 4]);
  }
});

test('Apps negotiation presents the native page and uses the admitted query once per session', async () => {
  function request(id, method, params) {
    return JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
  }
  const [initialize, initialized, emptyQuery, hiddenPairing, hiddenExport, query] = frames();
  const parsed = JSON.parse(initialize);
  parsed.params.capabilities = { extensions: { 'io.modelcontextprotocol/ui': {
    mimeTypes: ['text/html;profile=mcp-app'],
  } } };
  const packets = [
    JSON.stringify(parsed) + '\n', initialized, emptyQuery, hiddenPairing, hiddenExport,
    request(6, 'tools/call', { name: 'healthmd_query',
      arguments: JSON.parse(fixture.arguments_utf8.replace('"max_items":100', '"max_items":2')) }),
    query, query, query.replace('"id":5', '"id":7'), request(8, 'ping', {}),
  ];
  let acquired = 0;
  const replies = [];
  const delivered = Promise.withResolvers();
  async function* stream() {
    yield* input(packets.slice(0, 7));
    await delivered.promise;
    yield* input(packets.slice(7));
  }
  await serveSyntheticLocalReadOnlyMetadataWithSourceRecords(marker, stream(), async line => {
    const row = JSON.parse(line);
    if (row.id === 6) assert.equal(acquired, 0);
    replies.push(row);
    if (row.id === 5) delivered.resolve();
  }, async () => {
    acquired++;
    return port(reply => reply);
  });
  assert.equal(acquired, 1);
  assert.deepEqual(replies.map(row => row.id), [1, 2, 3, 4, 6, 5, 5, 7, 8]);
  assert.deepEqual(replies.flatMap(row => row.error ? [row.error.message] : []), [
    'Invalid tool arguments', 'Unknown tool', 'Unknown tool', 'Invalid tool arguments',
    'Duplicate request identifier', 'Invalid tool arguments',
  ]);
  const result = replies.find(row => row.id === 5).result;
  assert.deepEqual(result.structuredContent, JSON.parse(fixture.response_json_utf8));
  assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
  assert.match(result.content[1].text, /unverified by this presenter/);
  assert.deepEqual(replies.at(-1).result, {});
});

test('the composition refuses missing read scope and suppresses a crossed native response', async () => {
  async function* unopened() { assert.fail('input opened'); }
  await assert.rejects(serveSyntheticLocalReadOnlyMetadataWithSourceRecords(
    Object.freeze({ ...marker, hasRead: false }), unopened(), assert.fail, assert.fail),
  PrivateLocalDirectCapabilitiesScope);

  const ids = [];
  async function* stream() {
    yield* input();
    // Let the accepted native callback settle before delivering EOF.
    await new Promise(setImmediate);
  }
  await assert.rejects(serveSyntheticLocalReadOnlyMetadataWithSourceRecords(marker, stream(),
    async line => { ids.push(JSON.parse(line).id); },
    async () => port(reply => ({ ...reply, admittedQueryJsonUtf8: reply.requestedQueryJsonUtf8 }))),
  PrivateLocalDirectCapabilitiesScope);
  assert.deepEqual(ids, [1, 2, 3, 4]);
});

for (const trigger of ['notification', 'EOF', 'aggregate notification', 'aggregate second page notification']) {
  test(`a pending source record read permits ping and drains its native owner after ${trigger}`, { timeout: 5000 }, async () => {
    const aggregate = trigger.startsWith('aggregate');
    const heldPage = trigger === 'aggregate second page notification' ? 2 : 1;
    const cursor = 'cancelled cursor';
    const page = (reply, next_cursor) => ({
      ...reply, responseJsonUtf8: bytes(JSON.stringify({ ...JSON.parse(fixture.response_json_utf8), next_cursor })),
    });
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const pong = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    const replies = [];
    let settled = false;
    let acquisitions = 0;
    const p = JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'ping' }) + '\n';
    const cancel = requestId => JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled',
      params: { requestId } }) + '\n';
    async function* stream() {
      yield* input(aggregate ? frames(JSON.stringify({ ...JSON.parse(fixture.arguments_utf8), all_pages: true })) : frames());
      await entered.promise;
      yield bytes(cancel('5'));
      yield bytes(p);
      await pong.promise;
      if (trigger !== 'EOF') {
        yield bytes(cancel(5));
        yield bytes(cancel(5));
        await cancelled.promise;
      }
    }
    const scope = aggregate ? Object.freeze({ ...marker, schemaVersion: 2 }) : marker;
    const running = serveSyntheticLocalReadOnlyMetadataWithSourceRecords(scope, stream(), async line => {
      const row = JSON.parse(line);
      replies.push(row);
      if (row.id === 6) pong.resolve();
      if (row.id === 5) cancelled.resolve(row.result);
    }, async () => {
      const currentPage = ++acquisitions;
      assert(currentPage <= heldPage);
      return port(async reply => {
        if (currentPage < heldPage) return page(reply, cursor);
        entered.resolve();
        await release.promise;
        settled = true;
        return aggregate ? page(reply, 'late cursor') : reply;
      }, currentPage === 2 ? cursor : undefined);
    });
    try {
      const result = await cancelled.promise;
      assert.equal(settled, false);
      assert.deepEqual(replies.map(row => row.id), [1, 2, 3, 4, 6, 5]);
      assert.equal(result.isError, true);
      assert.deepEqual(JSON.parse(result.content[0].text), {
        error: 'healthmd_request_cancelled', message: 'The transient health query waiter was cancelled.',
        operation_outcome: 'cancelled', status: 'cancelled',
      });
    } finally {
      release.resolve();
      await running;
    }
    assert.equal(settled, true);
    assert.equal(acquisitions, heldPage);
    assert.equal(replies.filter(row => row.id === 5).length, 1);
  });
}
