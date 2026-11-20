import type { ShadowSha256Port } from './android-frozen-daily-shadow.types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import {
  androidV5SparseStepsProfile, identifyAndroidV5SparseStepsArtifact, readAndroidV5SparseStepsRequest,
  renderAndroidV5SparseStepsJson, type AndroidV5SparseStepsArtifact,
} from './internal/android-v5-sparse-steps.js';

const formats = ['json', 'csv'] as const;

export interface AndroidV5SparseStepsJsonCsvPlan {
  readonly schema: 'healthmd.artifact_plan';
  readonly artifact_plan_version: 1;
  readonly request_id: string;
  readonly session_id: string;
  readonly profile: typeof androidV5SparseStepsProfile;
  readonly items: readonly [AndroidV5SparseStepsArtifact<'application/json'>,
    AndroidV5SparseStepsArtifact<'text/csv; charset=utf-8'>];
  readonly total_byte_count: number;
}

/** Build the ordered private two-format dry plan from a native-authorized typed steps capture. */
export async function planAndroidV5SparseStepsJsonCsv(
  typedRequest: Uint8Array, sha256Port: ShadowSha256Port,
): Promise<{ readonly plan: AndroidV5SparseStepsJsonCsvPlan; readonly artifactBytes: readonly [Uint8Array, Uint8Array] }> {
  const request = await readAndroidV5SparseStepsRequest(typedRequest,
    'healthmd.android_v5_sparse_steps_json_csv_shadow', formats);
  const json = renderAndroidV5SparseStepsJson(request);
  // CsvExporter emits a six-column heading, analytical profile metadata, then the activity row.
  // The validated ISO date, Int32 count and fixed labels need no escaping or locale formatting.
  const rows = [
    ['Date', 'Category', 'Metric', 'Value', 'Unit', 'Timestamp'],
    [request.date, 'Metadata', 'Schema Profile', 'android-analytical-v5', '', ''],
    [request.date, 'Activity', 'Steps', String(request.steps), 'count', ''],
  ];
  const csv = encodeUtf8(rows.map(row => row.join(',')).join('\n') + '\n')!;
  const stem = 'health/' + request.date;
  const jsonItem = await identifyAndroidV5SparseStepsArtifact(request, stem + '.json', 'application/json', json, sha256Port);
  const csvItem = await identifyAndroidV5SparseStepsArtifact(request, stem + '.csv', 'text/csv; charset=utf-8', csv, sha256Port);
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 1,
      request_id: request.requestId,
      session_id: request.sessionId,
      profile: androidV5SparseStepsProfile,
      items: [jsonItem, csvItem],
      total_byte_count: json.length + csv.length,
    },
    artifactBytes: [json, csv],
  };
}
