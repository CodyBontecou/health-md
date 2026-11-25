export const messages = {
  argument_conflict: "Two supplied arguments cannot be used together. Choose one documented request shape.",
  invalid_subcommand: "That subcommand is not available. Choose one of the documented commands below.",
  invalid_value: "One argument has an invalid value. Review its documented format and allowed values.",
  missing_required_argument: "The command is incomplete. Add one of the required arguments or subcommands shown below.",
  too_many_values: "One argument has the wrong number or form of values. Review the accepted syntax below.",
  unknown_argument: "One argument is not recognized for this command. Review the accepted arguments below.",
  value_validation: "One argument has an invalid value. Review its documented format and allowed values.",
};

export type ParserError = keyof typeof messages;
type ValueCheck = (value: string) => ParserError | undefined;

const hyphenatedUuid = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
export const uuidPattern = new RegExp(
  `^(?:[0-9a-fA-F]{32}|${hyphenatedUuid}|\\{${hyphenatedUuid}\\}|urn:uuid:${hyphenatedUuid})$`,
);

/** Convert an already validated CLI UUID to its canonical form. */
export function normalizeUuid(value: string): string {
  const digits = value.replace(/^(?:urn:uuid:|\{)|\}$|-/gu, "").toLowerCase();
  return digits.replace(/^(........)(....)(....)(....)(............)$/u, "$1-$2-$3-$4-$5");
}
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
export const rootCommands = new Set(["status", "export", "extract", "query", "resume", "cancel", "data", "direct", "mcp", "setup"]);
type ScopeResult =
  | { kind: "error"; error: ParserError }
  | { kind: "help"; remainder?: readonly string[]; flag?: "--help" | "--version"; short?: true }
  | { kind: "options"; options: ReadonlyMap<string, string | true>; operation: string | undefined; error: ParserError | undefined;
      repeated: ReadonlyMap<string, readonly string[]>; subcommand?: string; subcommandOffset?: number };

export function unsignedIntegerError(value: string, maximum: string): ParserError | undefined {
  if (!/^\+?[0-9]+$/.test(value)) return "value_validation";
  const digits = value.replace(/^\+?0*/, "");
  if (digits.length > maximum.length || (digits.length === maximum.length && digits > maximum)) {
    return "value_validation";
  }
}

const nestedFlags = new Map(globalFlags);
export function parseScope(
  arguments_: readonly string[], scope: "root" | "query" | "branch" | "leaf" | "launcher",
  subcommands: readonly string[] = [],
  overrides: {
    readonly flags?: ReadonlyMap<string, ValueCheck | undefined>;
    readonly positional?: ValueCheck;
    readonly repeatable?: ReadonlySet<string>;
    readonly aliases?: ReadonlyMap<string, string>;
  } = {},
): ScopeResult {
  const flagChecks = scope === "root" ? rootFlags : scope === "query" ? queryFlags :
    scope === "launcher" ? overrides.flags ?? new Map() :
    overrides.flags === undefined ? nestedFlags : new Map([...nestedFlags, ...overrides.flags]);
  const options = new Map<string, string | true>();
  const repeated = new Map<string, string[]>();
  let operation: string | undefined;
  let positionalError: ParserError | undefined;
  let trailing = false;
  let pending: { flag: string; check: ValueCheck; value?: string } | undefined;
  const failure = (error: ParserError): ScopeResult => ({ kind: "error", error });

  function validate(flag: string, check: ValueCheck, value: string | undefined): ParserError | undefined {
    if (value === undefined) return "invalid_value";
    if (options.has(flag) && !overrides.repeatable?.has(flag)) return "argument_conflict";
    options.set(flag, value);
    if (overrides.repeatable?.has(flag)) {
      const previous = repeated.get(flag);
      if (previous === undefined) repeated.set(flag, [value]);
      else previous.push(value);
    }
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
    const error = flushPending() ?? positionalError ??
      (options.has("--json") && options.has("--human") ? "argument_conflict" : undefined);
    return { kind: "options" as const, options, operation, error, repeated };
  }

  for (const [index, token] of arguments_.entries()) {
    if (subcommands.length !== 0 && !trailing && (pending === undefined || pending.value !== undefined)) {
      if (subcommands.includes(token)) return { ...finish(), subcommand: token, subcommandOffset: index + 1 };
      if (token === "help") {
        const remainder = arguments_.slice(index + 1);
        const target = remainder[0];
        if (scope === "root" && target !== undefined && target !== "help" && !rootCommands.has(target)) {
          return failure("invalid_subcommand");
        }
        return { kind: "help", remainder };
      }
    }
    if (!trailing && token === "--") {
      trailing = true;
      continue;
    }
    if (!trailing && token.startsWith("-") && token !== "-") {
      const equals = token.indexOf("=");
      const supplied = token.startsWith("-h") ? "--help" : (scope === "root" || scope === "launcher") && token.startsWith("-V")
        ? "--version" : equals < 0 ? token : token.slice(0, equals);
      const flag = overrides.aliases?.get(supplied) ?? supplied;
      if (!flagChecks.has(flag)) return failure("unknown_argument");
      const check = flagChecks.get(flag);
      if (check === undefined && equals >= 0 && token.startsWith("--")) return failure("too_many_values");
      const previousError = flushPending() ?? positionalError;
      if (previousError !== undefined) return failure(previousError);
      if (flag === "--help" || flag === "--version") {
        return flag === "--help" && token.startsWith("-h") ? { kind: "help", flag, short: true } : { kind: "help", flag };
      }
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
      if (scope === "branch") return failure(trailing ? "unknown_argument" : "invalid_subcommand");
      if (scope === "launcher" || (scope === "leaf" && overrides.positional === undefined)) return failure("unknown_argument");
      if (operation !== undefined) return failure("unknown_argument");
      const error = flushPending();
      if (error !== undefined) return failure(error);
      operation = token;
      // Clap resolves positional values at the next recognized argument or at end of input.
      positionalError = overrides.positional?.(token);
    }
  }
  return finish();
}
