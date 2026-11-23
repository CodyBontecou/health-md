import { parseScope, rootCommands, unsignedIntegerError, uuidPattern, type ParserError } from "./cli-option-parser.js";

const children = ["pair", "devices", "unpair", "reset-trust"] as const;
type DirectChild = typeof children[number];
export type DirectCommand = "direct" | DirectChild;

const pairFlags = new Map([
  ["--pairing-code", () => undefined],
  ["--android-pairing-code", () => undefined],
  ["--shared-pairing-code", () => undefined],
  ["--timeout", (value: string) => unsignedIntegerError(value, "18446744073709551615")],
] as const);
const resetFlags = new Map([["--confirm", undefined]]);
const uuid = (value: string) => uuidPattern.test(value) ? undefined : "value_validation";

function isChild(token: string | undefined): token is DirectChild {
  return children.some(child => child === token);
}

export function parseDirectCommand(argv: readonly string[]) {
  const commandAt = argv.findIndex(token => rootCommands.has(token));
  if (argv[commandAt] !== "direct") return;
  const errorCommand: DirectCommand = argv.slice(commandAt + 1).find(isChild) ?? "direct";
  const failure = (error: ParserError) => ({
    kind: "error" as const, command: errorCommand, error,
    json: argv.includes("--json"), human: argv.includes("--human"),
  });
  const help = (command: DirectCommand) => ({ kind: "help" as const, command });

  const root = parseScope(argv, "root", ["direct"]);
  if (root.kind === "help") {
    if (root.remainder?.[0] !== "direct" || root.remainder.length > 2) return;
    const child = root.remainder[1];
    return child === undefined ? help("direct") : isChild(child) ? help(child) : failure("invalid_subcommand");
  }
  if (root.kind === "error") return failure(root.error);
  if (root.subcommandOffset === undefined) return root.error === undefined ? undefined : failure(root.error);

  const branch = parseScope(argv.slice(root.subcommandOffset), "branch", children);
  if (branch.kind === "help") {
    if (branch.remainder === undefined || branch.remainder.length === 0) return help("direct");
    if (branch.remainder.length === 1 && isChild(branch.remainder[0])) return help(branch.remainder[0]);
    return failure("invalid_subcommand");
  }
  if (branch.kind === "error") return failure(branch.error);

  const child = isChild(branch.subcommand) ? branch.subcommand : undefined;
  const leaf = child !== undefined && branch.subcommandOffset !== undefined
    ? parseScope(argv.slice(root.subcommandOffset + branch.subcommandOffset), "leaf", [], {
        ...(child === "pair" ? { flags: pairFlags } : child === "reset-trust" ? { flags: resetFlags } : {}),
        ...(child === "unpair" ? { positional: uuid } : {}),
      })
    : undefined;
  if (leaf?.kind === "help") return help(child ?? "direct");
  if (leaf?.kind === "error") return failure(leaf.error);
  const error = leaf?.error ?? branch.error ?? root.error;
  if (error !== undefined) return failure(error);
  const flags = leaf?.options;
  if (flags?.has("--android-pairing-code") && flags.has("--shared-pairing-code")) return failure("argument_conflict");

  const command: DirectCommand = child ?? "direct";
  return {
    kind: "command" as const, command,
    json: flags?.has("--json") || branch.options.has("--json") || root.options.has("--json"),
    human: flags?.has("--human") || branch.options.has("--human") || root.options.has("--human"),
    transport: flags?.get("--transport") ?? branch.options.get("--transport") ?? root.options.get("--transport"),
    flags,
    position: leaf?.operation,
  };
}
