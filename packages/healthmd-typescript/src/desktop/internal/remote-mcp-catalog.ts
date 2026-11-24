import { directCatalog } from '../../generated/direct-catalog.js';

// This allowlist is closed to local-only operations and to new catalog entries.
const remoteNames = new Set([
  'healthmd_status', 'healthmd_doctor', 'healthmd_capabilities', 'healthmd_metrics',
  'healthmd_metric_chart', 'healthmd_sleep_sessions', 'healthmd_training_alignment', 'healthmd_workouts',
  'healthmd_coverage', 'healthmd_compare_periods', 'healthmd_training_evidence', 'healthmd_query',
  'healthmd_evidence_packet',
]);

export const remoteInstructions = 'Use this remote read-only Health.md surface for readiness and typed queries only. Pairing and file-export tools are unavailable; the server operator must pair its iPhone source outside MCP. Keep Health.md foreground on the paired iPhone. Prefer healthmd_sleep_sessions for sleep, healthmd_workouts for workouts, and healthmd_metric_chart for metric series. Every query is live; there is no synchronized health-data corpus or fallback.';

const remoteDescriptions = new Map([
  ['healthmd_doctor', 'Diagnose paired foreground iPhone query readiness. If unpaired, ask the server operator to pair its source outside MCP; pairing and export jobs are unavailable in this read-only surface.'],
  ['healthmd_capabilities', 'List read-only direct-query, evidence, visualization, and pagination capabilities. This surface exposes no pairing or export jobs.'],
]);
export const remoteTools = directCatalog.filter(tool => remoteNames.has(tool.name)).map(tool => {
  const description = remoteDescriptions.get(tool.name);
  return description === undefined ? tool : { ...tool, description };
});
