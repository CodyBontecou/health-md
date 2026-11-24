import { X509Certificate } from 'node:crypto';
import { request as requestHttp } from 'node:http';
import { request as requestHttps } from 'node:https';
import { isIP } from 'node:net';
import { checkServerIdentity, rootCertificates } from 'node:tls';
import { parseAgentDataStoredInstant } from '../../domain/agent-data-time.js';
import { exactScalars } from '../../encoding/numbers.js';
import { openAgentDataObjectRequestPlans } from './agent-data-object-requests.mjs';

const maxBodyBytes = 64 * 1_048_576;
const maxHeaderBytes = 65_536;
const maxListPages = 10_000;
const invalid = 'the object store response was invalid';
const transport = 'the object store endpoint could not be reached';
const tlsFailure = 'the object store TLS connection failed';
const denied = 'the object store rejected the request';
const missing = 'the object store object was not found';
const failures = new Set([invalid, transport, tlsFailure, denied, missing]);
const invalidCa = 'the object store CA certificate is not valid PEM';

function roots(extraCa) {
  if (extraCa === undefined) return rootCertificates;
  const text = typeof extraCa === 'string' ? extraCa : exactScalars.decodeUtf8(extraCa);
  const blocks = text?.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu) ?? [];
  const starts = text?.match(/-----BEGIN CERTIFICATE-----/gu) ?? [];
  if (!blocks.length || blocks.length !== starts.length) throw Error(invalidCa);
  try { return [...rootCertificates, ...blocks.map(block => new X509Certificate(block).toString())]; }
  catch { throw Error(invalidCa); }
}

function utcStamp() {
  return new Date().toISOString().replace(/[:-]|\.\d{3}/gu, '');
}

function strictU64(value) {
  if (typeof value !== 'string' || !/^\+?[0-9]+$/u.test(value)) return;
  return exactScalars.parseU64(value.replace(/^\+?0*/u, '') || '0');
}

function checkStatus(status, head) {
  if (status === 200 || (!head && status === 206)) return;
  if (status === 401 || status === 403) throw Error(denied);
  if (status === 404) throw Error(missing);
  throw Error(invalid);
}

const localAddresses = [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }];
function localLookup(_host, options, callback) {
  if (options.all) callback(null, localAddresses);
  else {
    const { address, family } = localAddresses.find(item => item.family === options.family) ?? localAddresses[1];
    callback(null, address, family);
  }
}

function exchange(endpoint, plan, ca, signal) {
  const secure = endpoint.protocol === 'https';
  const request = secure ? requestHttps : requestHttp;
  const options = {
    hostname: endpoint.host, port: endpoint.port, method: plan.method, path: plan.target, headers: plan.headers,
    // No redirect, shared agent, proxy lookup, or ambient TLS trust overrides.
    agent: false, maxHeaderSize: maxHeaderBytes, signal,
    ...(secure ? {
      ca, rejectUnauthorized: true, minVersion: 'TLSv1.2', ALPNProtocols: ['http/1.1'],
      servername: isIP(endpoint.host) ? '' : endpoint.host,
      checkServerIdentity: (_host, cert) => checkServerIdentity(endpoint.host, cert),
    } : endpoint.host.toLowerCase() === 'localhost' ? { lookup: localLookup } : {}),
  };
  return new Promise((resolve, reject) => {
    let connectTimer;
    let tcpConnected = false;
    let connected = false;
    const child = request(options, async response => {
      try {
        checkStatus(response.statusCode, plan.method === 'HEAD');
        const rawLength = response.headers['content-length'];
        const length = rawLength === undefined ? undefined : strictU64(rawLength);
        if (rawLength !== undefined && length === undefined) throw Error(invalid);
        if (plan.method === 'HEAD') {
          if (length === undefined) throw Error(invalid);
          response.resume();
          resolve(length);
          return;
        }
        if (length !== undefined && length > BigInt(maxBodyBytes)) throw Error(invalid);
        const chunks = [];
        let total = 0;
        for await (const chunk of response) {
          total += chunk.length;
          if (total > maxBodyBytes) throw Error(invalid);
          chunks.push(chunk);
        }
        if (!response.complete || (length !== undefined && length !== BigInt(total))) throw Error(invalid);
        resolve(Buffer.concat(chunks, total));
      } catch (error) {
        response.destroy();
        const message = [denied, missing].includes(error.message) ? error.message : invalid;
        reject(Error(message));
      }
    });
    child.once('socket', socket => {
      connectTimer = setTimeout(() => child.destroy(), 10_000);
      socket.once('connect', () => { tcpConnected = true; });
      socket.once(secure ? 'secureConnect' : 'connect', () => {
        connected = true;
        clearTimeout(connectTimer);
      });
    });
    const deadline = setTimeout(() => child.destroy(), 40_000);
    child.setTimeout(30_000, () => child.destroy());
    child.once('close', () => { clearTimeout(connectTimer); clearTimeout(deadline); });
    child.once('error', error => {
      const malformed = error.code?.startsWith('HPE_');
      reject(Error(malformed ? invalid : secure && tcpConnected && !connected ? tlsFailure : transport));
    });
    child.end();
  }).catch(error => {
    if (failures.has(error?.message)) throw error;
    throw Error(transport);
  });
}

