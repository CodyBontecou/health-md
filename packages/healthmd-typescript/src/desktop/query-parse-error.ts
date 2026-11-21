import { queryCatalogGuidance, queryDiscovery } from "./query-discovery.js";

const messages = {
  argument_conflict: "Two supplied arguments cannot be used together. Choose one documented request shape.",
  invalid_value: "One argument has an invalid value. Review its documented format and allowed values.",
};

export function queryArgumentConflict(operation: string | undefined) {
  return queryParserError("argument_conflict", operation);
}

/** One observed ordinary parser failure; not a generalized flag or argument parser. */
export function offlineQueryParseFailure(arguments_: readonly string[]): unknown | undefined {
  if (arguments_.length !== 3 || arguments_[0] !== "--json" ||
      arguments_[1] !== "query" || arguments_[2] !== "--arguments") return undefined;
  // Locked native Clap treats an option with no value as InvalidValue in this shape.
  return queryParserError("invalid_value");
}

function queryParserError(kind: keyof typeof messages, operation?: string) {
  return {
    accepted_arguments: ["[OPERATION]", "--arguments <JSON>", "--timeout <SECONDS>", "--wake-timeout <SECONDS>"],
    available_commands: queryCatalogGuidance().available_operations,
    command: "healthmd query",
    error: "invalid_request",
    error_kind: kind,
    guidance: queryDiscovery(operation),
    help_command: "healthmd query --help",
    message: messages[kind],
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
