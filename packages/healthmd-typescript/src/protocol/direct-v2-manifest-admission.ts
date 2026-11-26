import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { exactScalars } from '../encoding/numbers.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import {
  admitGeneratedFilePath, generatedFilePathKey, generatedFilePathKeysConflict,
} from '../operations/internal/generated-file-path.js';

type Kind = 'raw_snapshot' | 'generated_file' | 'daily_records';
type Product = 'android_provider_native_snapshot_v1' | 'generated_files_v1' | 'android_daily_records_v1';

interface NotePolicy {
  readonly version: number;
  readonly record_profile: string;
  readonly owner_date: string;
  readonly calendar_timezone: string;
  readonly create_if_missing: boolean;
  readonly inject_sections: boolean;
}

interface Manifest {
  readonly job_id: string;
  readonly artifact_id: string;
  readonly kind: Kind;
  readonly schema: { readonly id: string; readonly major: number };
  readonly media_type: string;
  readonly byte_count: string;
  readonly sha256: string;
  readonly relative_path?: string;
  readonly write_mode?: string;
  readonly logical_checksum_sha256?: string;
  readonly provider_id?: string;
  readonly snapshot_status?: string;
  readonly scoped_note_policy?: NotePolicy;
}

interface JournalBinding {
  readonly job: string;
  readonly product: Product;
  readonly scopeVersion: number | null;
  readonly range: { readonly start_date: string; readonly end_date: string; readonly time_zone_id: string };
  readonly exact: { readonly start: string; readonly end: string } | null;
  readonly provider: string | null;
  readonly acceptedProvider: string | null;
  readonly format: 'json' | 'ndjson' | null;
  readonly saved: Manifest | null;
}

interface Journal extends JournalBinding {
  readonly others: readonly { readonly path: string | null; readonly bytes: string }[];
}

interface CompactJournal extends JournalBinding {
  readonly otherCount: number;
  readonly otherBytes: string | null;
}

const preamble = 'merge_markdown_preserving_preamble';
const markdown = 'text/markdown; charset=utf-8';
const androidProfiles = ['android-frozen-v4', 'android-analytical-v5', 'android-sleep-v6'];
const jsonSnapshot = 'application/vnd.healthmd.raw-snapshot+json';
const ndjson = 'application/x-ndjson';
const nil = '00000000-0000-0000-0000-000000000000';
const u64max = (1n << 64n) - 1n;
const maxJobBytes = 64n * 1024n ** 3n;
const length = (value: string) => encodeUtf8(value)?.length ?? Infinity;
const isDigest = (value: string) => value.length === 64 && /^[0-9a-f]{64}$/.test(value);
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && parseAgentDataStoredDate(value)?.text === value;
const refuse = (reason: string) => ({ action: 'refuse', reason });

function samePolicy(a: NotePolicy | undefined, b: NotePolicy | undefined): boolean {
  if (!a || !b) return a === b;
  return a.version === b.version && a.record_profile === b.record_profile && a.owner_date === b.owner_date &&
    a.calendar_timezone === b.calendar_timezone && a.create_if_missing === b.create_if_missing && a.inject_sections === b.inject_sections;
}

function sameManifest(a: Manifest, b: Manifest): boolean {
  return a.job_id === b.job_id && a.artifact_id === b.artifact_id && a.kind === b.kind &&
    a.schema.id === b.schema.id && a.schema.major === b.schema.major && a.media_type === b.media_type &&
    a.byte_count === b.byte_count && a.sha256 === b.sha256 && a.relative_path === b.relative_path &&
    a.write_mode === b.write_mode && a.logical_checksum_sha256 === b.logical_checksum_sha256 &&
    a.provider_id === b.provider_id && a.snapshot_status === b.snapshot_status &&
    samePolicy(a.scoped_note_policy, b.scoped_note_policy);
}

function validateShape(m: Manifest, bytes: bigint, zoneKnown: boolean): string | undefined {
  const note = m.scoped_note_policy;
  if (note && (note.version !== 1 ||
      !['apple-v8', 'apple-v11', ...androidProfiles].includes(note.record_profile) ||
      !isDate(note.owner_date) || note.owner_date.startsWith('0000') ||
      length(note.calendar_timezone) > 128 || !zoneKnown ||
      bytes > 8n * 1024n ** 2n || m.kind !== 'generated_file' ||
      m.write_mode !== preamble || m.media_type !== markdown || m.relative_path?.slice(-3).toLowerCase() !== '.md')) {
    return 'scoped note policy is incompatible with artifact';
  }
  if (m.job_id === nil || m.artifact_id === nil || bytes === 0n ||
      m.media_type === '' || length(m.media_type) > 128 || length(m.schema.id) > 128 ||
      length(m.provider_id ?? '') > 128 || length(m.relative_path ?? '') > 4096 || !isDigest(m.sha256) ||
      (m.logical_checksum_sha256 !== undefined && !isDigest(m.logical_checksum_sha256))) {
    return 'artifact manifest is invalid';
  }
  if (m.kind === 'raw_snapshot' && (m.schema.id !== 'healthmd.raw-snapshot' || m.schema.major !== 1 ||
      ![jsonSnapshot, ndjson].includes(m.media_type) || m.relative_path !== undefined || m.write_mode !== undefined ||
      m.logical_checksum_sha256 === undefined || !['COMPLETE', 'PARTIAL'].includes(m.snapshot_status ?? '') ||
      !m.provider_id)) return 'raw snapshot artifact manifest is invalid';
  if (m.kind === 'generated_file' && (m.schema.id !== 'healthmd.generated-files' || m.schema.major !== 1 ||
      ![markdown, 'application/json', 'text/csv; charset=utf-8', 'application/yaml; charset=utf-8'].includes(m.media_type) ||
      m.relative_path === undefined || m.write_mode === undefined ||
      m.snapshot_status !== undefined || m.provider_id !== undefined)) return 'generated-file artifact manifest is invalid';
  if (m.kind === 'daily_records' && (m.schema.id !== 'healthmd.health_data' || m.schema.major !== 4)) {
    return 'daily-record artifact manifest is invalid';
  }
}

