import { createHash, createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { exactScalars } from '../../encoding/numbers.js';

const malformedUrl = 'the object store URL must be an http:// or https:// endpoint';
const missingCredentials = 'the object store credentials are not configured; set HEALTHMD_OBJECT_STORE_ACCESS_KEY_ID and HEALTHMD_OBJECT_STORE_SECRET_ACCESS_KEY';
const maximumKeyBytes = 4096;
const maximumU64 = 18_446_744_073_709_551_615n;
const algorithm = 'AWS4-HMAC-SHA256';
const payloadHash = 'UNSIGNED-PAYLOAD';
const loopback = new Set(['127.0.0.1', 'localhost', '::1']);

function parseEndpoint(raw) {
  const scheme = /^(https?):\/\//u.exec(raw);
  if (!scheme) throw Error(malformedUrl);
  const rest = raw.slice(scheme[0].length);
  const end = rest.search(/[/?#]/u);
  const hostHeader = end < 0 ? rest : rest.slice(0, end);
  if (end >= 0 && rest.slice(end) !== '/') throw Error('the object store URL must be a bare endpoint without a path');
  const authority = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9_.-]+))(?::(\+?[0-9]+))?$/iu.exec(hostHeader);
  if (!authority || (authority[1] && isIP(authority[1]) !== 6)) throw Error(malformedUrl);
  const host = authority[1] ?? authority[2];
  const protocol = scheme[1];
  const port = Number(authority[3] ?? (protocol === 'http' ? 80 : 443));
  if (port > 65_535) throw Error(malformedUrl);
  if (protocol === 'http' && !loopback.has(host.toLowerCase())) {
    throw Error('the object store URL must use https for non-loopback hosts; http:// is accepted only for loopback endpoints');
  }
  return Object.freeze({ protocol, host, port, hostHeader });
}

function encoded(value, keepSlash = false) {
  const bytes = exactScalars.encodeUtf8(value);
  if (!bytes) throw Error('the object store request is invalid');
  let result = '';
  for (const byte of bytes) {
    const char = String.fromCharCode(byte);
    result += /[a-zA-Z0-9._~-]/u.test(char) || (keepSlash && char === '/')
      ? char : '%' + byte.toString(16).padStart(2, '0').toUpperCase();
  }
  return result;
}

function canonicalQuery(pairs) {
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  return pairs.map(([name, value]) => [encoded(name), encoded(value)])
    .sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1]))
    .map(([name, value]) => name + '=' + value).join('&');
}

