import { groupGuidance, groupHelp } from "../../generated/cli-group-discovery.js";
import { writeDesktopJson, type DesktopOutput } from "../json.js";
import { messages, parseScope, rootCommands, type ParserError } from "./cli-option-parser.js";
import { renderGuidance, writeCliError } from "./structured-presentation.js";

const children = {
  data: ["import", "ingest", "ingest-serve"],
  mcp: ["serve", "serve-read-only", "serve-data", "schema", "serve-http"],
  setup: ["codex"],
} as const;

type Group = keyof typeof children;

function isGroup(token: string | undefined): token is Group {
  return token !== undefined && Object.hasOwn(children, token);
}

/** Serve group-level discovery before the router can consult a native host capability. */
export function runDesktopGroupDiscovery(
  argv: readonly string[], output: DesktopOutput, isTerminal: boolean,
): 0 | 2 | undefined {
  const groupAt = argv.findIndex(token => rootCommands.has(token));
  const group = argv[groupAt];
  if (!isGroup(group)) return;
  const guidance = groupGuidance[group];
  const helpText = groupHelp[group];

  function writeHelp(): 0 {
    output.stdout.write(helpText);
    return 0;
  }

  function writeError(error: ParserError): 2 {
    const help = guidance.command + " --help";
    const document = {
      accepted_arguments: [],
      available_commands: guidance.available_commands,
      command: guidance.command,
      error: "invalid_request",
      error_kind: error,
      guidance,
      help_command: help,
      message: messages[error],
      next_actions: [{
        command: help,
        description: "Review the accepted syntax, constraints, and examples, then retry with only documented arguments.",
      }],
      request_sent: false,
      schema: "healthmd.cli_error",
      schema_version: 1,
      status: "failure",
    };
    if (!argv.includes("--json") && (argv.includes("--human") || isTerminal)) writeCliError(document, output);
    else writeDesktopJson(document, output);
    return 2;
  }

  const supportedChildren: readonly string[] = children[group];
  const tail = argv.slice(groupAt + 1);
  if (tail.some(token => supportedChildren.includes(token))) return;

  const root = parseScope(argv, "root", [group]);
  if (root.kind === "help") {
    if (root.remainder?.[0] !== group) return;
    return root.remainder.length === 1 ? writeHelp() : writeError("invalid_subcommand");
  }
  if (root.kind === "error") return writeError(root.error);
  if (root.subcommandOffset === undefined) return root.error === undefined ? undefined : writeError(root.error);

  const branch = parseScope(argv.slice(root.subcommandOffset), "branch", supportedChildren);
  if (branch.kind === "help") {
    return branch.remainder?.length ? writeError("invalid_subcommand") : writeHelp();
  }
  if (branch.kind === "error") return writeError(branch.error);
  const error = branch.error ?? root.error;
  if (error !== undefined) return writeError(error);
  const json = root.options.has("--json") || branch.options.has("--json");
  const human = root.options.has("--human") || branch.options.has("--human") || isTerminal;
  if (!json && human) output.stdout.write(renderGuidance(guidance, output.presentation));
  else writeDesktopJson(guidance, output);
  return 0;
}
