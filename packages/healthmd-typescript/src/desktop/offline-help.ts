import { rootHelpText, rootShortHelpText, queryHelpText } from "../generated/cli-help.js";
import { leafHelp } from "../generated/cli-leaf-help.js";
import { parseScope, rootCommands } from "./internal/cli-option-parser.js";
import type { DesktopOutput } from "./json.js";

/** Root and query help use the same native plain text on pipes and terminals. */
export function offlineHelpText(arguments_: readonly string[]): string | undefined {
  const root = parseScope(arguments_, "root", [...rootCommands]);
  if (root.kind === "help") {
    if (root.flag === "--help") return root.short ? rootShortHelpText : rootHelpText;
    if (root.remainder?.length === 0) return rootHelpText;
    if (root.remainder?.length === 1 && root.remainder[0] === "query") return queryHelpText;
    return;
  }
  if (root.kind === "options" && root.subcommand === "query") {
    const query = parseScope(arguments_.slice(root.subcommandOffset), "query");
    if (query.kind === "help") return queryHelpText;
  }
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