function validateNoteAuthority(m: Manifest, journal: JournalBinding): string | undefined {
  const note = m.scoped_note_policy;
  if (!note) {
    return journal.scopeVersion !== null && m.write_mode === preamble ? 'negotiated note manifest has no policy' : undefined;
  }
  const { start_date: start, end_date: end, time_zone_id: zone } = journal.range;
  if (journal.scopeVersion !== 1 || !androidProfiles.includes(note.record_profile) || !isDate(start) || !isDate(end) ||
      note.owner_date < start || note.owner_date > end || note.calendar_timezone !== zone) {
    return 'scoped note policy does not match accepted authority';
  }
  if (journal.exact && (journal.exact.start !== start || journal.exact.end !== end)) return 'scoped note range does not match request';
}

function matchesProduct(m: Manifest, j: JournalBinding): boolean {
  switch (j.product) {
    case 'android_provider_native_snapshot_v1':
      return m.kind === 'raw_snapshot' && m.provider_id === j.provider && j.acceptedProvider === j.provider &&
        m.media_type === (j.format === 'json' ? jsonSnapshot : ndjson);
    case 'generated_files_v1':
      return m.kind === 'generated_file' && m.logical_checksum_sha256 === undefined;
    case 'android_daily_records_v1':
      return false;
  }
}

function decide(
  candidate: Manifest, journal: JournalBinding | null, zoneKnown: boolean, otherCount: number,
  conflict: (key: string) => boolean, otherBytes: () => bigint | undefined,
) {
  const bytes = exactScalars.parseU64(candidate.byte_count);
  if (bytes === undefined) return refuse('artifact manifest is invalid');
  const shape = validateShape(candidate, bytes, zoneKnown);
  if (shape) return refuse(shape);
  if (!journal) return refuse('v2 receiver is not prepared');
  const note = validateNoteAuthority(candidate, journal);
  if (note) return refuse(note);
  const limit = journal.product === 'generated_files_v1' ? 4096 : 1;
  if (candidate.job_id !== journal.job || !matchesProduct(candidate, journal) ||
      (journal.saved !== null ? !sameManifest(journal.saved, candidate) : otherCount >= limit)) {
    return refuse('artifact manifest changed or is incompatible');
  }

  if (candidate.relative_path !== undefined) {
    const key = admitGeneratedFilePath(candidate.relative_path);
    if (key === undefined) return refuse('generated relative path is invalid');
    if (conflict(key)) {
      return refuse('generated artifact destination collision');
    }
  }
  const retainedBytes = otherBytes();
  if (retainedBytes === undefined || retainedBytes + bytes > u64max) return refuse('artifact manifest byte total overflow');
  if (retainedBytes + bytes > maxJobBytes) return refuse('direct transfer exceeds the per-job byte limit');
  return { action: 'admit' };
}

/** Check a complete declaration inventory before opening a destination or writing the journal. */
export function planDirectV2ManifestAdmission(candidate: Manifest, journal: Journal | null, zoneKnown: boolean) {
  const others = journal?.others ?? [];
  return decide(candidate, journal, zoneKnown, others.length,
    key => others.some(({ path }) => path !== null && generatedFilePathKeysConflict(key, generatedFilePathKey(path))),
    () => {
      let total = 0n;
      for (const other of others) {
        const count = exactScalars.parseU64(other.bytes);
        if (count === undefined) throw Error('invalid native retained byte count');
        total += count;
        if (total > u64max) return undefined;
      }
      return total;
    });
}

/** Check compact facts after the connection has run its retained-path collision gate. */
export function planDirectV2ManifestAfterPathAdmission(candidate: Manifest, journal: CompactJournal | null, zoneKnown: boolean) {
  return decide(candidate, journal, zoneKnown, journal?.otherCount ?? 0, () => false,
    () => journal?.otherBytes == null ? undefined : exactScalars.parseU64(journal.otherBytes));
}