function inner(text, tag) {
  const open = '<' + tag + '>';
  const from = text.indexOf(open);
  if (from < 0) return;
  const end = text.indexOf('</' + tag + '>', from + open.length);
  if (end >= 0) return text.slice(from + open.length, end);
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const xmlText = value => value.replace(/&([^;]*);/gu, (literal, name) =>
  Object.hasOwn(entities, name) ? entities[name] : literal);
const xmlTrim = value => value.replace(/^[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu, '');

function modified(value) {
  const instant = value === undefined ? undefined : parseAgentDataStoredInstant(xmlTrim(value));
  const nanos = instant ? instant.seconds * 1_000_000_000n + BigInt(instant.nanos) : 0n;
  return nanos < 0n || nanos > 9_223_372_036_854_775_807n ? 0n : nanos;
}

export function parseAgentDataObjectListPage(body) {
  const text = body.toString('utf8');
  const objects = [];
  const outside = [];
  let cursor = 0;
  for (;;) {
    const start = text.indexOf('<Contents>', cursor);
    if (start < 0) break;
    const end = text.indexOf('</Contents>', start);
    if (end < 0) throw Error(invalid);
    const contents = text.slice(start + 10, end);
    const key = inner(contents, 'Key');
    const rawSize = inner(contents, 'Size');
    const size = rawSize === undefined ? undefined : strictU64(xmlTrim(rawSize));
    if (key === undefined || size === undefined) throw Error(invalid);
    objects.push({ key: xmlText(key), size, modifiedNanos: modified(inner(contents, 'LastModified')) });
    outside.push(text.slice(cursor, start));
    cursor = end + 11;
  }
  outside.push(text.slice(cursor));
  const fields = outside.join('');
  const truncated = xmlTrim(inner(fields, 'IsTruncated') ?? '').toLowerCase() === 'true';
  const token = inner(fields, 'NextContinuationToken');
  if (truncated && token === undefined) throw Error(invalid);
  return { objects, truncated, continuation: token === undefined ? undefined : xmlText(xmlTrim(token)) };
}

/** Read-only egress to the configured endpoint. Owns active requests and the signing key. */
export function openAgentDataObjectTransport({ url, bucket, prefix, credentials, extraCa }) {
  return bindAgentDataObjectTransport(openAgentDataObjectRequestPlans(url, bucket, prefix, credentials), extraCa);
}

export function bindAgentDataObjectTransport(signer, extraCa) {
  let ca;
  try {
    if (signer.endpoint.protocol === 'https') ca = roots(extraCa);
  } catch (error) {
    signer.close();
    throw error;
  }
  const lifetime = new AbortController();
  const call = plan => exchange(signer.endpoint, plan, ca, lifetime.signal);
  return Object.freeze({
    prefix: signer.prefix,
    async *listPages() {
      let token;
      const seen = new Set();
      for (let at = 0; at < maxListPages; at++) {
        const page = parseAgentDataObjectListPage(await call(signer.list(utcStamp(), token)));
        if (page.truncated && seen.has(page.continuation)) throw Error(invalid);
        yield page.objects;
        if (!page.truncated) return;
        token = page.continuation;
        seen.add(token);
      }
      throw Error('the object store contains too many candidate objects');
    },
    head: key => call(signer.head(utcStamp(), key)),
    get: (key, range) => call(signer.get(utcStamp(), key, range)),
    close() { lifetime.abort(); signer.close(); },
  });
}
