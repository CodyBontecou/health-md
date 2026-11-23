import { groupHelp } from "../../generated/cli-group-discovery.js";
import { writeDesktopJson, type DesktopOutput } from "../json.js";
import { writeOfflineLeafHelp } from "../offline-help.js";
import { messages, parseScope, rootCommands, unsignedIntegerError, type ParserError } from "./cli-option-parser.js";
import { writeCliError } from "./structured-presentation.js";

const flags = new Map<string, ((value: string) => ParserError | undefined) | undefined>([
  ["--skip-pairing", undefined],
  ["--pairing-timeout", value => unsignedIntegerError(value, "18446744073709551615")],
]);
const help = { command: "healthmd setup codex --help", description: "Review accepted arguments and examples." };
const envelope = {
  command: "healthmd setup codex",
  help_command: help.command,
  schema: "healthmd.cli_error",
  schema_version: 1,
  status: "failure",
};

/** Match native setup refusals before any filesystem, credential or pairing operation. */
export function runCodexSetupPreflight(
  argv: readonly string[], output: DesktopOutput, isTerminal: boolean,
): 0 | 1 | 2 | undefined {
  const setupAt = argv.findIndex(token => rootCommands.has(token));
  if (argv[setupAt] !== "setup" || !argv.slice(setupAt + 1).includes("codex")) return;

  function writeError(document: Parameters<typeof writeCliError>[0] & {
    readonly error_kind?: ParserError;
    readonly request_sent?: false;
  }) {
    if (!argv.includes("--json") && (argv.includes("--human") || isTerminal)) writeCliError(document, output);
    else writeDesktopJson(document, output);
  }

  function parserFailure(error: ParserError): 2 {
    writeError({
      ...envelope,
      accepted_arguments: ["--skip-pairing", "--pairing-timeout <SECONDS>"],
      error: "invalid_request",
      error_kind: error,
      message: messages[error],
      next_actions: [{
        command: help.command,
        description: "Review the accepted syntax, constraints, and examples, then retry with only documented arguments.",
      }],
      request_sent: false,
    });
    return 2;
  }

  function writeLeafHelp(): 0 | 2 | undefined {
    if (!isTerminal) return writeOfflineLeafHelp(["setup", "codex", "--help"], output);
  }

  const root = parseScope(argv, "root", ["setup"]);
  if (root.kind === "error") return parserFailure(root.error);
  if (root.kind === "help") {
    if (root.remainder?.[0] !== "setup" || root.remainder[1] !== "codex") return;
    return root.remainder.length === 2 ? writeLeafHelp() : parserFailure("invalid_subcommand");
  }
  if (root.error !== undefined) return parserFailure(root.error);
  if (root.subcommandOffset === undefined) return;

  const branch = parseScope(argv.slice(root.subcommandOffset), "branch", ["codex"]);
  if (branch.kind === "error") return parserFailure(branch.error);
  if (branch.kind === "help") {
    if (branch.flag !== undefined) {
      if (isTerminal) return;
      output.stdout.write(groupHelp.setup);
      return 0;
    }
    return branch.remainder?.length === 1 && branch.remainder[0] === "codex"
      ? writeLeafHelp() : parserFailure("invalid_subcommand");
  }
  if (branch.error !== undefined) return parserFailure(branch.error);
  if (branch.subcommandOffset === undefined) return;

  const leaf = parseScope(argv.slice(root.subcommandOffset + branch.subcommandOffset), "leaf", [], { flags });
  if (leaf.kind === "error") return parserFailure(leaf.error);
  if (leaf.kind === "help") return writeLeafHelp();
  if (leaf.error !== undefined) return parserFailure(leaf.error);

  const transport = leaf.options.get("--transport") ?? branch.options.get("--transport") ?? root.options.get("--transport");
  if (transport === "nearby") {
    writeError({
      ...envelope,
      error: "transport_unsupported",
      message: "Nearby uses Apple MultipeerConnectivity; use --transport manual-ip on the portable CLI",
      next_actions: [{
        command_template: "healthmd --transport manual-ip <COMMAND> [OPTIONS]",
        description: "Use the portable Manual IP/Tailscale transport.",
      }, help],
    });
    return 1;
  }
  const timeout = Number(leaf.options.get("--pairing-timeout") ?? 180);
  if (timeout < 10 || timeout > 600) {
    writeError({
      ...envelope,
      error: "invalid_request",
      message: "setup pairing timeout must be between 10 and 600 seconds",
      next_actions: [help],
      request_sent: false,
    });
    return 1;
  }
}
