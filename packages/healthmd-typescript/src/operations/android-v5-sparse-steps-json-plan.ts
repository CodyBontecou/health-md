import type { ShadowSha256Port } from './android-frozen-daily-shadow.types.js';
import {
  androidV5SparseStepsProfile, identifyAndroidV5SparseStepsArtifact, readAndroidV5SparseStepsRequest,
  renderAndroidV5SparseStepsJson, type AndroidV5SparseStepsArtifact,
} from './internal/android-v5-sparse-steps.js';

export { AndroidV5SparseStepsJsonFailure, MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES } from './internal/android-v5-sparse-steps.js';

export interface AndroidV5SparseStepsJsonPlan {
  readonly schema: 'healthmd.artifact_plan';
  readonly artifact_plan_version: 1;
  readonly request_id: string;
  readonly session_id: string;
  readonly profile: typeof androidV5SparseStepsProfile;
  readonly items: readonly [AndroidV5SparseStepsArtifact<'application/json'>];
  readonly total_byte_count: number;
}

/** Build a private dry plan from a native-authorized typed capture. The caller owns admission and I/O. */
export async function planAndroidV5SparseStepsJson(
  typedRequest: Uint8Array,
  sha256Port: ShadowSha256Port,
): Promise<{ readonly plan: AndroidV5SparseStepsJsonPlan; readonly artifactBytes: Uint8Array }> {
  const request = await readAndroidV5SparseStepsRequest(typedRequest, 'healthmd.android_v5_sparse_steps_json_shadow');
  const artifactBytes = renderAndroidV5SparseStepsJson(request);
  const artifact = await identifyAndroidV5SparseStepsArtifact(
    request, 'health/' + request.date + '.json', 'application/json', artifactBytes, sha256Port);
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 1,
      request_id: request.requestId,
      session_id: request.sessionId,
      profile: androidV5SparseStepsProfile,
      items: [artifact],
      total_byte_count: artifactBytes.length,
    },
    artifactBytes,
  };
}
