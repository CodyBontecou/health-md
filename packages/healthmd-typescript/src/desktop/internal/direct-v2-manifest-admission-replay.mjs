import { exactScalars } from '../../encoding/numbers.js';
import { planDirectV2ManifestAdmission, planDirectV2ManifestAfterPathAdmission } from '../../protocol/direct-v2-manifest-admission.js';

function shape(value, required, optional = []) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

const text = value => typeof value === 'string' && Buffer.byteLength(value) <= 2 * 1024 * 1024;
const id = value => text(value) && value.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const count = value => typeof value === 'string' && exactScalars.parseU64(value) !== undefined;
const u16 = value => Number.isInteger(value) && value >= 0 && value <= 65_535;
const nullableText = value => value === null || text(value);

const fields = ['job_id', 'artifact_id', 'kind', 'schema', 'media_type', 'byte_count', 'sha256'];
const optionalText = ['relative_path', 'write_mode', 'logical_checksum_sha256', 'provider_id', 'snapshot_status'];

function manifest(value) {
  if (!shape(value, fields, [...optionalText, 'scoped_note_policy']) ||
      !id(value.job_id) || !id(value.artifact_id) || !['raw_snapshot', 'generated_file', 'daily_records'].includes(value.kind) ||
      !shape(value.schema, ['id', 'major']) || !text(value.schema.id) || !u16(value.schema.major) ||
      !text(value.media_type) || !text(value.sha256) || !count(value.byte_count) ||
      !optionalText.every(key => !Object.hasOwn(value, key) || text(value[key])) ||
      (value.write_mode !== undefined && !['overwrite', 'append', 'merge_markdown', 'merge_markdown_preserving_preamble'].includes(value.write_mode))) return false;
  const note = value.scoped_note_policy;
  return note === undefined || (shape(note, ['version', 'record_profile', 'owner_date', 'calendar_timezone', 'create_if_missing', 'inject_sections']) &&
    u16(note.version) && text(note.record_profile) && text(note.owner_date) && text(note.calendar_timezone) &&
    typeof note.create_if_missing === 'boolean' && typeof note.inject_sections === 'boolean');
}

function journal(value, compact) {
  return value === null || (
    shape(value, ['job', 'product', 'scopeVersion', 'range', 'exact', 'provider', 'acceptedProvider', 'format', 'saved',
      ...(compact ? ['otherCount', 'otherBytes'] : ['others'])]) &&
    id(value.job) && ['android_provider_native_snapshot_v1', 'generated_files_v1', 'android_daily_records_v1'].includes(value.product) &&
    (value.scopeVersion === null || (Number.isInteger(value.scopeVersion) &&
      value.scopeVersion >= -2_147_483_648 && value.scopeVersion <= 2_147_483_647)) &&
    shape(value.range, ['start_date', 'end_date', 'time_zone_id']) && Object.values(value.range).every(text) &&
    (value.exact === null || (shape(value.exact, ['start', 'end']) && Object.values(value.exact).every(text))) &&
    nullableText(value.provider) && nullableText(value.acceptedProvider) && [null, 'json', 'ndjson'].includes(value.format) &&
    (value.saved === null || manifest(value.saved)) &&
    (compact
      ? Number.isInteger(value.otherCount) && value.otherCount >= 0 && value.otherCount <= 4096 &&
        (value.otherBytes === null || count(value.otherBytes))
      : Array.isArray(value.others) && value.others.length <= 4096 &&
        value.others.every(other => shape(other, ['path', 'bytes']) && nullableText(other.path) && count(other.bytes)))
  );
}

function valid(input, compact) {
  return shape(input, ['candidate', 'journal', 'zoneKnown']) &&
    manifest(input.candidate) && journal(input.journal, compact) && typeof input.zoneKnown === 'boolean' &&
    (!input.journal?.saved || input.journal.saved.artifact_id === input.candidate.artifact_id);
}

export function admitDirectV2ManifestAfterPathAdmission(input) {
  return valid(input, true) &&
    planDirectV2ManifestAfterPathAdmission(input.candidate, input.journal, input.zoneKnown).action === 'admit';
}

export function replayDirectV2ManifestAdmission(frame) {
  if (!shape(frame, ['version', 'role', 'checks']) || frame.version !== 1 ||
      frame.role !== 'direct_v2_manifest_admission_compare' ||
      !Array.isArray(frame.checks) || frame.checks.length === 0 || frame.checks.length > 64) {
    throw Error('invalid native v2 manifest admission frame');
  }
  return { actions: frame.checks.map(input => {
    if (!valid(input, false)) {
      throw Error('invalid native v2 manifest admission facts');
    }
    return planDirectV2ManifestAdmission(input.candidate, input.journal, input.zoneKnown);
  }) };
}
