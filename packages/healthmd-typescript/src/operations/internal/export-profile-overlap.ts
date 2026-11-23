export interface ExportProfilePathIdentity {
  readonly profileKey: number;
  /** Common key for the platform's equal destination target and root. */
  readonly destinationKey: number | null;
  readonly formats: readonly {
    readonly formatKey: number;
    readonly pathKeys: readonly number[];
  }[];
}

/**
 * Finds rows whose exports can overwrite a selected profile's files.
 *
 * The native caller prepares the keys for one snapshot. It resolves destination
 * roots, renders paths for each format and sample date, and interns equal paths
 * using the platform's string equality. It sorts the returned rows for display.
 */
export function overlappingExportProfileRows(
  profileKey: number,
  identities: readonly ExportProfilePathIdentity[],
): number[] {
  const subject = identities.find(identity => identity.profileKey === profileKey);
  if (!subject || subject.destinationKey === null || subject.formats.length === 0) return [];

  const subjectFormats = new Set(subject.formats.map(format => format.formatKey));
  const subjectPaths = new Set(subject.formats.flatMap(format => format.pathKeys));
  const overlaps: number[] = [];
  for (const [index, identity] of identities.entries()) {
    if (identity.profileKey === profileKey || identity.destinationKey !== subject.destinationKey) continue;
    if (identity.formats.some(({ formatKey, pathKeys }) =>
      subjectFormats.has(formatKey) && pathKeys.some(path => subjectPaths.has(path)))) {
      overlaps.push(index);
    }
  }
  return overlaps;
}
