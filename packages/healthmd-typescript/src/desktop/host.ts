import { runDesktopCliCore, type DesktopCapabilities, type DesktopQueryExecutors } from "./internal/desktop-cli-router.js";
import type { DesktopOutput } from "./json.js";

export type { DesktopCapabilities } from "./internal/desktop-cli-router.js";

// Ordinary preview keeps private query modules lazy. Only the admitted exact
// capability branch invokes these source-owned callbacks; no authority is added.
const executors: DesktopQueryExecutors = Object.freeze<DesktopQueryExecutors>({
  async periodComparison(argumentsUtf8, capability) {
    const { executePrivatePeriodComparisonQuery } = await import("./private-ios-v3-period-comparison.js");
    return executePrivatePeriodComparisonQuery(argumentsUtf8, capability);
  },
  async sleepSessions(argumentsUtf8, capability) {
    const { executePrivateSleepSessionsQuery } = await import("./private-ios-v3-sleep-sessions.js");
    return executePrivateSleepSessionsQuery(argumentsUtf8, capability);
  },
  async workouts(argumentsUtf8, capability) {
    const { executePrivateWorkoutsQuery } = await import("./private-ios-v3-workouts.js");
    return executePrivateWorkoutsQuery(argumentsUtf8, capability);
  },
  async trainingAlignment(argumentsUtf8, capability) {
    const { executePrivateTrainingAlignmentQuery } = await import("./private-ios-v3-training-alignment.js");
    return executePrivateTrainingAlignmentQuery(argumentsUtf8, capability);
  },
  async trainingEvidence(argumentsUtf8, capability) {
    const { executePrivateTrainingEvidenceQuery } = await import("./private-ios-v3-training-evidence.js");
    return executePrivateTrainingEvidenceQuery(argumentsUtf8, capability);
  },
  async coverage(argumentsUtf8, capability) {
    const { executePrivateCoverageQuery } = await import("./private-ios-v3-coverage.js");
    return executePrivateCoverageQuery(argumentsUtf8, capability);
  },
  async coverageRejected(argumentsUtf8, capability) {
    const { executePrivateQueryRejected } = await import("./private-ios-v3-query-rejected.js");
    return executePrivateQueryRejected(argumentsUtf8, capability);
  },
  async metricSeries(argumentsUtf8, capability) {
    const { executePrivateMetricSeriesQuery } = await import("./private-ios-v3-metric-series.js");
    return executePrivateMetricSeriesQuery(argumentsUtf8, capability);
  },
});

/** The installed executable and the isolated consumer use this same command handler. */
export async function runDesktopCli(
  arguments_: readonly string[], output: DesktopOutput, capabilities: DesktopCapabilities = {},
): Promise<0 | 1 | 2> {
  return runDesktopCliCore(arguments_, output, capabilities, executors, async (binding, target) => {
    const { serveBoundAgentDataStdio } = await import("./internal/agent-data-stdio.js");
    return serveBoundAgentDataStdio(binding, target);
  }, async (binding, target) => {
    const { runBoundAgentDataIngestReplay } = await import("./internal/agent-data-ingest.js");
    return runBoundAgentDataIngestReplay(binding, target);
  }, async (binding, target) => {
    const { runBoundDuplicateDirectoryImport } = await import("./private-agent-data-duplicate-directory-import.js");
    return runBoundDuplicateDirectoryImport(binding, target);
  });
}