function normalizePrefix(raw) {
  const prefix = raw.replace(/^\/+/u, '');
  const bytes = exactScalars.encodeUtf8(prefix);
  if (!bytes || bytes.length > maximumKeyBytes || /[?#\p{Cc}]/u.test(prefix)) {
    throw Error('the object store prefix is invalid');
  }
  return !prefix || prefix.endsWith('/') ? prefix : prefix + '/';
}

const hash = value => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();

function signature(key, method, path, query, headers, timestamp) {
  const names = headers.map(([name]) => name).join(';');
  const fields = headers.map(([name, value]) => name + ':' + value + '\n').join('');
  const digest = hash([method, path, query, fields, names, payloadHash].join('\n'));
  const date = timestamp.slice(0, 8);
  const scope = date + '/auto/s3/aws4_request';
  const message = [algorithm, timestamp, scope, digest].join('\n');
  let derived = hmac(key, date);
  for (const part of ['auto', 's3', 'aws4_request']) {
    const previous = derived;
    derived = hmac(previous, part);
    previous.fill(0);
  }
  const signed = hmac(derived, message).toString('hex');
  derived.fill(0);
  return { names, scope, signed };
}

function signedRange(first, last) {
  if (typeof first !== 'bigint' || typeof last !== 'bigint' || first < 0n || last < first || last > maximumU64) {
    throw Error('the object store byte range is invalid');
  }
  return `bytes=${first}-${last}`;
}

/** Owns one read-only bucket/prefix and signing key. No transport or ambient credentials. */
export function openAgentDataObjectRequestPlans(url, bucket, rawPrefix, { accessKeyId, secretAccessKey }) {
  const endpoint = parseEndpoint(url);
  const bucketBytes = exactScalars.encodeUtf8(bucket);
  if (!bucketBytes || bucketBytes.length === 0 || bucketBytes.length > 255 || /[/?# \p{Cc}]/u.test(bucket)) {
    throw Error('the object store bucket name is invalid');
  }
  const prefix = normalizePrefix(rawPrefix ?? '');
  if (!accessKeyId || !secretAccessKey) throw Error(missingCredentials);
  if (!/^[!-~]+$/u.test(accessKeyId) || /[,/]/u.test(accessKeyId)) throw Error('the object store credentials are invalid');
  const key = Buffer.from('AWS4' + secretAccessKey);
  const bucketPath = '/' + encoded(bucket);
  let closed = false;

  function signedRequest(method, path, query, range, timestamp) {
    if (closed || !/^[0-9]{8}T[0-9]{6}Z$/u.test(timestamp)) throw Error('the object store request is invalid');
    const headers = [['host', endpoint.hostHeader]];
    if (range !== undefined) headers.push(['range', range]);
    headers.push(['x-amz-content-sha256', payloadHash], ['x-amz-date', timestamp]);
    const { names, scope, signed } = signature(key, method, path, query, headers, timestamp);
    const target = query ? path + '?' + query : path;
    const wireHeaders = ['Host', endpoint.hostHeader];
    if (range !== undefined) wireHeaders.push('Range', range);
    wireHeaders.push('x-amz-content-sha256', payloadHash, 'x-amz-date', timestamp,
      'Authorization', `${algorithm} Credential=${accessKeyId}/${scope}, SignedHeaders=${names}, Signature=${signed}`,
      'Connection', 'close');
    return { method, target, headers: wireHeaders };
  }

  function objectPath(relativeKey) {
    const bytes = exactScalars.encodeUtf8(relativeKey);
    if (!bytes || bytes.length === 0 || bytes.length > maximumKeyBytes) throw Error('the object store key is invalid');
    // Object keys are opaque. Preserve literal slashes and dot segments without URL normalization.
    return bucketPath + '/' + encoded(prefix + relativeKey, true);
  }

  return Object.freeze({
    endpoint,
    prefix,
    binding: hash(`healthmd.agent-data.object-store-binding.v1\n${endpoint.hostHeader}\n${bucket}\n${prefix}`),
    list(timestamp, continuation) {
      const pairs = [['list-type', '2'], ['prefix', prefix]];
      if (continuation !== undefined) pairs.push(['continuation-token', continuation]);
      return signedRequest('GET', bucketPath, canonicalQuery(pairs), undefined, timestamp);
    },
    head(timestamp, relativeKey) {
      return signedRequest('HEAD', objectPath(relativeKey), '', undefined, timestamp);
    },
    get(timestamp, relativeKey, range) {
      const header = range === undefined ? undefined : signedRange(range.start, range.end);
      return signedRequest('GET', objectPath(relativeKey), '', header, timestamp);
    },
    close() { closed = true; key.fill(0); },
  });
}

/** Render the exact HTTP/1.1 request for byte-level comparison. */
function wire(plan) {
  const lines = [`${plan.method} ${plan.target} HTTP/1.1`];
  for (let at = 0; at < plan.headers.length; at += 2) {
    lines.push(plan.headers[at] + ': ' + plan.headers[at + 1]);
  }
  return Buffer.from([...lines, '', ''].join('\r\n'));
}

export function openAgentDataObjectRequests(...args) {
  const plans = openAgentDataObjectRequestPlans(...args);
  return Object.freeze({ endpoint: plans.endpoint, prefix: plans.prefix,
    list: (...values) => wire(plans.list(...values)),
    head: (...values) => wire(plans.head(...values)),
    get: (...values) => wire(plans.get(...values)),
    close: plans.close });
}
