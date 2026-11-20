import {
  appleV7HistoricalScope as scope,
  identifyAppleV7HistoricalArtifact,
  readAppleV7HistoricalRequest,
  renderAppleV7HistoricalJson,
  type AppleV7HistoricalSha256,
} from './internal/apple-v7-historical-plan.js';

export { AppleV7HistoricalJsonPlanFailure } from './internal/apple-v7-historical-plan.js';

const mediaType = 'application/json';
const writeMode = 'overwrite';
interface Artifact {
  readonly artifact_id: string;
  readonly relative_path: string;
  readonly media_type: typeof mediaType;
  readonly write_mode: typeof writeMode;
  readonly byte_count: number;
  readonly sha256: string;
}

interface Plan {
  readonly schema: 'healthmd.artifact_plan';
  readonly artifact_plan_version: 1;
  readonly request_id: string;
  readonly session_id: string;
  readonly profile: typeof scope.profile;
  readonly items: readonly [Artifact];
  readonly total_byte_count: number;
}

/** Compare one archived post-semantic v7 shape using native-supplied inputs and SHA only. */
export async function planAppleV7HistoricalJson(
  input: Uint8Array,
  sha256: AppleV7HistoricalSha256,
): Promise<{ readonly plan: Plan; readonly artifactBytes: Uint8Array }> {
  const request = await readAppleV7HistoricalRequest(input);
  const artifactBytes = renderAppleV7HistoricalJson(request);
  const relativePath = `${scope.base_directory}/${scope.format_directory}/${request.date}.json`;
  const item = await identifyAppleV7HistoricalArtifact(request, relativePath, mediaType, writeMode, artifactBytes, sha256);
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 1,
      request_id: request.requestId,
      session_id: request.sessionId,
      profile: scope.profile,
      items: [item],
      total_byte_count: item.byte_count,
    },
    artifactBytes,
  };
}
