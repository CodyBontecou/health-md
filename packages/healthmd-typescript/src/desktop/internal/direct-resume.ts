import { jobGuidance } from '../../generated/cli-job-commands.js';
import { writeDesktopJson, type DesktopOutput } from '../json.js';
import { jobCommandError, jobCommandHelp } from './direct-job-failure.js';
import { ownData, readBoundCommandResult, type BoundJobCommand } from './direct-job-native.js';
import { writeCliError } from './structured-presentation.js';

export interface NativeDirectResume {
  readonly schema: 'healthmd.native_direct_resume';
  readonly schemaVersion: 1;
  readonly argv: readonly string[];
  readonly jobId: string;
  /** Native settles the durable job and delivers any artifact to the bound output. */
  readBoundResume(): Promise<unknown>;
}

export interface BoundResumeRequest extends BoundJobCommand {
  readonly human: boolean;
  readonly allowPartial: boolean;
  readonly toDestination: boolean;
  readonly wakeSeconds: number;
  readonly format: 'json' | 'jsonl' | undefined;
}

const help = jobCommandHelp('resume');
const inspectResult = [
  { action: 'Do not consume, append, merge, or manually repair the rejected result.' },
  { command_template: 'healthmd status --job <JOB_UUID>',
    description: 'Inspect durable state and resume only when the exact job remains resumable.' },
];
const readinessActions = [
  { action: 'Keep Health.md open in the foreground on the paired mobile source.' },
  { command: 'healthmd status', description: 'Check pairing, transport, protected-data, and source readiness.' },
  { command: 'healthmd direct devices', description: 'Inspect local pairing and select a device explicitly when needed.' },
];
const errors = {
  invalid_direct_response: {
    message: 'The mobile source returned an invalid or rejected direct response.', next_actions: inspectResult,
  },
  invalid_direct_file_receipt: {
    message: 'The generated-file receipt failed integrity validation.', next_actions: inspectResult,
  },
  direct_source_unavailable: {
    message: 'The direct mobile source is unavailable.', next_actions: readinessActions,
  },
  direct_export_paused: {
    message: 'The durable direct export paused and can be resumed.',
    next_actions: [
      { command_template: 'healthmd status --job <JOB_UUID>', description: 'Inspect the durable job without changing it.' },
      { command_template: 'healthmd resume <JOB_UUID>', description: 'Resume the exact immutable job.' },
    ],
  },
  partial_canonical_extraction: {
    message: 'Canonical extraction was incomplete; rerun resume with --allow-partial to emit retained data.',
    next_actions: [
      { command_template: 'healthmd extract [SAME SCOPE] --allow-partial',
        description: 'Emit only the explicitly retained partial data when that is acceptable.' },
      help,
    ],
  },
  output_write_failed: {
    message: 'The command result could not be written to stdout or the requested output destination.',
    next_actions: [
      { action: 'Verify that stdout or the requested output destination is writable and has sufficient free space.' },
      help,
    ],
  },
  request_cancelled: {
    message: 'The local direct mobile wait was cancelled.',
    next_actions: [{ command: 'healthmd status', description: 'Check direct mobile readiness before retrying.' }, help],
  },
} as const;

const formatFailures = {
  immutable_android_raw_format: '--format must match the immutable Android raw job format',
  android_jsonl_requires_raw: '--format jsonl is available for Android raw snapshot jobs only',
  iphone_jsonl_requires_extract: '--format jsonl is available only when resuming canonical extract jobs',
} as const;

function failureEnvelope(error: string) {
  return {
    command: 'healthmd resume', help_command: help.command, error, status: 'failure',
    schema: 'healthmd.cli_error', schema_version: 1,
  };
}

function resumeFailure(reason: unknown, request: BoundResumeRequest) {
  const shared = jobCommandError('resume', reason);
  if (shared) return shared;
  if (typeof reason !== 'string') throw new TypeError();
  if (Object.hasOwn(errors, reason)) {
    if (reason === 'partial_canonical_extraction' && request.allowPartial) throw new TypeError();
    return { ...failureEnvelope(reason), ...errors[reason as keyof typeof errors] };
  }
  if (reason === 'wake_window_expired') {
    if (request.wakeSeconds === 0) throw new TypeError();
    return { ...failureEnvelope('direct_source_unavailable'), ...errors.direct_source_unavailable,
      wake_window_seconds: request.wakeSeconds };
  }
  if (Object.hasOwn(formatFailures, reason)) {
    if (request.format === undefined || (reason !== 'immutable_android_raw_format' && request.format !== 'jsonl')) {
      throw new TypeError();
    }
    return {
      ...failureEnvelope('invalid_request'), message: formatFailures[reason as keyof typeof formatFailures],
      next_actions: [help], guidance: jobGuidance.resume, request_sent: false,
    };
  }
  throw new TypeError();
}

const products = new Set(['v1_raw', 'v1_extract', 'v1_generated', 'v2_raw', 'v2_generated', 'v2_daily_records']);

function deliveredExit(view: unknown, request: BoundResumeRequest): 0 | 1 {
  const [jobId, , product, status, format, destination, receipt] =
    ownData(view, ['jobId', 'outcome', 'product', 'status', 'format', 'destination', 'receipt']);
  if (jobId !== request.jobId || typeof product !== 'string' || !products.has(product) ||
      (status !== 'success' && status !== 'partial_success') ||
      (format !== 'json' && format !== 'jsonl') ||
      (request.format !== undefined && request.format !== format) ||
      destination !== (request.toDestination ? 'file' : 'stdout')) throw new TypeError();
  if (format === 'jsonl' && product !== 'v1_extract' && product !== 'v2_raw') throw new TypeError();
  if (product === 'v1_extract' && format === 'jsonl' && request.format !== 'jsonl') throw new TypeError();
  const expectedReceipt = format === 'jsonl' && product === 'v1_extract'
    ? request.toDestination ? 'sidecar' : 'stderr'
    : null;
  if (receipt !== expectedReceipt) throw new TypeError();
  if (status === 'success' || product === 'v1_generated' || request.allowPartial) return 0;
  // Native canonical extraction refuses a strict partial result before delivery.
  if (product === 'v1_extract') throw new TypeError();
  return 1;
}

export async function runBoundDirectResume(
  capabilities: object, request: BoundResumeRequest, output: DesktopOutput,
): Promise<0 | 1 | undefined> {
  try {
    const read = await readBoundCommandResult(capabilities, 'directResume', 'healthmd.native_direct_resume',
      'readBoundResume', request);
    if (!read) return;
    const view = read.view;
    if (view === null || typeof view !== 'object') throw new TypeError();
    const outcome: unknown = Object.getOwnPropertyDescriptor(view, 'outcome')?.value;
    if (outcome === 'delivered') return deliveredExit(view, request);
    const [jobId, kind, reason] = ownData(view, ['jobId', 'outcome', 'reason']);
    if (kind !== 'failure' || jobId !== request.jobId) throw new TypeError();
    const document = resumeFailure(reason, request);
    if (request.human) writeCliError(document, output);
    else writeDesktopJson(document, output);
    return 1;
  } catch {
    output.stderr.write('healthmd: private native resume unavailable\n');
    return 1;
  }
}
