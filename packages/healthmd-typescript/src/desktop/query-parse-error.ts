import { isQueryOperation, queryCatalogGuidance, queryDiscovery } from "./query-discovery.js";
import { messages, parseScope, rootCommands, type ParserError } from "./internal/cli-option-parser.js";
import { queryHelpText, rootHelpText } from "../generated/cli-help.js";

export function parseOfflineQuery(arguments_: readonly string[]) {
  if (arguments_.find(token => rootCommands.has(token)) !== "query") return;
  const failure = (kind: ParserError) => ({
    kind: "error" as const, document: queryParserError(kind, arguments_.find(isQueryOperation)),
    json: arguments_.includes("--json"), human: arguments_.includes("--human"),
  });
  const root = parseScope(arguments_, "root", ["query"]);
  if (root.kind === "help") {
    if (root.flag === "--help" || root.remainder?.length === 0) {
      return { kind: "help" as const, text: rootHelpText };
    }
    if (root.remainder?.length === 1 && root.remainder[0] === "query") {
      return { kind: "help" as const, text: queryHelpText };
    }
    return;
  }
  if (root.kind === "error") return failure(root.error);
  if (root.subcommandOffset === undefined) return root.error === undefined ? undefined : failure(root.error);

  const query = parseScope(arguments_.slice(root.subcommandOffset), "query");
  if (query.kind === "help") return { kind: "help" as const, text: queryHelpText };
  if (query.kind === "error") return failure(query.error);
  // Clap parses and validates the subcommand before finalizing the pending root value.
  const error = query.error ?? root.error;
  if (error !== undefined) return failure(error);
  const modes = {
    json: root.options.has("--json") || query.options.has("--json"),
    human: root.options.has("--human") || query.options.has("--human"),
  };
  const argumentText = query.options.get("--arguments");
  if (query.operation !== undefined && typeof argumentText === "string") {
    return {
      kind: "invocation" as const, operation: query.operation, argumentText,
      transport: query.options.get("--transport") ?? root.options.get("--transport"),
      timeout: query.options.get("--timeout"), wakeTimeout: query.options.get("--wake-timeout"),
      ...modes,
    };
  }
  return {
    kind: "discovery" as const, operation: query.operation, ...modes,
  };
}

function queryParserError(kind: ParserError, operation?: string) {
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
