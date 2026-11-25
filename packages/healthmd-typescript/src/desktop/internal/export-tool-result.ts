import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { uuidPattern } from './cli-option-parser.js';
import { field, legacyHistory, object, string, text, textBlock, toolResult, versionOne } from './mcp-tool-result.js';

const exportOperations = [
  'healthmd_export_files', 'healthmd_export_raw', 'healthmd_export_job_status',
  'healthmd_export_job_resume', 'healthmd_export_job_cancel',
] as const;
type ExportOperation = typeof exportOperations[number];

export function isMcpExportOperation(value: unknown): value is ExportOperation {
  return exportOperations.some(operation => operation === value);
}

const receiptStatuses = new Set([
  'accepted', 'preparing', 'success', 'partial_success', 'failure', 'cancelled', 'unavailable', 'timed_out',
]);
const suppliedHistory = 'History: supplied admission observation is unverified by this presenter. It describes access observed before this job, not current permission or full history. Resume preserves the original observation; later permission changes are not assessed. See the original observation for its timestamp, metrics, range, and sample-END boundaries.';
const invalidHistory = 'History: invalid or unsupported supplied observation; historical access is unverified.';

function validExportReceipt(value: JsonValue): boolean {
  const id = string(field(value, 'job_id'));
  return id !== undefined && uuidPattern.exec(id)?.[0] === id &&
    string(field(value, 'message')) !== undefined && receiptStatuses.has(string(field(value, 'status')) ?? '');
}

function historyDisclosure(value: JsonValue): string {
  const observation = field(value, 'history_observation');
  if (observation === undefined) return legacyHistory;
  return string(field(observation, 'schema')) === 'healthmd.export_history_observation' &&
    versionOne(field(observation, 'schema_version')) ? suppliedHistory : invalidHistory;
}

function isUnsigned(value: JsonValue | undefined): boolean {
  return value?.kind === 'number' && exactScalars.parseSerdeNumber(value.lexeme)?.representation === 'unsigned_integer';
}

/** Classify a settled MCP export receipt using the operation's native outcome policy. */
export function exportToolIsError(operation: ExportOperation, receipt: JsonValue): boolean {
  const status = string(field(receipt, 'status'));
  switch (operation) {
    case 'healthmd_export_files':
    case 'healthmd_export_raw':
      return status !== 'success' && status !== 'partial_success' && status !== 'accepted' && status !== 'preparing';
    case 'healthmd_export_job_status':
      return status === 'failure' || status === 'unavailable';
    case 'healthmd_export_job_resume':
      return status !== 'success' && status !== 'partial_success';
    case 'healthmd_export_job_cancel':
      return string(field(receipt, 'error')) === 'healthmd_request_cancelled' ||
        (status !== 'cancelled' && status !== 'accepted');
  }
}

/** Format a settled receipt using a classified outcome and the negotiated Apps policy. */
export function presentExportToolResult(
  operation: ExportOperation,
  receipt: JsonValue,
  options: { isError: boolean; apps: boolean; yieldToHost?: () => Promise<void> },
): Promise<JsonValue> {
  const structured = options.apps && validExportReceipt(receipt) ? object({
    schema: text('healthmd.mcp_export_result'),
    schema_version: { kind: 'number', lexeme: '1' },
    operation: text(operation),
    response: receipt,
  }) : undefined;
  const disclose = !options.isError && (
    string(field(receipt, 'schema')) === 'healthmd.raw_export_receipt' || isUnsigned(field(receipt, 'files_written'))
  );
  return toolResult(receipt, options.isError, disclose ? [textBlock(historyDisclosure(receipt))] : [],
    structured, options.yieldToHost);
}
