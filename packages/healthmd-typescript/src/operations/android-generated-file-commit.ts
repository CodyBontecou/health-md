export type GeneratedFileCommitAction = 'already_installed' | 'install_stage' | 'destination_changed';

interface GeneratedFileCommitObservation {
  readonly beforeSha256: string | null;
  readonly afterSha256: string;
  readonly currentSha256: string | null;
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
}

/** Decide from native-observed digests after the host has validated the durable stage. */
export function planAndroidGeneratedFileCommit(input: GeneratedFileCommitObservation): GeneratedFileCommitAction {
  const { beforeSha256, afterSha256, currentSha256 } = input;
  if (Object.keys(input).length !== 3 || !isSha256(afterSha256) ||
      (beforeSha256 !== null && !isSha256(beforeSha256)) ||
      (currentSha256 !== null && !isSha256(currentSha256))) {
    throw Error('invalid_generated_file_commit');
  }
  if (currentSha256 === afterSha256) return 'already_installed';
  if (currentSha256 === beforeSha256) return 'install_stage';
  return 'destination_changed';
}
