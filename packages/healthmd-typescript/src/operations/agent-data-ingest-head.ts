import { prepareAgentDataIngestRequest } from './agent-data-ingest-transport.js';

const maximumLineBytes = 8_192;
const maximumHeaders = 100;
const whitespace = /^\p{White_Space}+|\p{White_Space}+$/gu;
const trim = (value: string) => value.replace(whitespace, '');
const asciiLower = (value: string) => value.replace(/[A-Z]/g, char => char.toLowerCase());

export interface AgentDataIngestListenerPolicy {
  /** Whether the native platform considers the configured database path absolute. */
  readonly databaseAbsolute: boolean;
  /** Canonical numeric IP from the native transport adapter, without brackets or port. */
  readonly bindHost: string;
  readonly allowedHosts: readonly string[];
  readonly allowedOrigins: readonly string[];
}

function loopback(host: string): boolean {
  if (host !== trim(host)) return false;
  if (asciiLower(host) === 'localhost') return true;
  if (/^127\.(?:0|[1-9][0-9]{0,2})\.(?:0|[1-9][0-9]{0,2})\.(?:0|[1-9][0-9]{0,2})$/u.test(host)) {
    return host.split('.').every(part => Number(part) <= 255);
  }
  // The optional final dotted-quad represents two IPv6 groups.
  const ipv6 = host.replace(/:0\.0\.0\.1$/u, ':0:1');
  // An IPv6 loopback spelling expands to seven zero groups followed by one.
  if (/^(?:0{1,4}:){7}0{0,3}1$/u.test(ipv6)) return true;
  const halves = ipv6.split('::');
  if (halves.length !== 2) return false;
  const [before, after] = halves as [string, string];
  if (!/^(?:0{1,4}:)*0{0,3}1$/u.test(after) || (before !== '' && !/^0{1,4}(?::0{1,4})*$/u.test(before))) {
    return false;
  }
  return (before === '' ? 0 : before.split(':').length) + after.split(':').length < 8;
}

function allowedHosts(policy: AgentDataIngestListenerPolicy): readonly string[] {
  if (policy.allowedHosts.length !== 0) return policy.allowedHosts;
  const defaults = ['localhost', '127.0.0.1', '[::1]'];
  return defaults.includes(policy.bindHost) ? defaults : [...defaults, policy.bindHost];
}

function authorityHost(authority: string): string {
  const value = trim(authority);
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end < 0 ? '' : value.slice(1, end);
  }
  const colon = value.lastIndexOf(':');
  return colon !== -1 && /^[0-9]+$/u.test(value.slice(colon + 1)) ? value.slice(0, colon) : value;
}

function authorityPort(authority: string): number | undefined {
  const value = trim(authority);
  const end = value.startsWith('[') ? value.indexOf(']') : undefined;
  const colon = end === undefined ? value.lastIndexOf(':') : end + 1;
  if (end === -1 || colon < 0 || value[colon] !== ':') return;
  const text = value.slice(colon + 1);
  if (/^\+?[0-9]+$/u.test(text) && Number(text) <= 65535) return Number(text);
}

