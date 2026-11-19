import { queryCatalogGuidance } from "./query-discovery.js";

/** One observed ordinary parser failure; not a generalized flag or argument parser. */
export function offlineQueryParseFailure(arguments_: readonly string[]): unknown | undefined {
  if (arguments_.length !== 3 || arguments_[0] !== "--json" ||
      arguments_[1] !== "query" || arguments_[2] !== "--arguments") return undefined;
  // guidance::parser_error reuses query_catalog when no operation was supplied.
  // This object is created locally, never returned by a capability or parsed from user input.
  const guidance = queryCatalogGuidance();
  return {
    accepted_arguments: ["[OPERATION]", "--arguments <JSON>", "--timeout <SECONDS>", "--wake-timeout <SECONDS>"],
    available_commands: guidance.available_operations,
    command: "healthmd query",
    error: "invalid_request",
    // Locked native Clap treats an option with no value as InvalidValue in this shape.
    error_kind: "invalid_value",
    guidance,
    help_command: "healthmd query --help",
    message: "One argument has an invalid value. Review its documented format and allowed values.",
    next_actions: [{
      command: "healthmd query --help",
      description: "Review the accepted syntax, constraints, and examples, then retry with only documented arguments.",
    }],
    request_sent: false,
    schema: "healthmd.cli_error",
    schema_version: 1,
    status: "failure",
  };
}
