import { createHash } from 'node:crypto';

/** Replay a native command view with the fixed desktop capability for that role. */
export async function replayDirectCommandResult(initial) {
  if (initial.role !== 'direct_v1_job_status_replay' && initial.role !== 'direct_v2_job_status_replay' &&
      initial.role !== 'direct_source_status_compare' && initial.role !== 'direct_bound_cancellation_compare' &&
      initial.role !== 'direct_bound_resume_compare') {
    throw Error('invalid native command role');
  }
  const source = initial.role === 'direct_source_status_compare';
  const cancel = initial.role === 'direct_bound_cancellation_compare';
  const resume = initial.role === 'direct_bound_resume_compare';
  const version = initial.role === 'direct_v1_job_status_replay' ? 1 : 2;
  const { argv, view, presentation } = initial;
  if (initial.version !== 1 || Object.keys(initial).length !== 5 || !Array.isArray(argv) ||
      argv.length > 16 || !argv.every(word => typeof word === 'string' && word.length <= 512) ||
      !view || (!source && typeof view.jobId !== 'string') ||
      ((source || cancel || resume) && Buffer.byteLength(JSON.stringify(initial)) > 8192) ||
      !presentation || Object.keys(presentation).length !== 3 ||
      typeof presentation.terminal !== 'boolean' || typeof presentation.color !== 'boolean' ||
      (presentation.columns !== null && typeof presentation.columns !== 'string')) {
    throw Error('invalid native command comparison');
  }
  const { runClosedDesktopCli } = await import('../closed-host.js');
  const digest = createHash('sha256');
  let consumed = 0, stdoutBytes = 0, stderrBytes = 0;
  const frozenArgv = Object.freeze(argv);
  const read = async () => {
    if (++consumed !== 1) throw Error('native command view already consumed');
    return view;
  };
  const binding = { schemaVersion: 1, argv: frozenArgv };
  const capabilities = {};
  if (source) {
    capabilities.directSourceStatus = Object.freeze({
      ...binding, schema: 'healthmd.native_direct_source_status', readBoundSourceStatus: read,
    });
  } else if (cancel) {
    capabilities.directCancellation = Object.freeze({
      ...binding, schema: 'healthmd.native_direct_cancellation', jobId: view.jobId, readBoundCancellation: read,
    });
  } else if (resume) {
    capabilities.directResume = Object.freeze({
      ...binding, schema: 'healthmd.native_direct_resume', jobId: view.jobId, readBoundResume: read,
    });
  } else {
    capabilities[version === 1 ? 'directV1JobStatus' : 'directV2JobStatus'] = Object.freeze({
      ...binding, schema: `healthmd.native_direct_v${version}_job_status`, jobId: view.jobId, readBoundJobStatus: read,
    });
  }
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
  }, capabilities);
  return { exit, stdoutBytes, stdoutSha256: digest.digest('hex'), stderrBytes, consumed };
}
