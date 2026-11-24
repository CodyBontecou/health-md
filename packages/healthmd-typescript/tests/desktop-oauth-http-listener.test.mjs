import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { startPrivateOAuthHttpListener } from '../dist/desktop/internal/oauth-http-listener.mjs';

const host = 'mcp.example.test';
const origin = 'https://browser.example.test';
const issuer = 'https://issuer.example.test/';
const resource = `https://${host}/mcp`;
const owner = 'synthetic-owner';
const protocol = '2025-11-25';
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'EdDSA' };
const encode = input => Buffer.from(JSON.stringify(input)).toString('base64url');
function token(claims = {}) {
  const payload = encode({ iss: issuer, aud: resource, sub: owner, exp: Math.floor(Date.now() / 1000) + 120,
    scope: 'healthmd:read', ...claims });
  const message = encode({ alg: 'EdDSA', kid: 'test' }) + '.' + payload;
  return message + '.' + sign(null, Buffer.from(message), privateKey).toString('base64url');
}
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
const init = (id = 1, capabilities = {}) => rpc(id, 'initialize', { protocolVersion: protocol, capabilities });
const astText = value => ({ kind: 'string', value });

async function fixture(t, readOnly) {
  let fetches = 0;
  const jwks = createServer((_req, res) => { fetches++; res.end(JSON.stringify({ keys: [jwk] })); });
  await once(jwks.listen(0, '127.0.0.1'), 'listening');
  t.after(() => new Promise(resolve => { jwks.close(resolve); jwks.closeAllConnections(); }));
  const config = { bind: '127.0.0.1:0', allowedHosts: [host], allowedOrigins: [origin], ownerSubject: owner,
    resource, issuer, jwksUri: `http://127.0.0.1:${jwks.address().port}/jwks` };
  const listener = await startPrivateOAuthHttpListener(config, readOnly);
  t.after(() => listener.close());
  function send({ body, method = 'POST', path = '/mcp', headers = {}, session, bearer = token() } = {}) {
    const wire = body === undefined ? undefined : JSON.stringify(body);
    const fields = { host, origin, accept: 'application/json, text/event-stream', 'content-type': 'application/json',
      ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
      ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': protocol } : {}), ...headers };
    return new Promise((resolve, reject) => {
      const child = request({ host: '127.0.0.1', port: listener.address.port, method, path, headers: fields,
        signal: AbortSignal.timeout(5000), agent: false }, async response => {
        try { const chunks = []; for await (const chunk of response) chunks.push(chunk);
          resolve({ status: response.statusCode, session: response.headers['mcp-session-id'],
            headers: response.headers, body: Buffer.concat(chunks).toString() });
        } catch (error) { reject(error); }
      });
      child.once('error', reject);
      child.end(wire);
    });
  }
  return { config, send, fetches: () => fetches };
}

test('OAuth listener enforces loopback startup and verifies before protected dispatch', async t => {
  const f = await fixture(t, () => assert.fail('unverified request reached backend'));
  const { config, send } = f;
  await assert.rejects(startPrivateOAuthHttpListener({ ...config, bind: '0.0.0.0:0' }, () => {}), /bind to loopback/u);
  await assert.rejects(startPrivateOAuthHttpListener({ ...config, allowedHosts: [] }, () => {}), /Host allowlist/u);
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const metadata = await send({ method: 'GET', path, bearer: null });
    assert.equal(metadata.status, 200);
    assert.equal(metadata.headers['access-control-allow-origin'], '*');
    assert.deepEqual(JSON.parse(metadata.body).scopes_supported, ['healthmd:read']);
  }
  assert.equal((await send({ bearer: null, body: init() })).status, 401);
  assert.equal((await send({ headers: { host: 'unapproved.example.test' }, body: init() })).status, 403);
  assert.equal((await send({ method: 'OPTIONS', bearer: null, headers: { 'access-control-request-method': 'POST' } })).status, 204);
  assert.equal(f.fetches(), 0);
  assert.equal((await send({ bearer: token({ scope: '' }), body: init() })).status, 403);
  assert.equal((await send({ bearer: token({ sub: 'foreign-subject' }), body: init() })).status, 403);
  assert.equal(f.fetches(), 1);
  const invalid = await send({ headers: { 'mcp-protocol-version': 'future' }, body: init() });
  assert.equal(invalid.status, 400);
  assert.deepEqual(JSON.parse(invalid.body).error.data.supported, ['2025-06-18', '2025-11-25']);
});

