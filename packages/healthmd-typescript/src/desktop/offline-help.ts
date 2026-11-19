import { rootHelpText, queryHelpText } from "../generated/cli-help.js";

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
