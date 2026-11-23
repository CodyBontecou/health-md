import { writeInvalidRequest } from "./internal/structured-presentation.js";
import { writeDesktopJson, type DesktopOutput } from "./json.js";
import { isQueryOperation, queryCatalogGuidance, queryDiscovery } from "./query-discovery.js";

const messages = {
  argument_conflict: "Two supplied arguments cannot be used together. Choose one documented request shape.",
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
const flagChecks = new Map<string, ValueCheck | undefined>([
  ["--arguments", () => undefined],
  ["--timeout", value => unsignedIntegerError(value, "18446744073709551615")],
  ["--wake-timeout", value => unsignedIntegerError(value, "18446744073709551615")],
  ["--port", value => unsignedIntegerError(value, "65535")],
  ["--device", value => uuidPattern.test(value) ? undefined : "value_validation"],
  ["--transport", value => value === "manual-ip" || value === "nearby" ? undefined : "invalid_value"],
  ["--no-wake", undefined],
  ["--json", undefined],
  ["--human", undefined],
  ["--help", undefined],
]);

function unsignedIntegerError(value: string, maximum: string): ParserError | undefined {
  if (!/^\+?[0-9]+$/.test(value)) return "value_validation";
  const digits = value.replace(/^\+?0*/, "");
  if (digits.length > maximum.length || (digits.length === maximum.length && digits > maximum)) {
    return "value_validation";
  }
}

export function queryArgumentConflict(operation: string | undefined) {
  return queryParserError("argument_conflict", operation);
}

export function offlineQueryParseFailure(arguments_: readonly string[]) {
  const queryIndex = arguments_[0] === "--json" || arguments_[0] === "--human" ? 1 : 0;
  if (arguments_[queryIndex] !== "query") return undefined;
  const kind = queryOptionError(arguments_.slice(queryIndex + 1));
  if (kind !== undefined) return queryParserError(kind, arguments_.find(isQueryOperation));
}

export function runQueryParseFailure(
  arguments_: readonly string[], output: DesktopOutput, isTerminal: boolean,
): 2 | undefined {
  const failure = offlineQueryParseFailure(arguments_);
  if (failure === undefined) return;
  // Rust selects the parser error format from raw argv, even when parsing fails.
  if (!arguments_.includes("--json") && (isTerminal || arguments_.includes("--human"))) {
    writeInvalidRequest(failure, output);
  } else {
    writeDesktopJson(failure, output);
  }
  return 2;
}

function queryOptionError(arguments_: readonly string[]): ParserError | undefined {
  const seen = new Set<string>();
  let positional = false;
  let trailing = false;
  let pending: { flag: string; check: ValueCheck; value?: string } | undefined;

  function validate(flag: string, check: ValueCheck, value: string | undefined): ParserError | undefined {
    if (value === undefined) return "invalid_value";
    if (seen.has(flag)) return "argument_conflict";
    seen.add(flag);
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

  for (const token of arguments_) {
    if (!trailing && token === "--") {
      trailing = true;
      continue;
    }
    if (!trailing && token.startsWith("-") && token !== "-") {
      const equals = token.indexOf("=");
      const flag = token.startsWith("-h") ? "--help" : equals < 0 ? token : token.slice(0, equals);
      if (!flagChecks.has(flag)) return "unknown_argument";
      const check = flagChecks.get(flag);
      if (check === undefined && equals >= 0 && token.startsWith("--")) return "too_many_values";
      const previousError = flushPending();
      if (previousError !== undefined) return previousError;
      if (flag === "--help") return undefined;
      if (check === undefined) {
        if (seen.has(flag)) return "argument_conflict";
        seen.add(flag);
      } else if (equals >= 0) {
        const error = validate(flag, check, token.slice(equals + 1));
        if (error !== undefined) return error;
      } else {
        pending = { flag, check };
      }
      continue;
    }

    if (!trailing && pending !== undefined && pending.value === undefined) {
      pending.value = token;
    } else {
      if (positional) return "unknown_argument";
      const error = flushPending();
      if (error !== undefined) return error;
      positional = true;
    }
  }
  return flushPending() ?? (seen.has("--json") && seen.has("--human") ? "argument_conflict" : undefined);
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
