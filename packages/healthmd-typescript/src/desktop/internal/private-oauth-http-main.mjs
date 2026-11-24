import { startPrivateOAuthHttpListener } from './oauth-http-listener.mjs';
import { oauthReadFrameLimit, openNativeOAuthReadBridge } from './oauth-native-read-bridge.mjs';
import { readPrivateJsonFrames } from './private-json-frames.mjs';

const textFields = ['bind', 'issuer', 'resource', 'jwksUri', 'ownerSubject'];
const lists = ['allowedHosts', 'allowedOrigins'];
const validString = value => typeof value === 'string' && value.length <= 2048;

async function serve() {
  if (process.permission === undefined || process.argv.length !== 2) throw Error();
  const frames = readPrivateJsonFrames(process.stdin, oauthReadFrameLimit);
  const send = line => new Promise((resolve, reject) => process.stdout.write(line, error => error ? reject(error) : resolve()));
  let initial = (await frames.next()).value;
  if (initial && initial.probe === 1 && Object.keys(initial).length === 1) {
    await send(JSON.stringify({ version: 1, loadedLibraries: process.report.getReport().sharedObjects }) + '\n');
    initial = (await frames.next()).value;
  }
  const compareQueries = initial?.queryResultComparison === true;
  if (!initial || initial.kind !== 'configure' || Object.keys(initial).length !== (compareQueries ? 9 : 8) ||
      !textFields.every(key => validString(initial[key])) ||
      !lists.every(key => Array.isArray(initial[key]) && initial[key].length <= 32 && initial[key].every(validString))) throw Error();
  const bridge = openNativeOAuthReadBridge(frames, send, { compareQueries });
  const listener = await startPrivateOAuthHttpListener(initial, bridge.readOnly);
  const signals = new AbortController();
  function shutDown() {
    signals.abort();
    void bridge.close().catch(() => {}).finally(() => process.stdin.destroy());
  }
  process.once('SIGTERM', shutDown);
  process.once('SIGINT', shutDown);
  try {
    await send(JSON.stringify({ kind: 'ready', port: listener.address.port,
      ...(compareQueries ? { queryResultComparison: true } : {}) }) + '\n');
    const clean = await bridge.done;
    if (!clean && !signals.signal.aborted) throw Error();
  } finally {
    await listener.close();
    process.off('SIGTERM', shutDown);
    process.off('SIGINT', shutDown);
  }
}

try { await serve(); }
catch {
  process.stdin.destroy();
  process.stderr.write('Private OAuth HTTP preview unavailable.\n');
  process.exitCode = 2;
}
