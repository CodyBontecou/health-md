import { planGeneratedFileDigestMatch } from './internal/generated-file-digest-match.js';

export { planGeneratedFileDigestMatch as planAndroidGeneratedFileCommit };
export type { GeneratedFileCommitAction } from './internal/generated-file-digest-match.js';

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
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
        seen.has(item.artifact) || typeof item.afterSha256 !== 'string' ||
        (item.beforeSha256 !== null && typeof item.beforeSha256 !== 'string') ||
        (item.currentSha256 !== null && typeof item.currentSha256 !== 'string') ||
        (item.action !== 'install_stage' && item.action !== 'already_installed')) return false;
    const { beforeSha256, afterSha256, currentSha256 } = item;
    try {
      if (planGeneratedFileDigestMatch({ beforeSha256, afterSha256, currentSha256 }) !== item.action) return false;
    } catch {
      return false;
    }
    seen.add(item.artifact);
  }
  return true;
}
