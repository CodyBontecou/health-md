/** Closed native composition of pure projections; no runtime loaders or native owners. */
import { runDesktopCliCore, type DesktopCapabilities, type DesktopQueryExecutors } from "./internal/desktop-cli-router.js";
import { runBoundDuplicateDirectoryImport } from "./private-agent-data-duplicate-directory-import.js";
import type { DesktopOutput } from "./json.js";
import { runBoundAgentDataIngestReplay } from "./internal/agent-data-ingest.js";
import { serveBoundAgentDataStdio } from "./internal/agent-data-stdio.js";
import { executePrivatePeriodComparisonQuery } from "./private-ios-v3-period-comparison.js";
import { executePrivateSleepSessionsQuery } from "./private-ios-v3-sleep-sessions.js";
import { executePrivateWorkoutsQuery } from "./private-ios-v3-workouts.js";
import { executePrivateTrainingAlignmentQuery } from "./private-ios-v3-training-alignment.js";
import { executePrivateTrainingEvidenceQuery } from "./private-ios-v3-training-evidence.js";
import { executePrivateCoverageQuery } from "./private-ios-v3-coverage.js";
import { executePrivateQueryRejected } from "./private-ios-v3-query-rejected.js";
import { executePrivateMetricSeriesQuery } from "./private-ios-v3-metric-series.js";

const executors: DesktopQueryExecutors = Object.freeze<DesktopQueryExecutors>({
  periodComparison: executePrivatePeriodComparisonQuery,
  sleepSessions: executePrivateSleepSessionsQuery,
  workouts: executePrivateWorkoutsQuery,
  coverage: executePrivateCoverageQuery,
  coverageRejected: executePrivateQueryRejected,
  metricSeries: executePrivateMetricSeriesQuery,
  trainingEvidence: executePrivateTrainingEvidenceQuery,
  trainingAlignment: executePrivateTrainingAlignmentQuery,
});

// Imported modules are pure definitions. Capability admission, exact argv/TTY
// guards, projection checks, native callback counts and errors stay in the router.
export async function runClosedDesktopCli(
  arguments_: readonly string[], output: DesktopOutput, capabilities: DesktopCapabilities = {},
): Promise<0 | 1 | 2> {
  return runDesktopCliCore(arguments_, output, capabilities, executors, serveBoundAgentDataStdio,
    runBoundAgentDataIngestReplay, runBoundDuplicateDirectoryImport);
}
