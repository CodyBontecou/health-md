import { createHash } from 'node:crypto';

/** Compare presentation of a settled native trust result through the closed desktop host. */
export async function replayDirectTrustResult(frame) {
  const { argv, view, presentation } = frame;
  if (frame.role !== 'direct_trust_result_compare' || frame.version !== 1 || Object.keys(frame).length !== 5 ||
      Buffer.byteLength(JSON.stringify(frame)) > 8192 || !Array.isArray(argv) || argv.length > 16 ||
      !argv.every(word => typeof word === 'string' && word.length <= 512) ||
      !view || typeof view !== 'object' || Array.isArray(view) ||
      !presentation || Object.keys(presentation).length !== 3 ||
      typeof presentation.terminal !== 'boolean' || typeof presentation.color !== 'boolean' ||
      (presentation.columns !== null && typeof presentation.columns !== 'string')) {
    throw Error('invalid native trust comparison');
  }

  const { runClosedDesktopCli } = await import('../closed-host.js');
  const digest = createHash('sha256');
  let consumed = 0;
  let stdoutBytes = 0;
  let stderrBytes = 0;
  const frozenArgv = Object.freeze(argv);
  const directTrustResult = Object.freeze({
    argv: frozenArgv, schema: 'healthmd.native_direct_trust_result', schemaVersion: 1,
    async readBoundTrustResult() {
      if (++consumed !== 1) throw Error('native trust result already consumed');
      return view;
    },
  });
  const exit = await runClosedDesktopCli(frozenArgv, {
    stdout: {
      isTTY: presentation.terminal,
      write(chunk) { stdoutBytes += Buffer.byteLength(chunk); digest.update(chunk); },
    },
    stderr: { write(chunk) { stderrBytes += Buffer.byteLength(chunk); } },
    presentation: {
      color: presentation.color,
      ...(presentation.columns === null ? {} : { columns: presentation.columns }),
    },
  }, { directTrustResult });
  if (consumed !== 1 || stderrBytes !== 0) throw Error('unmatched native trust comparison');
  return { exit, stdoutBytes, stdoutSha256: digest.digest('hex'), stderrBytes, consumed };
}