function originHost(origin: string): string {
  const value = origin.replace(/^https?:\/\//u, '');
  const end = value.search(/[/:?]/u);
  return end < 0 ? value : value.slice(0, end);
}

/** Classify native startup policy before the host opens SQLite or binds. */
export function classifyAgentDataIngestListener(policy: AgentDataIngestListenerPolicy) {
  if (!policy.databaseAbsolute) return 'relative_database_path';
  if (!loopback(policy.bindHost)) return 'non_loopback_bind';
  if (!allowedHosts(policy).every(host => loopback(authorityHost(host))) ||
      !policy.allowedOrigins.every(origin => loopback(originHost(origin)))) return 'unauthenticated_remote_policy';
  return 'loopback_configuration';
}

type Headers = readonly (readonly [name: string, value: string])[];
type Head =
  | { readonly kind: 'closed' | 'malformed' }
  | { readonly kind: 'head'; readonly method: string; readonly path: string; readonly headers: Headers };

export interface AgentDataIngestHttpReader {
  /** Yield at most the line limit plus one terminal LF, or none on overflow/empty EOF. */
  readLine(limit: number): Promise<Uint8Array | undefined>;
  readBody(length: number): Promise<Uint8Array | undefined>;
}

async function parseHead(reader: AgentDataIngestHttpReader, decodeLossy: (bytes: Uint8Array) => string): Promise<Head> {
  async function line(): Promise<string | undefined> {
    const bytes = await reader.readLine(maximumLineBytes);
    if (bytes === undefined || bytes.length === 0) return;
    const terminated = bytes.at(-1) === 10;
    if (bytes.length - Number(terminated) > maximumLineBytes) return;
    return terminated ? decodeLossy(bytes.subarray(0, -1)).replace(/\r+$/u, '') : decodeLossy(bytes);
  }

  const request = await line();
  if (request === undefined) return { kind: 'closed' };
  const words = request.split(/[\t\n\f\r ]+/u).filter(Boolean);
  if (words.length !== 3 || words[2] !== 'HTTP/1.1') return { kind: 'malformed' };
  const headers: [string, string][] = [];
  for (;;) {
    const header = await line();
    if (header === undefined) return { kind: 'closed' };
    if (header === '') return { kind: 'head', method: words[0]!, path: words[1]!, headers };
    const colon = header.indexOf(':');
    if (headers.length === maximumHeaders || colon < 1) return { kind: 'malformed' };
    headers.push([asciiLower(trim(header.slice(0, colon))), trim(header.slice(colon + 1))]);
  }
}

function requestAllowed(headers: Headers, policy: AgentDataIngestListenerPolicy): boolean {
  const rawHost = headers.find(([name]) => name === 'host')?.[1];
  const host = rawHost === undefined ? '' : authorityHost(rawHost);
  if (rawHost === undefined || host === '') return false;
  const port = authorityPort(rawHost);
  if (!allowedHosts(policy).some(allowed => {
    const requiredPort = authorityPort(allowed);
    return asciiLower(authorityHost(allowed)) === asciiLower(host) && (requiredPort === undefined || requiredPort === port);
  })) return false;
  const origin = headers.find(([name]) => name === 'origin')?.[1];
  return origin === undefined || policy.allowedOrigins.includes(origin);
}

/** Evaluate one bounded HTTP request snapshot without listener or store authority. */
export async function prepareAgentDataIngestHttpRequest(
  bytes: Uint8Array, policy: AgentDataIngestListenerPolicy, decodeLossy: (bytes: Uint8Array) => string,
  yieldToHost: () => Promise<void>,
) {
  let offset = 0;
  return prepareAgentDataIngestHttpStream({
    async readLine(limit) {
      const bounded = bytes.subarray(offset, offset + limit + 1);
      const newline = bounded.indexOf(10);
      if (bounded.length === 0 || (newline < 0 && bounded.length > limit)) return;
      const length = newline < 0 ? bounded.length : newline + 1;
      offset += length;
      return bounded.subarray(0, length);
    },
    async readBody(length) {
      if (bytes.length - offset >= length) return bytes.subarray(offset, offset + length);
    },
  }, policy, decodeLossy, yieldToHost);
}

/** Read head and body incrementally while applying the same admission and framing policy. */
export async function prepareAgentDataIngestHttpStream(
  reader: AgentDataIngestHttpReader, policy: AgentDataIngestListenerPolicy,
  decodeLossy: (bytes: Uint8Array) => string, yieldToHost: () => Promise<void>,
) {
  const listener = classifyAgentDataIngestListener(policy);
  if (listener !== 'loopback_configuration') return { kind: 'listener_refusal', listener } as const;
  const head = await parseHead(reader, decodeLossy);
  if (head.kind !== 'head') return head;
  if (!requestAllowed(head.headers, policy)) return { kind: 'forbidden' } as const;
  return prepareAgentDataIngestRequest({ ...head, readBody: length => reader.readBody(length) }, yieldToHost);
}
