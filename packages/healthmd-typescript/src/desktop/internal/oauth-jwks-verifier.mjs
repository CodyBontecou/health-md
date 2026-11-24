import { constants, createPublicKey, verify as verifySignature } from 'node:crypto';
import { get as getHttp } from 'node:http';
import { get as getHttps } from 'node:https';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import { compareStrings } from '../../encoding/utf8.js';

const maximumTokenBytes = 16 * 1024;
const maximumJwksBytes = 1024 * 1024;
const cacheTtl = 300_000;
const refreshInterval = 30_000;
const defaultAlgorithms = ['RS256', 'ES256', 'EdDSA'];
const rsa = (digest, padding, saltLength) => ({ digest, padding, saltLength, kty: 'RSA', parts: ['n', 'e'] });
const ec = (digest, crv) => ({ digest, kty: 'EC', crv, parts: ['x', 'y'], dsaEncoding: 'ieee-p1363' });
const pkcs = constants.RSA_PKCS1_PADDING;
const pss = constants.RSA_PKCS1_PSS_PADDING;
const algorithms = new Map(Object.entries({
  RS256: rsa('sha256', pkcs), RS384: rsa('sha384', pkcs), RS512: rsa('sha512', pkcs),
  PS256: rsa('sha256', pss, 32), PS384: rsa('sha384', pss, 48), PS512: rsa('sha512', pss, 64),
  ES256: ec('sha256', 'P-256'), ES384: ec('sha384', 'P-384'),
  EdDSA: { digest: null, kty: 'OKP', crv: 'Ed25519', parts: ['x'] },
}));
const knownJwkAlgorithms = new Set([...algorithms.keys(), 'HS256', 'HS384', 'HS512', 'RSA1_5', 'RSA-OAEP', 'RSA-OAEP-256']);
const jwkShapes = new Map([
  ['RSA', ['n', 'e']], ['EC', ['crv', 'x', 'y']], ['OKP', ['crv', 'x']], ['oct', ['k']],
]);
const curveNames = new Set(['P-256', 'P-384', 'P-521', 'Ed25519']);
const invalid = Object.freeze({ kind: 'invalid' });
const unavailable = Object.freeze({ kind: 'unavailable' });
const string = value => value?.kind === 'string' ? value.value : undefined;
const strings = value => value?.kind === 'array' && value.items.every(item => item.kind === 'string')
  ? value.items.map(item => item.value) : undefined;
const optional = value => value === undefined || value.kind === 'null';
const oneOf = (value, expected) => string(value) === expected || strings(value)?.includes(expected) === true;

export function secureOAuthUrl(text) {
  let url;
  try { url = new URL(text); }
  catch { throw new TypeError('Invalid OAuth URL.'); }
  if (url.username || url.password || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
    throw new TypeError('Invalid OAuth URL.');
  }
  return url;
}

function base64url(segment) {
  if (typeof segment !== 'string' || !/^[\w-]+$/u.test(segment)) throw Error();
  const decoded = Buffer.from(segment, 'base64url');
  if (decoded.toString('base64url') !== segment) throw Error();
  return decoded;
}

async function readJson(bytes, limit) {
  const parsed = await losslessJson.parse(bytes, { maximumBytes: limit, yieldToHost });
  if (!parsed.ok) throw Error();
  return parsed.value;
}

function fields(value) {
  if (value.kind !== 'object') throw Error();
  const entries = new Map();
  for (const { key, value: member } of value.entries) {
    if (entries.has(key)) throw Error();
    entries.set(key, member);
  }
  return entries;
}

function readJwks(endpoint) {
  return new Promise((resolve, reject) => {
    const get = endpoint.protocol === 'https:' ? getHttps : getHttp;
    const request = get(endpoint, { agent: false, signal: AbortSignal.timeout(5000), rejectUnauthorized: true }, async response => {
      try {
        if (response.statusCode < 200 || response.statusCode >= 300 ||
            Number(response.headers['content-length']) > maximumJwksBytes) throw Error();
        const chunks = [];
        let total = 0;
        for await (const chunk of response) {
          total += chunk.length;
          if (total > maximumJwksBytes) throw Error();
          chunks.push(chunk);
        }
        if (!response.complete) throw Error();
        resolve(await readJson(Buffer.concat(chunks, total), maximumJwksBytes));
      } catch {
        response.destroy();
        reject(Error());
      }
    });
    request.once('error', reject);
  });
}

async function loadKeys(endpoint) {
  const keys = fields(await readJwks(endpoint)).get('keys');
  if (keys?.kind !== 'array' || !keys.items.length || keys.items.length > 128) throw Error();
  const result = new Map();
  for (const item of keys.items) {
    const key = fields(item);
    const id = string(key.get('kid'));
    const kty = string(key.get('kty'));
    const shape = jwkShapes.get(kty);
    const valid = shape?.every(name => string(key.get(name)) !== undefined);
    const curve = string(key.get('crv'));
    const alg = key.get('alg'), use = key.get('use'), ops = key.get('key_ops');
    if (!id || result.has(id) || !valid || (shape.includes('crv') && !curveNames.has(curve)) ||
        (!optional(alg) && !knownJwkAlgorithms.has(string(alg))) ||
        (!optional(use) && string(use) === undefined) || (!optional(ops) && strings(ops) === undefined)) throw Error();
    result.set(id, key);
  }
  return result;
}

