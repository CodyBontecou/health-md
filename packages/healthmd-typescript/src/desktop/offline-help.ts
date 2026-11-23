import { rootHelpText, queryHelpText } from "../generated/cli-help.js";
import { leafHelp } from "../generated/cli-leaf-help.js";
import type { DesktopOutput } from "./json.js";

/** Exact native piped/plain-text forms only; TTY, width/color and other argv are unqualified. */
export function offlineHelpText(arguments_: readonly string[]): string | undefined {
  if (arguments_.length === 1 && arguments_[0] === "--help") return rootHelpText;
  if (arguments_.length === 2) {
    if (arguments_[0] === "--json" && arguments_[1] === "--help") return rootHelpText;
    if (arguments_[0] === "query" && arguments_[1] === "--help") return queryHelpText;
  }
  if (arguments_.length === 3 && arguments_[0] === "--json" &&
      arguments_[1] === "query" && arguments_[2] === "--help") return queryHelpText;
  return undefined;
}

/** Replay the default-feature native nested discovery transcript for admitted pipe argv. */
export function writeOfflineLeafHelp(arguments_: readonly string[], output: DesktopOutput): 0 | 2 | undefined {
  if (arguments_.length > 5) return;
  const key = JSON.stringify(arguments_);
  if (!Object.hasOwn(leafHelp.byArgv, key)) return;
  const row = leafHelp.responses[leafHelp.byArgv[key as keyof typeof leafHelp.byArgv]];
  if (row.stdout.length !== 0) output.stdout.write(row.stdout);
  if (row.stderr.length !== 0) output.stderr.write(row.stderr);
  return row.exit;
}
