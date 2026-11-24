import assert from 'node:assert/strict';
import { constants, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { openOAuthRequestAuthorization } from '../dist/desktop/internal/oauth-request-authorization.js';
import { openOAuthJwtVerifier } from '../dist/desktop/internal/oauth-jwks-verifier.mjs';

const wall = 1_800_000_000;
const issuer = 'https://issuer.example.test/';
const resource = 'https://service.example.test/mcp';
const invalid = { kind: 'invalid' };
const unavailable = { kind: 'unavailable' };

function signingKey(alg, kid, type, options, hash) {
  const { privateKey, publicKey } = generateKeyPairSync(type, options);
  const jwk = { ...publicKey.export({ format: 'jwk' }), alg, kid, use: 'sig', key_ops: ['verify'] };
  const encode = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
  const key = type === 'ec' ? { key: privateKey, dsaEncoding: 'ieee-p1363' } :
    alg.startsWith('PS') ? { key: privateKey, padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST } : privateKey;
  return { jwk, token(payload = {}, header = {}) {
    const claims = typeof payload === 'string' ? payload : { iss: issuer, aud: resource, sub: 'fixture-owner',
      exp: wall + 90, ...payload };
    const jose = typeof header === 'string' ? header : { alg, kid, ...header };
    const signed = encode(jose) + '.' + encode(claims);
    return signed + '.' + sign(hash, Buffer.from(signed), key).toString('base64url');
  } };
}

const ed = signingKey('EdDSA', 'fixture-ed', 'ed25519', {}, null);
const rotated = signingKey('EdDSA', 'fixture-rotated', 'ed25519', {}, null);

async function serverFixture(t, initial = [ed.jwk]) {
  let keys = initial, mode = 'normal', requests = 0, redirects = 0, now = 0;
  const socket = createServer((request, response) => {
    if (request.url === '/redirect-target') { redirects++; response.end('{}'); return; }
    if (request.method !== 'GET' || request.url !== '/synthetic/jwks') { response.writeHead(404).end(); return; }
    requests++;
    if (mode === 'down') { response.writeHead(503).end(); return; }
    if (mode === 'redirect') { response.writeHead(302, { location: '/redirect-target' }).end(); return; }
    if (mode === 'declared-large') { response.writeHead(200, { 'content-length': 1048577 }).end(); return; }
    if (mode === 'chunked-large') {
      response.writeHead(200);
      response.write(' '.repeat(1048576));
      response.end(' ');
      return;
    }
    response.end(JSON.stringify({ keys }));
  });
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  t.after(() => new Promise(resolve => { socket.close(resolve); socket.closeAllConnections(); }));
  const jwksUri = `http://127.0.0.1:${socket.address().port}/synthetic/jwks`;
  return { jwksUri, make: config => openOAuthJwtVerifier({ issuer, resource, jwksUri, ...config }, {
      wallSeconds: () => wall, monotonicMilliseconds: () => now,
    }),
    setKeys(next) { keys = next; }, mode(value) { mode = value; }, advance(ms) { now += ms; },
    reads: () => requests, redirects: () => redirects,
  };
}

test('pinned verifier validates the three default algorithms, normalized scopes and the current principal', async t => {
  const rsa = signingKey('RS256', 'fixture-rsa', 'rsa', { modulusLength: 2048 }, 'sha256');
  const ec = signingKey('ES256', 'fixture-ec', 'ec', { namedCurve: 'prime256v1' }, 'sha256');
  const fixture = await serverFixture(t, [rsa.jwk, ec.jwk, ed.jwk]);
  const verify = fixture.make({ tenantClaim: 'tenant' });
  const scopes = ['alpha', 'read', 'write'];
  for (const key of [rsa, ec, ed]) {
    const token = key.token({ tenant: 'fixture-tenant', scope: 'read\twrite', scp: ['read', 'alpha'],
      iss: ['https://other.example.test/', issuer], aud: ['https://other.example.test/', resource] });
    assert.deepEqual(await verify(token), { kind: 'verified',
      principal: { subject: 'fixture-owner', tenant: 'fixture-tenant', issuer, audience: resource, scopes } });
  }
  assert.equal(fixture.reads(), 1);
  const authorize = openOAuthRequestAuthorization({
    configuration: { resource, resourceMetadataUrl: 'https://service.example.test/.well-known/oauth-protected-resource/mcp',
      authorizationServers: [issuer], scopesSupported: scopes, requiredScopes: ['read'] },
    ownerSubject: 'fixture-owner', admitsHostAndOrigin: host => host === 'service.example.test',
    verify, monotonicMilliseconds: () => 0,
  });
  const reply = async (subject) => authorize({ method: 'POST', headers: { host: 'service.example.test',
      authorization: 'Bearer ' + ec.token({ tenant: 'fixture-tenant', scope: 'read', sub: subject }) } },
    async principal => ({ status: 200, body: principal.tenant, headers: {} }));
  assert.deepEqual(await reply('fixture-owner'), { status: 200, body: 'fixture-tenant', headers: { 'cache-control': 'no-store' } });
  assert.equal((await reply('other-owner')).status, 403);
});

test('signature, issuer, audience, time bounds and claim shape refuse invalid tokens', async t => {
  const fixture = await serverFixture(t);
  const verify = fixture.make();
  for (const signed of [
    rotated.token({}, { kid: ed.jwk.kid }), ed.token({ iss: 'https://outside.example.test/' }),
    ed.token({ aud: ['https://outside.example.test/'] }), ed.token({ sub: '' }), ed.token({ exp: wall - 31 }),
    ed.token({ nbf: wall + 31 }), ed.token({ exp: '1800001000' }), ed.token({ scope: [] }),
    ed.token({ scp: ['', 'read'] }), ed.token({ scp: [1] }),
    ed.token({}).replace(/\.[^.]+$/u, '.AAA!'), ed.token({}, '{"alg":"EdDSA","alg":"EdDSA","kid":"fixture-ed"}'),
    ed.token(`{"iss":"${issuer}","aud":"${resource}","sub":"owner","exp":${wall},"exp":${wall + 900}}`),
  ]) assert.deepEqual(await verify(signed), invalid);
  assert.equal((await verify(ed.token({ exp: wall - 30, nbf: wall + 30 }))).kind, 'verified');
  assert.equal((await verify(ed.token({ exp: wall - 30.4, scp: 'read write' }))).kind, 'verified');
  assert.equal((await verify(ed.token({ exp: 'invalid' }))).kind, 'invalid');
  assert.equal((await fixture.make({ tenantClaim: 'absent' })(ed.token())).kind, 'invalid');
});

test('additional asymmetric algorithms require explicit configuration', async t => {
  const es384 = signingKey('ES384', 'fixture-ec384', 'ec', { namedCurve: 'secp384r1' }, 'sha384');
  const ps256 = signingKey('PS256', 'fixture-ps256', 'rsa', { modulusLength: 2048 }, 'sha256');
  const fixture = await serverFixture(t, [es384.jwk, ps256.jwk]);
  const defaults = fixture.make();
  assert.deepEqual(await defaults(es384.token()), invalid);
  assert.deepEqual(await defaults(ps256.token()), invalid);
  assert.equal(fixture.reads(), 0);
  const configured = fixture.make({ algorithms: ['ES384', 'PS256'] });
  assert.equal((await configured(es384.token())).kind, 'verified');
  assert.equal((await configured(ps256.token())).kind, 'verified');
});

test('refuses unsupported algorithms, ignores key nominations and constrains verifier URLs', async t => {
  const fixture = await serverFixture(t);
  const verify = fixture.make();
  for (const token of [null, 'a'.repeat(16385), ed.token({}, { alg: 'HS256' }),
    ed.token({}, { alg: 'none' }), ed.token({}, { kid: '' }), 'one.part']) assert.deepEqual(await verify(token), invalid);
  assert.equal(fixture.reads(), 0);
  assert.equal((await verify(ed.token({}, { jku: fixture.jwksUri + '/foreign', jwk: rotated.jwk }))).kind, 'verified');
  assert.equal(fixture.reads(), 1);
  assert.throws(() => fixture.make({ algorithms: ['HS256'] }), /Invalid OAuth algorithms/u);
  assert.throws(() => fixture.make({ algorithms: [] }), /Invalid OAuth algorithms/u);
  assert.throws(() => fixture.make({ jwksUri: 'http://public.example.test/jwks' }), /Invalid OAuth URL/u);
  assert.throws(() => fixture.make({ jwksUri: 'https://username:password@public.example.test/jwks' }), /Invalid OAuth URL/u);
});

test('rotation coalesces, throttles failures and never serves stale keys', async t => {
  const fixture = await serverFixture(t);
  const verify = fixture.make();
  assert.equal((await verify(ed.token())).kind, 'verified');
  assert.deepEqual(await verify(rotated.token()), invalid);
  assert.equal(fixture.reads(), 1);
  fixture.advance(30_000);
  fixture.setKeys([rotated.jwk]);
  const next = await Promise.all(Array.from({ length: 16 }, () => verify(rotated.token())));
  assert.ok(next.every(result => result.kind === 'verified'));
  assert.equal(fixture.reads(), 2);
  assert.deepEqual(await verify(ed.token()), invalid);
  fixture.advance(300_000);
  assert.equal((await verify(rotated.token())).kind, 'verified');
  fixture.advance(1);
  fixture.mode('down');
  assert.deepEqual(await verify(rotated.token()), unavailable);
  assert.deepEqual(await verify(rotated.token()), unavailable);
  assert.equal(fixture.reads(), 3);
  fixture.advance(30_000);
  fixture.mode('normal');
  assert.equal((await verify(rotated.token())).kind, 'verified');
  assert.equal(fixture.reads(), 4);
});

test('JWKS rejects redirects, oversize, and malformed sets while checking key usage and identity', async t => {
  const fixture = await serverFixture(t);
  for (const mode of ['redirect', 'declared-large', 'chunked-large']) {
    fixture.mode(mode);
    assert.deepEqual(await fixture.make()(ed.token()), unavailable);
  }
  assert.equal(fixture.redirects(), 0);
  fixture.mode('normal');
  for (const keys of [[], [ed.jwk, ed.jwk], [{ ...ed.jwk, kid: '' }], Array.from({ length: 129 }, (_, kid) =>
    ({ ...ed.jwk, kid: String(kid) }))]) {
    fixture.setKeys(keys);
    assert.deepEqual(await fixture.make()(ed.token()), unavailable);
  }
  for (const changes of [{ use: 'enc' }, { key_ops: ['sign'] }, { alg: 'RS256' }, { x: 'AAAA' },
    { kty: 'oct', k: 'AAAA' }, { crv: 'P-256' }]) {
    fixture.setKeys([{ ...ed.jwk, ...changes }]);
    assert.deepEqual(await fixture.make()(ed.token()), invalid);
  }
});
