import { isQueryOperation, queryCatalogGuidance, queryDiscovery } from "./query-discovery.js";

const messages = {
  argument_conflict: "Two supplied arguments cannot be used together. Choose one documented request shape.",
  invalid_subcommand: "That subcommand is not available. Choose one of the documented commands below.",
  invalid_value: "One argument has an invalid value. Review its documented format and allowed values.",
  too_many_values: "One argument has the wrong number or form of values. Review the accepted syntax below.",
  unknown_argument: "One argument is not recognized for this command. Review the accepted arguments below.",
  value_validation: "One argument has an invalid value. Review its documented format and allowed values.",
};

type ParserError = keyof typeof messages;
type ValueCheck = (value: string) => ParserError | undefined;

const hyphenatedUuid = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const uuidPattern = new RegExp(
  `^(?:[0-9a-fA-F]{32}|${hyphenatedUuid}|\\{${hyphenatedUuid}\\}|urn:uuid:${hyphenatedUuid})$`,
);
const globalFlags: readonly (readonly [string, ValueCheck | undefined])[] = [
  ["--port", value => unsignedIntegerError(value, "65535")],
  ["--device", value => uuidPattern.test(value) ? undefined : "value_validation"],
  ["--transport", value => value === "manual-ip" || value === "nearby" ? undefined : "invalid_value"],
  ["--json", undefined],
  ["--human", undefined],
  ["--help", undefined],
];
const rootFlags = new Map([...globalFlags, ["--version", undefined] as const]);
const queryFlags = new Map<string, ValueCheck | undefined>([
  ...globalFlags,
  ["--arguments", () => undefined],
  ["--timeout", value => unsignedIntegerError(value, "18446744073709551615")],
  ["--wake-timeout", value => unsignedIntegerError(value, "18446744073709551615")],
  ["--no-wake", undefined],
]);
// Native guidance uses the first command word in raw argv, independently of parsing.
const rootCommands = new Set(["status", "export", "extract", "query", "resume", "cancel", "data", "direct", "mcp", "setup"]);
type ScopeResult =
  | { kind: "error"; error: ParserError }
  | { kind: "help" }
  | { kind: "options"; options: ReadonlyMap<string, string | true>; operation: string | undefined; error: ParserError | undefined;
      queryOffset?: number };

function unsignedIntegerError(value: string, maximum: string): ParserError | undefined {
  if (!/^\+?[0-9]+$/.test(value)) return "value_validation";
  const digits = value.replace(/^\+?0*/, "");
  if (digits.length > maximum.length || (digits.length === maximum.length && digits > maximum)) {
    return "value_validation";
  }
}

export function parseOfflineQuery(arguments_: readonly string[]) {
  if (arguments_.find(token => rootCommands.has(token)) !== "query") return;
  const failure = (kind: ParserError) => ({
    kind: "error" as const, document: queryParserError(kind, arguments_.find(isQueryOperation)),
    json: arguments_.includes("--json"), human: arguments_.includes("--human"),
  });
  const root = parseScope(arguments_, "root");
  if (root.kind === "help") return;
  if (root.kind === "error") return failure(root.error);
  if (root.queryOffset === undefined) return root.error === undefined ? undefined : failure(root.error);

  const query = parseScope(arguments_.slice(root.queryOffset), "query");
  if (query.kind === "help") return;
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

function parseScope(arguments_: readonly string[], scope: "root" | "query"): ScopeResult {
  const flagChecks = scope === "root" ? rootFlags : queryFlags;
  const options = new Map<string, string | true>();
  let operation: string | undefined;
  let trailing = false;
  let pending: { flag: string; check: ValueCheck; value?: string } | undefined;
  const failure = (error: ParserError): ScopeResult => ({ kind: "error", error });

  function validate(flag: string, check: ValueCheck, value: string | undefined): ParserError | undefined {
    if (value === undefined) return "invalid_value";
    if (options.has(flag)) return "argument_conflict";
    options.set(flag, value);
    return check(value);
  }

  // Clap resolves a detached value at the next recognized argument or at end of input.
  // A lexical error can take precedence while that value is pending.
  function flushPending(): ParserError | undefined {
    if (pending === undefined) return undefined;
    const { flag, check, value } = pending;
    pending = undefined;
    return validate(flag, check, value);
  }

  function finish() {
    const error = flushPending() ?? (options.has("--json") && options.has("--human") ? "argument_conflict" : undefined);
    return { kind: "options" as const, options, operation, error };
  }

  for (const [index, token] of arguments_.entries()) {
    if (scope === "root" && !trailing && (pending === undefined || pending.value !== undefined)) {
      if (token === "query") return { ...finish(), queryOffset: index + 1 };
      if (token === "help") return { kind: "help" };
    }
    if (!trailing && token === "--") {
      trailing = true;
      continue;
    }
    if (!trailing && token.startsWith("-") && token !== "-") {
      const equals = token.indexOf("=");
      const flag = token.startsWith("-h") ? "--help" : scope === "root" && token.startsWith("-V")
        ? "--version" : equals < 0 ? token : token.slice(0, equals);
      if (!flagChecks.has(flag)) return failure("unknown_argument");
      const check = flagChecks.get(flag);
      if (check === undefined && equals >= 0 && token.startsWith("--")) return failure("too_many_values");
      const previousError = flushPending();
      if (previousError !== undefined) return failure(previousError);
      if (flag === "--help" || flag === "--version") return { kind: "help" };
      if (check === undefined) {
        if (options.has(flag)) return failure("argument_conflict");
        options.set(flag, true);
      } else if (equals >= 0) {
        const error = validate(flag, check, token.slice(equals + 1));
        if (error !== undefined) return failure(error);
      } else {
        pending = { flag, check };
      }
      continue;
    }

    if (!trailing && pending !== undefined && pending.value === undefined) {
      pending.value = token;
    } else {
      if (scope === "root") {
        return failure(trailing && (rootCommands.has(token) || token === "help")
          ? "unknown_argument" : "invalid_subcommand");
      }
      if (operation !== undefined) return failure("unknown_argument");
      const error = flushPending();
      if (error !== undefined) return failure(error);
      operation = token;
    }
  }
  return finish();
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
