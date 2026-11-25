// Synthetic JVM integration adapter only. Not a product CLI, MCP endpoint or health-data service.
import { createDailyShadowControl } from '../../dist/operations/daily-shadow-control.js';
import { createV5CapturedShadowControl } from '../../dist/operations/android-v5-captured-shadow-control.js';
import { createV7BodyPreviewControl } from '../../dist/operations/android-v7-body-preview-control.js';
import { createV5RichCsvShadowControl, createV5RichJsonShadowControl, createV5RichPairShadowControl } from '../../dist/operations/android-v5-native-bound-shadow-control.js';
import { executeRegistryRequest } from '../../dist/domain/registry.js';
import { losslessJson } from '../../dist/encoding/json.js';
import { createShadowTestPorts } from './shadow-ports.mjs';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
const native = createShadowTestPorts();
const factories = new Map([
  ['v5-captured', createV5CapturedShadowControl],
  ['v5-rich-pair', createV5RichPairShadowControl],
  ['v5-rich-json', createV5RichJsonShadowControl],
  ['v5-rich-csv', createV5RichCsvShadowControl],
  ['v7-folder', createV7BodyPreviewControl],
]);
const control = (factories.get(process.argv[2]) ?? createDailyShadowControl)(native.ports);
const maximumLine = 111_616;
const invalid = JSON.stringify({ ok: false, error: { stage: 'host', code: 'host_sequence_invalid', message: 'shadow input sequence is invalid' } });
let setupHost;
async function observeSetup(sourceJSON, requestJSON) {
  setupHost ??= runInContext(await readFile(new URL(
    '../../build/shared-setup-host-conformance/shared-setup-candidate-host.js', import.meta.url,
  ), 'utf8'), createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } }));
  return setupHost.execute(sourceJSON, requestJSON, 'android');
}
async function write(text, maximum = 98_304) {
  if (Buffer.byteLength(text) > maximum) throw new Error('synthetic output bound');
  await new Promise((resolve, reject) => process.stdout.write(text + '\n', error => error ? reject(error) : resolve()));
}
async function frame(bytes) {
  const parsed = await losslessJson.parse(bytes, { maximumBytes: maximumLine, yieldToHost: () => native.ports.yieldToHost() });
  if (!parsed.ok || parsed.value.kind !== 'object') return undefined;
  const fields = new Map();
  for (const { key, value } of parsed.value.entries) {
    if (fields.has(key) || value.kind !== 'string') return undefined;
    fields.set(key, value.value);
  }
  const kind = fields.get('kind');
  const expected = kind === 'execute' ? ['kind', 'controlJSON', 'chunkBase64']
    : kind === 'registry' ? ['kind', 'requestJSON']
      : kind === 'sharedSetupCandidate' ? ['kind', 'sourceJSON', 'requestJSON']
        : kind === 'shutdown' ? ['kind'] : [];
  if (fields.size !== expected.length || expected.length === 0 || expected.some(key => !fields.has(key))) return undefined;
  return Object.fromEntries(fields);
}
let shutdown = false;
try {
  let pending = Buffer.alloc(0);
  for await (const incoming of process.stdin) {
    pending = Buffer.concat([pending, incoming]);
    if (pending.length > maximumLine) throw new Error('synthetic input bound');
    let newline;
    while ((newline = pending.indexOf(10)) !== -1) {
      const bytes = pending.subarray(0, newline); pending = pending.subarray(newline + 1);
      const request = await frame(bytes);
      if (!request) { await write(invalid); continue; }
      if (request.kind === 'shutdown') {
        await control.execute('{"version":1,"op":"disposeSession"}', '');
        await native.dispose(); await write('{"ok":true,"result":null}'); shutdown = true; break;
      }
      if (request.kind === 'registry') {
        await write(executeRegistryRequest(request.requestJSON), 2_097_152);
      } else if (request.kind === 'sharedSetupCandidate') {
        await write(await observeSetup(request.sourceJSON, request.requestJSON));
      } else {
        await write(await control.execute(request.controlJSON, request.chunkBase64));
      }
    }
    if (shutdown) break;
  }
  if (!shutdown && pending.length !== 0) throw new Error('synthetic truncated frame');
} catch {
  // Never echo rejected transport/body text or diagnostics onto either pipe.
  process.exitCode = 1;
} finally {
  try { await control.execute('{"version":1,"op":"disposeSession"}', ''); } catch {}
  await native.dispose();
}
