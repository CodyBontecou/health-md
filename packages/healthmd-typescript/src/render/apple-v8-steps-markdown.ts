import { exactScalars } from '../encoding/numbers.js';
import { encodeUtf8 } from '../encoding/utf8.js';

const maximumBytes = 4_096;

export interface AppleV8StepsMarkdownDocument {
  readonly lines: readonly string[];
  readonly trailing_newline: boolean;
}

type FailureCode = 'invalid_request' | 'request_too_large';

export class AppleV8StepsMarkdownFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AppleV8StepsMarkdownFailure';
  }
}

/** Own the native body before crossing an asynchronous semantic or hash boundary. */
export function prepareAppleV8StepsMarkdownBody(document: AppleV8StepsMarkdownDocument): Uint8Array {
  if (typeof document !== 'object' || document === null) {
    throw new AppleV8StepsMarkdownFailure('invalid_request');
  }
  const fields = Object.keys(document);
  const { lines: sourceLines, trailing_newline: trailing } = document;
  if (fields.length !== 2 || !fields.includes('lines') || !fields.includes('trailing_newline') ||
      !Array.isArray(sourceLines) || typeof trailing !== 'boolean') {
    throw new AppleV8StepsMarkdownFailure('invalid_request');
  }
  const count = sourceLines.length;
  let size = Math.max(0, count - 1) + Number(trailing);
  if (size > maximumBytes) throw new AppleV8StepsMarkdownFailure('request_too_large');

  const lines: Uint8Array[] = [];
  for (let index = 0; index < count; index++) {
    const line = sourceLines[index];
    if (typeof line !== 'string') throw new AppleV8StepsMarkdownFailure('invalid_request');
    if (line.length > maximumBytes - size) throw new AppleV8StepsMarkdownFailure('request_too_large');
    const bytes = encodeUtf8(line);
    if (bytes === undefined || line.includes('\n') || line.includes('\0')) {
      throw new AppleV8StepsMarkdownFailure('invalid_request');
    }
    size += bytes.length;
    if (size > maximumBytes) throw new AppleV8StepsMarkdownFailure('request_too_large');
    lines.push(bytes);
  }

  const body = new Uint8Array(size);
  let offset = 0;
  for (const [index, line] of lines.entries()) {
    if (index > 0) body[offset++] = 10;
    body.set(line, offset);
    offset += line.byteLength;
  }
  if (trailing) body[offset] = 10;
  return body;
}

/** Render the bounded historical v8 steps witness with default metadata in UTC. */
export function renderAppleV8StepsMarkdown(ownerDate: string, steps: string, body: Uint8Array): Uint8Array {
  const count = typeof steps === 'string' && steps.length <= 19 ? exactScalars.parseI64(steps) : undefined;
  if (ownerDate !== '2026-03-15' || count === undefined || count < 0n || count.toString() !== steps) {
    throw new AppleV8StepsMarkdownFailure('invalid_request');
  }

  const header = [
    '---',
    'schema: healthmd.health_data',
    'schema_version: 8',
    'time_context:',
    '  calendar_timezone: UTC',
    '  timestamp_timezone: UTC',
    `date: ${ownerDate}`,
    'type: health-data',
    'raw_capture_status: not_requested',
    'raw_record_count: 0',
    'raw_query_failure_count: 0',
    'raw_integrity_warning_count: 0',
    `steps: ${steps}`,
    'units:',
    '  raw_integrity_warning_count: warnings',
    '  raw_query_failure_count: queries',
    '  raw_record_count: records',
    '  steps: steps',
    '---',
    '',
    '',
  ].join('\n');
  const size = header.length + body.byteLength;
  if (size > maximumBytes) throw new AppleV8StepsMarkdownFailure('request_too_large');
  const output = new Uint8Array(size);
  output.set(encodeUtf8(header)!);
  output.set(body, header.length);
  return output;
}
