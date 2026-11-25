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
    switch (frame.role) {
      case 'direct_v1_job_status_replay':
      case 'direct_v2_job_status_replay':
      case 'direct_source_status_compare':
      case 'direct_bound_resume_compare':
      case 'direct_bound_cancellation_compare': {
        const { replayDirectCommandResult } = await import('./direct-command-result-replay.mjs');
        const receipt = await replayDirectCommandResult(frame);
        if (receipt.consumed !== 1 || receipt.stderrBytes !== 0) throw Error('unmatched native command comparison');
        await send(receipt);
        break;
      }
      case 'direct_trust_result_compare': {
        const { replayDirectTrustResult } = await import('./direct-trust-result-replay.mjs');
        await send(await replayDirectTrustResult(frame));
        break;
      }
      case 'direct_export_invocation_compare': {
        const { compareDirectExportInvocation } = await import('./direct-export-invocation-runner.mjs');
        await send(await compareDirectExportInvocation(frame));
        break;
      }
      case 'mcp_query_result_replay': {
        const { replayQueryResult } = await import('./query-result-replay.mjs');
        await send(await replayQueryResult(frame));
        break;
      }
      case 'mcp_export_result_replay':
        await send(await replayExportResult(frame));
        break;
      default:
        throw Error('invalid native role');
    }
    const close = await receive();
    if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
  } finally {
    await lines.return();
  }
}

run().catch(() => { process.exitCode = 1; });