test('OAuth session exposes the remote catalog and only passes verified read-only operations', async t => {
  const calls = [];
  const f = await fixture(t, request => {
    calls.push(request);
    return { kind: 'result', value: astText('fixture-readiness') };
  });
  const app = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };
  const initialized = await f.send({ body: init(1, app) });
  assert.equal(initialized.status, 200);
  const session = initialized.session;
  assert.ok(session);
  async function call(id, method, params, fields = {}) {
    return f.send({ session, body: rpc(id, method, params), ...fields });
  }
  const listed = JSON.parse((await call(2, 'tools/list')).body).result.tools;
  assert.equal(listed.length, 13);
  assert.ok(listed.every(tool => !/pairing|export|artifact/u.test(tool.name)));
  const resources = JSON.parse((await call(3, 'resources/list')).body).result.resources;
  assert.deepEqual(resources.map(entry => entry.uri), ['ui://healthmd/query-visualization-v1']);
  const unavailable = await call(4, 'resources/read', { uri: 'ui://healthmd/pairing-qr-v1' });
  assert.equal(JSON.parse(unavailable.body).error.code, -32601);
  const forbidden = await call(5, 'tools/call', { name: 'healthmd_export_files' }, { bearer: token({ scope: 'healthmd:read healthmd:export' }) });
  assert.equal(JSON.parse(forbidden.body).error.message, 'Unknown tool');
  assert.equal((await call(6, 'tools/call', { name: 'healthmd_status' }, { bearer: token({ scope: 'healthmd:export' }) })).status, 403);
  assert.equal((await call(7, 'tools/call', { name: 'healthmd_status', arguments: { unexpected: true } })).status, 200);
  assert.equal(calls.length, 0);
  assert.equal(JSON.parse((await call(8, 'tools/call', { name: 'healthmd_status' })).body).result, 'fixture-readiness');
  assert.deepEqual(calls[0].caller.scopes, ['healthmd:read']);
  assert.equal(calls[0].sessionId, session);
  assert.equal(calls[0].caller.subject, owner);
  assert.equal(Object.hasOwn(calls[0], 'headers'), false);
  assert.equal((await f.send({ session, method: 'DELETE' })).status, 200);
  assert.equal((await call(9, 'ping')).status, 403);
});

test('a signed OAuth cancellation replies while its read-only port drains', async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await fixture(t, async ({ cancel }) => {
    started.resolve(cancel);
    await release.promise;
    return { kind: 'result', value: astText('late fixture value') };
  });
  const { session } = await f.send({ body: init() });
  const body = rpc(2, 'tools/call', { name: 'healthmd_status' });
  const held = f.send({ session, body });
  try {
    const cancel = await Promise.race([started.promise, held.then(() => assert.fail('port did not block'))]);
    const notify = rpc(undefined, 'notifications/cancelled', { requestId: 2 });
    assert.equal((await f.send({ session, body: notify, bearer: token({ sub: 'wrong-subject' }) })).status, 403);
    assert.equal(cancel.requested, false);
    assert.equal((await f.send({ session, body: notify })).status, 202);
    const response = JSON.parse((await held).body);
    assert.equal(JSON.parse(response.result.content[0].text).error, 'healthmd_request_cancelled');
    assert.equal(cancel.requested, true);
    assert.equal(JSON.parse((await f.send({ session, body })).body).error.message, 'Request limit exceeded');
    assert.equal((await f.send({ session, method: 'DELETE' })).status, 200);
  } finally {
    release.resolve();
  }
});
