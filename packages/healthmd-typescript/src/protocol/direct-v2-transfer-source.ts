import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import { boolean, fields, identifier, matches, oneOf, text, timestamp, type Check } from './direct-v2-json-shape.js';
import { canonicalizeDirectV2TransferEnvelope, count, digest, integer } from './direct-v2-transfer-envelope.js';

const u16 = integer(65_535n);
const job = { job_id: identifier };
const sessionBinding = { ...job, session_id: identifier };
const requestBinding = { ...sessionBinding, request_fingerprint: digest };

const peerBinding: Check = value => matches(fields(value), {
  source_installation_id: identifier, destination_installation_id: identifier,
});
const session: Check = value => matches(fields(value), {
  ...requestBinding, peer_binding: peerBinding, partition_target_bytes: count, created_at: timestamp,
});
const partition: Check = value => matches(fields(value), {
  index: count, transfer_id: identifier, artifact_id: identifier,
  artifact_offset: count, byte_count: count, chunk_count: count, sha256: digest,
}, { previous_sha256: digest });
const artifactSchema: Check = value => matches(fields(value), { id: text, major: u16 });
// This checks the wire shape only. Native code still negotiates and binds any note policy.
const scopedNotePolicy: Check = value => matches(fields(value), {
  version: u16, record_profile: text, owner_date: text, calendar_timezone: text,
  create_if_missing: boolean, inject_sections: boolean,
});
const progressUnits = integer(1_000_000n);
const progressBytes = integer(64n * 1024n * 1024n * 1024n);
const safeMessage: Check = value => value.kind === 'string' && value.value.length > 0 &&
  !/[\u0000-\u001f\u007f-\u009f]/.test(value.value) && (encodeUtf8(value.value)?.length ?? Infinity) <= 512;

function exportProgress(value: JsonValue): boolean {
  const payload = fields(value);
  if (!matches(payload, {
    ...job, phase: oneOf('preparing', 'reading', 'validating', 'transferring', 'awaiting_final_acknowledgement', 'completed'),
    completed_units: progressUnits, total_units: progressUnits, committed_bytes: progressBytes, message: safeMessage,
  })) return false;
  const completed = payload?.get('completed_units');
  const total = payload?.get('total_units');
  return completed?.kind === 'number' && total?.kind === 'number' && BigInt(completed.lexeme) <= BigInt(total.lexeme);
}

const phase = oneOf('preparing', 'reading', 'validating', 'transferring', 'awaiting_final_acknowledgement', 'completed');
const failureCode = oneOf('incompatible_protocol', 'authentication_failed', 'trust_missing', 'unsupported_product',
  'unsupported_schema', 'unsupported_provider', 'invalid_request', 'clock_skew', 'permission_required', 'device_locked',
  'source_unavailable', 'busy', 'quota_exhausted', 'staging_failed', 'validation_failed', 'spool_missing_restart_required',
  'transfer_failed', 'destination_changed', 'destination_commit_failed', 'cancelled', 'job_expired', 'internal_failure');
const rejectionDetails: Check = value => {
  const entries = fields(value);
  return entries !== undefined && entries.size <= 64 && [...entries.values()].every(items =>
    items.kind === 'array' && items.items.length <= 64 && items.items.every(text));
};

export class DirectV2SourceTransferUnsupported extends Error {
  constructor() {
    super('Private Direct v2 source transfer control is unavailable.');
    this.name = 'DirectV2SourceTransferUnsupported';
  }
}

function validPayload(kind: string | undefined, value: JsonValue): boolean {
  switch (kind) {
    case 'export_accepted':
      return matches(fields(value), {
        ...job, accepted_at: timestamp, peer_binding: peerBinding, request_fingerprint: digest,
        product_id: oneOf('android_provider_native_snapshot_v1', 'generated_files_v1', 'android_daily_records_v1'),
        resolved_range: range => matches(fields(range), { start_date: text, end_date: text, time_zone_id: text }),
      }, { provider_id: text, settings_snapshot_sha256: digest });
    case 'export_rejected':
      return matches(fields(value), {
        code: failureCode, phase, retryable: boolean, public_message: safeMessage, details: rejectionDetails,
      }, job);
    case 'ping':
      return matches(fields(value), {});
    case 'export_progress':
      return exportProgress(value);
    case 'artifact_manifest':
      return matches(fields(value), {
        ...job, artifact_id: identifier, kind: oneOf('raw_snapshot', 'generated_file', 'daily_records'),
        schema: artifactSchema, media_type: text, byte_count: count, sha256: digest,
      }, {
        logical_checksum_sha256: digest, relative_path: text,
        write_mode: oneOf('overwrite', 'append', 'merge_markdown', 'merge_markdown_preserving_preamble'),
        scoped_note_policy: scopedNotePolicy, snapshot_status: text, provider_id: text,
      });
    case 'transfer_session':
      return session(value);
    case 'transfer_open':
      return matches(fields(value), { session, partition });
    case 'transfer_partition_complete':
      return matches(fields(value), {
        ...sessionBinding, partition_index: count, transfer_id: identifier, partition_sha256: digest,
      });
    case 'transfer_finalize':
      return matches(fields(value), { ...requestBinding, total_partitions: count, total_bytes: count },
        { final_partition_sha256: digest });
    case 'completion_confirmed':
    case 'cancel_acknowledged':
      return matches(fields(value), job);
    default:
      return false;
  }
}

/** Canonicalizes source control metadata without admitting, opening or committing a transfer. */
export function canonicalizeDirectV2SourceTransferControl(
  input: Uint8Array,
  yieldToHost: () => Promise<void>,
): Promise<Uint8Array> {
  return canonicalizeDirectV2TransferEnvelope(input, yieldToHost, validPayload,
    () => new DirectV2SourceTransferUnsupported());
}
