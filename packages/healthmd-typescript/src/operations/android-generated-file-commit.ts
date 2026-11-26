import { planGeneratedFileDigestMatch } from './internal/generated-file-digest-match.js';

export { planGeneratedFileDigestMatch as planAndroidGeneratedFileCommit };
export type { GeneratedFileCommitAction } from './internal/generated-file-digest-match.js';

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function commitDigests(item: Record<string, unknown>) {
  const { beforeSha256, afterSha256, currentSha256 } = item;
  if (typeof afterSha256 !== 'string' ||
      (beforeSha256 !== null && typeof beforeSha256 !== 'string') ||
      (currentSha256 !== null && typeof currentSha256 !== 'string')) return undefined;
  return { beforeSha256, afterSha256, currentSha256 };
}

/** Compare one staged file against the admitted inventory before the native destination write. */
export function compareAndroidGeneratedFileCommit(value: unknown, artifacts: ReadonlySet<string>, compared: Set<string>) {
  const item = record(value);
  if (!item || Object.keys(item).length !== 5 || typeof item.artifact !== 'string' ||
      !artifacts.has(item.artifact) || compared.has(item.artifact)) throw Error('invalid generated commit artifact');
  const digests = commitDigests(item);
  if (!digests) throw Error('invalid generated commit digests');
  const action = planGeneratedFileDigestMatch(digests);
  if (action !== item.action) throw Error('native generated file commit differs');
  compared.add(item.artifact);
  return { artifact: item.artifact, action };
}

/** Compare the decisions taken by the native owner before acknowledging generated-file publication. */
export function matchesAndroidGeneratedFileCommits(
  value: unknown, skipped: unknown, artifacts: ReadonlySet<string>, skippedArtifacts?: unknown,
): boolean {
  const facts = record(value);
  if (!facts || Object.keys(facts).length !== 3 || typeof facts.manifestCount !== 'number' ||
      facts.manifestCount !== artifacts.size || facts.manifestCount < 1 || facts.manifestCount > 4096 ||
      typeof facts.skippedCount !== 'number' || !Number.isInteger(facts.skippedCount) || facts.skippedCount < 0 ||
      (facts.skippedCount > 0) !== skipped || !Array.isArray(facts.rows) ||
      facts.rows.length + facts.skippedCount !== facts.manifestCount) return false;
  const seen = new Set<string>();
  if (skippedArtifacts !== undefined) {
    if (!Array.isArray(skippedArtifacts) || skippedArtifacts.length !== facts.skippedCount) return false;
    for (const artifact of skippedArtifacts) {
      if (typeof artifact !== 'string' || !artifacts.has(artifact) || seen.has(artifact)) return false;
      seen.add(artifact);
    }
  }
  for (const row of facts.rows) {
    const item = record(row);
    if (!item || Object.keys(item).length !== 5 || typeof item.artifact !== 'string' || !artifacts.has(item.artifact) ||
        seen.has(item.artifact) ||
        (item.action !== 'install_stage' && item.action !== 'already_installed')) return false;
    const digests = commitDigests(item);
    if (!digests) return false;
    try {
      if (planGeneratedFileDigestMatch(digests) !== item.action) return false;
    } catch {
      return false;
    }
    seen.add(item.artifact);
  }
  return true;
}