function signatureMatches(jwk, algorithm, signed, signature) {
  const { kty, crv, parts, digest, padding, saltLength, dsaEncoding } = algorithms.get(algorithm);
  const alg = jwk.get('alg');
  const operations = jwk.get('key_ops');
  if (string(jwk.get('kty')) !== kty || (crv && string(jwk.get('crv')) !== crv) ||
      (!optional(alg) && string(alg) !== algorithm) || string(jwk.get('use')) === 'enc' ||
      (!optional(operations) && !strings(operations).includes('verify'))) return false;
  const material = { kty, ...(crv ? { crv } : {}) };
  for (const part of parts) {
    const value = string(jwk.get(part));
    const decoded = base64url(value);
    if (crv && decoded.length !== (crv === 'P-384' ? 48 : 32)) return false;
    material[part] = value;
  }
  const key = createPublicKey({ key: material, format: 'jwk' });
  // The incumbent RSA verifier requires a 2048–8192-bit public key.
  if (kty === 'RSA' && (key.asymmetricKeyDetails.modulusLength < 2048 || key.asymmetricKeyDetails.modulusLength > 8192)) return false;
  const options = kty === 'RSA' ? { key, padding, ...(saltLength === undefined ? {} : { saltLength }) } :
    kty === 'EC' ? { key, dsaEncoding } : key;
  return verifySignature(digest, Buffer.from(signed, 'ascii'), options, signature);
}

function numericDate(value) {
  if (value?.kind !== 'number') return;
  const number = exactScalars.parseSerdeNumber(value.lexeme);
  if (number?.representation === 'unsigned_integer') return BigInt(number.decimal);
  if (number?.representation !== 'binary64') return;
  const float = exactScalars.binary64FromBits(number.bits);
  if (float >= 0 && float < 2 ** 64) return BigInt(Math.round(float));
}

function principalFromClaims(claims, issuer, audience, tenantClaim, now) {
  const subject = string(claims.get('sub'));
  const tenant = tenantClaim === undefined ? null : string(claims.get(tenantClaim));
  const exp = numericDate(claims.get('exp')), nbf = numericDate(claims.get('nbf'));
  if (!subject || tenant === '' || tenant === undefined || !oneOf(claims.get('iss'), issuer) ||
      !oneOf(claims.get('aud'), audience) || exp === undefined || exp + 30n < now ||
      (nbf !== undefined && nbf > now + 30n)) return invalid;
  const scopes = new Set();
  for (const name of ['scope', 'scp']) {
    const claim = claims.get(name);
    if (claim === undefined) continue;
    const text = string(claim);
    const values = text === undefined ? (name === 'scp' ? strings(claim) : undefined) :
      text.split(/[\t\n\f\r ]+/u).filter(Boolean);
    if (!values || values.some(scope => scope === '')) return invalid;
    for (const scope of values) scopes.add(scope);
  }
  return { kind: 'verified', principal: { subject, tenant, issuer, audience, scopes: [...scopes].sort(compareStrings) } };
}

/** Bind verification and refresh to one configured endpoint. A token cannot nominate a key server. */
export function openOAuthJwtVerifier(config, clock = {
  wallSeconds: () => Math.floor(Date.now() / 1000), monotonicMilliseconds: () => performance.now(),
}) {
  const issuer = secureOAuthUrl(config.issuer).href;
  const audience = secureOAuthUrl(config.resource).href;
  const endpoint = secureOAuthUrl(config.jwksUri);
  const { tenantClaim } = config;
  const allowed = new Set(config.algorithms ?? defaultAlgorithms);
  if (!allowed.size || [...allowed].some(name => !algorithms.has(name))) throw new TypeError('Invalid OAuth algorithms.');
  let cache, attempt, refreshing;
  let failed = false;

  async function key(id) {
    if (refreshing) await refreshing;
    const now = clock.monotonicMilliseconds();
    const cached = cache?.keys.get(id);
    if (cached && now - cache.at <= cacheTtl) return cached;
    if (cache && !cached && now - cache.at < refreshInterval) return invalid;
    if (attempt !== undefined && now - attempt < refreshInterval) return failed || cached ? unavailable : invalid;
    attempt = now;
    refreshing = loadKeys(endpoint).then(keys => {
      cache = { at: clock.monotonicMilliseconds(), keys };
      failed = false;
    }, () => { failed = true; }).finally(() => { refreshing = undefined; });
    await refreshing;
    return failed ? unavailable : cache.keys.get(id) ?? invalid;
  }

  return async token => {
    if (typeof token !== 'string' || Buffer.byteLength(token) > maximumTokenBytes) return invalid;
    const parts = token.split('.');
    if (parts.length !== 3) return invalid;
    const [encodedHeader, encodedClaims, encodedSignature] = parts;
    try {
      const header = fields(await readJson(base64url(encodedHeader), maximumTokenBytes));
      const algorithm = string(header.get('alg')), id = string(header.get('kid'));
      if (!id || !allowed.has(algorithm)) return invalid;
      const jwk = await key(id);
      if (jwk === invalid || jwk === unavailable) return jwk;
      if (!signatureMatches(jwk, algorithm, encodedHeader + '.' + encodedClaims, base64url(encodedSignature))) return invalid;
      const claims = fields(await readJson(base64url(encodedClaims), maximumTokenBytes));
      return principalFromClaims(claims, issuer, audience, tenantClaim, BigInt(clock.wallSeconds()));
    } catch {
      return invalid;
    }
  };
}
