import { exactScalars } from '../encoding/numbers.js';
import { planGeneratedFileDigestMatch } from '../operations/internal/generated-file-digest-match.js';

type StageInspection =
  | { readonly status: 'verified'; readonly byteCount: string; readonly sha256: string }
  | { readonly status: 'storage_error' | 'invalid_transfer' };

type CommitObservation =
  | { readonly disposition: 'frozen_skip' }
  | {
      readonly disposition: 'retained';
      readonly beforeSha256: string | null;
      readonly afterSha256: string;
      readonly currentSha256: string | null;
      readonly committed: boolean;
      readonly stage: StageInspection;
    };

type CommitAction =
  | 'skip' | 'already_committed' | 'record_installed' | 'install_stage'
  | 'storage_error' | 'invalid_transfer';

const maximumJobBytes = 64n * 1024n ** 3n;

/** Plan from the native path binding and stage observations. The host applies any journal or file change. */
export function planDirectV1FileCommit(input: CommitObservation): CommitAction {
  if (input.disposition === 'frozen_skip') return 'skip';
  const { stage, beforeSha256, afterSha256, currentSha256, committed } = input;
  if (stage.status !== 'verified') return stage.status;
  const bytes = exactScalars.parseI64(stage.byteCount);
  if (bytes === undefined || bytes.toString() !== stage.byteCount ||
      bytes < 0n || bytes > maximumJobBytes || stage.sha256 !== afterSha256) return 'invalid_transfer';
  switch (planGeneratedFileDigestMatch({ beforeSha256, afterSha256, currentSha256 })) {
    case 'already_installed': return committed ? 'already_committed' : 'record_installed';
    case 'install_stage': return 'install_stage';
    case 'destination_changed': return 'invalid_transfer';
  }
}
