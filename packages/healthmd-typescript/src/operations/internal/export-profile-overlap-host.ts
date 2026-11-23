import { overlappingExportProfileRows } from './export-profile-overlap.js';
import type { ExportProfilePathIdentity } from './export-profile-overlap.js';

const maximumRequestLength = 64 * 1024;

function record(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function integerKey(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validFormat(value: unknown): boolean {
  return record(value, ['formatKey', 'pathKeys']) && integerKey(value.formatKey)
    && Array.isArray(value.pathKeys) && value.pathKeys.every(integerKey);
}

function validRow(value: unknown): value is ExportProfilePathIdentity {
  return record(value, ['profileKey', 'destinationKey', 'formats']) && integerKey(value.profileKey)
    && Array.isArray(value.formats)
    && (value.destinationKey === 0 || (value.destinationKey === null && value.formats.length === 0))
    && value.formats.every(validFormat);
}

/** Closed, synthetic host for a single native projection. The subject has key zero. */
export function compareExportProfileOverlap(request: unknown): string {
  if (typeof request !== 'string' || request.length > maximumRequestLength) {
    throw Error('profile_overlap_request_rejected');
  }
  let rows: unknown;
  try {
    rows = JSON.parse(request);
  } catch {
    throw Error('profile_overlap_request_rejected');
  }
  if (!Array.isArray(rows) || !rows.every(validRow)) throw Error('profile_overlap_request_rejected');
  return JSON.stringify(overlappingExportProfileRows(0, rows));
}
