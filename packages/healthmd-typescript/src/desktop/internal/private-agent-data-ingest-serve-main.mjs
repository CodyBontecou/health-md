import { lstat } from 'node:fs/promises';
import { createServer, isIP } from 'node:net';
import { isAbsolute } from 'node:path';
import { serializeDesktopJson } from '../json.js';
import { classifyAgentDataIngestListener, prepareAgentDataIngestHttpStream } from '../../operations/agent-data-ingest-head.js';
import { resolveAgentDataDatabasePath } from './agent-data-filesystem.mjs';
import { ingestSocketReader } from './agent-data-ingest-socket.mjs';
import { ingestPreparedAgentDataSqliteGateway } from './agent-data-sqlite-ingest.js';
import { migrateAgentDataSqlite } from './agent-data-sqlite-schema.js';
import { identity, now, openOwnedDatabase, yieldToHost } from './private-agent-data-filesystem-cli.mjs';

const defaultBind = '127.0.0.1:8791';
const timeoutMs = 30_000;
const malformed = { code: 'bad_request', message: 'the ingestion request could not be parsed; v1 accepts HTTP/1.1 requests only' };
const reasons = new Map([[200, 'OK'], [400, 'Bad Request'], [403, 'Forbidden'], [404, 'Not Found'],
  [405, 'Method Not Allowed'], [413, 'Payload Too Large'], [415, 'Unsupported Media Type']]);
const startupFailures = {
  relative_database_path: 'the Agent Data database path must be absolute',
  non_loopback_bind: 'the ingestion gateway must bind to loopback; terminate TLS in a co-resident reverse proxy',
  unauthenticated_remote_policy: 'the unauthenticated ingestion gateway accepts only loopback Host and Origin values',
};
const listenerFailure = 'the ingestion gateway listener could not bind the requested address';
const storeFailures = new Set([
  'the Agent Data database could not be created',
  'the Agent Data database could not be initialized',
  'the file is not a usable SQLite database',
  'the file is not a Health.md Agent Data database',
  'the Agent Data database was created by a newer Health.md version',
]);

function argumentsForGateway([first, second, ...args]) {
  if (first !== 'data' || second !== 'ingest-serve') return;
  const options = { allowedHosts: [], allowedOrigins: [] };
  for (let i = 0; i < args.length; i++) {
    const at = args[i].indexOf('=');
    const flag = at < 0 ? args[i] : args[i].slice(0, at);
    const value = at < 0 ? args[++i] : args[i].slice(at + 1);
    if (!value || value.startsWith('--')) return;
    if (flag === '--allowed-host') options.allowedHosts.push(value);
    else if (flag === '--allowed-origin') options.allowedOrigins.push(value);
    else if (flag === '--database' && options.database === undefined) options.database = value;
    else if (flag === '--bind' && options.bind === undefined) options.bind = value;
    else return;
  }
  if (options.database === undefined) return;
  const address = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/u.exec(options.bind ?? defaultBind);
  if (!address) return;
  const host = address[1] ?? address[2];
  const ip = isIP(host);
  const port = Number(address[3]);
  if (ip === 0 || host.includes('%') || port > 65535) return;
  const bindHost = ip === 6 ? new URL(`http://[${host}]`).hostname.slice(1, -1) : host;
  return { database: options.database, port, policy: {
    databaseAbsolute: isAbsolute(options.database), bindHost,
    allowedHosts: options.allowedHosts, allowedOrigins: options.allowedOrigins,
  } };
}

function rejected(code) {
  return { outcome: 'rejected', rejection: { code }, schema: 'healthmd.agent_ingest_response', schema_version: 1 };
}

function reply(socket, status, value) {
  const body = value === undefined ? '' : serializeDesktopJson(value);
  const media = value === undefined ? '' : 'Content-Type: application/json\r\n';
  socket.end(`HTTP/1.1 ${status} ${reasons.get(status)}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n${media}\r\n${body}`);
}

async function commitUpload(path, expected, prepared) {
  let db;
  try {
    db = await openOwnedDatabase(path, expected);
    return await ingestPreparedAgentDataSqliteGateway(db, prepared.manifest,
      prepared.artifact, identity, now, yieldToHost);
  } catch {
    return rejected('transient');
  } finally {
    db?.close();
  }
}

async function accept(socket, policy, path, expected) {
  const reader = ingestSocketReader(socket);
  const prepared = await prepareAgentDataIngestHttpStream(reader, policy, bytes => Buffer.from(bytes).toString('utf8'), yieldToHost);
  switch (prepared.kind) {
    case 'forbidden': reply(socket, 403); break;
    case 'malformed': reply(socket, 400, malformed); break;
    case 'transport_error': reply(socket, prepared.status, prepared.body); break;
    case 'manifest_refusal': reply(socket, 200, rejected(prepared.code)); break;
    case 'upload': reply(socket, 200, await commitUpload(path, expected, prepared)); break;
    default: socket.destroy(); return;
  }
  // Drain surplus bytes after writing the FIN so they cannot reset the response.
  await reader.drain();
}

async function start(options) {
  const { policy, port } = options;
  const admission = classifyAgentDataIngestListener(policy);
  if (admission !== 'loopback_configuration') throw Error(startupFailures[admission]);
  let bound;
  try { bound = await resolveAgentDataDatabasePath(options.database); }
  catch { throw Error('the Agent Data database could not be created'); }
  const path = bound.database;
  const initial = await openOwnedDatabase(path, bound.existing);
  try { migrateAgentDataSqlite(initial, identity); }
  finally { initial.close(); }
  const expected = await lstat(path, { bigint: true });
  const server = createServer({ allowHalfOpen: true }, socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(timeoutMs, () => socket.destroy());
    void accept(socket, policy, path, expected).catch(() => socket.destroy());
  });
  // Each accepted request may retain one complete framed upload.
  server.maxConnections = 8;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, policy.bindHost, () => {
      server.off('error', reject);
      server.on('error', () => {
        process.stderr.write('healthmd: ' + listenerFailure + '\n');
        process.exitCode = 1;
        server.close();
      });
      resolve();
    });
  }).catch(() => { throw Error(listenerFailure); });
}

const options = argumentsForGateway(process.argv.slice(2));
if (process.permission === undefined || options === undefined) {
  process.stderr.write('Private Agent Data ingestion gateway unavailable.\n');
  process.exitCode = 2;
} else {
  try {
    await start(options);
  } catch (error) {
    const message = error?.message;
    const safe = message === listenerFailure || storeFailures.has(message) || Object.values(startupFailures).includes(message);
    process.stderr.write('healthmd: ' + (safe ? message : 'the ingestion gateway could not be started') + '\n');
    process.exitCode = 1;
  }
}
