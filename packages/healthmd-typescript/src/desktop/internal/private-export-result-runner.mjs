import { readPrivateJsonFrames } from './private-json-frames.mjs';
import { replayExportResult } from './export-result-replay.mjs';

async function run() {
  if (process.argv.length !== 2 || process.permission === undefined) throw Error('native permission boundary required');
  const lines = readPrivateJsonFrames(process.stdin, 4 * Math.ceil(2 * 1024 * 1024 / 3) + 4096);
  const receive = async () => {
    const { done, value } = await lines.next();
    if (done || !value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid native frame');
    return value;
  };
  const send = value => new Promise((resolve, reject) => {
    process.stdout.write(JSON.stringify(value) + '\n', error => error ? reject(error) : resolve());
  });
  try {
    const probe = await receive();
    if (Object.keys(probe).length !== 1 || probe.probe !== 1) throw Error('invalid native probe');
    await send({ version: 1, loadedLibraries: process.report.getReport().sharedObjects });
    const frame = await receive();
    const replay = frame.role === 'direct_trust_result_compare'
      ? (await import('./direct-trust-result-replay.mjs')).replayDirectTrustResult
      : replayExportResult;
    await send(await replay(frame));
    const close = await receive();
    if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
  } finally {
    await lines.return();
  }
}

run().catch(() => { process.exitCode = 1; });
