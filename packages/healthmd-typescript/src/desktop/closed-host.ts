/** Closed native composition of pure projections; no runtime loaders or native owners. */
import { runDesktopCliCore, type DesktopCapabilities, type DesktopQueryExecutors } from "./internal/desktop-cli-router.js";
import type { DesktopOutput } from "./json.js";
import { executePrivateSleepSessionsQuery } from "./private-ios-v3-sleep-sessions.js";
import { executePrivateWorkoutsQuery } from "./private-ios-v3-workouts.js";

const executors: DesktopQueryExecutors = Object.freeze<DesktopQueryExecutors>({
  sleepSessions: executePrivateSleepSessionsQuery,
  workouts: executePrivateWorkoutsQuery,
});

// Imported modules are pure definitions. Capability admission, exact argv/TTY
// guards, projection checks, native callback counts and errors stay in the router.
export async function runClosedDesktopCli(
  arguments_: readonly string[], output: DesktopOutput, capabilities: DesktopCapabilities = {},
): Promise<0 | 1 | 2> {
  return runDesktopCliCore(arguments_, output, capabilities, executors);
}
