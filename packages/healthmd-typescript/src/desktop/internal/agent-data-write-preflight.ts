import { agentDataWrite } from "../../generated/cli-agent-data-write.js";
import { groupHelp } from "../../generated/cli-group-discovery.js";
import { writeDesktopJson, type DesktopOutput } from "../json.js";
import { messages, parseScope, rootCommands, type ParserError } from "./cli-option-parser.js";
import { writeCliError } from "./structured-presentation.js";

const children = ["import", "ingest", "ingest-serve"];
const requiredFlags = {
  import: ["--database", "--directory"],
  ingest: ["--database", "--manifest", "--artifact"],
} as const;
const pathValue = (value: string): ParserError | undefined => value.length === 0 ? "invalid_value" : undefined;

/** Validate local write commands without opening any configured path. */
export function runAgentDataWritePreflight(
  argv: readonly string[], output: DesktopOutput, isTerminal: boolean,
): 0 | 2 | undefined {
  const dataAt = argv.findIndex(token => rootCommands.has(token));
  const child = argv.slice(dataAt + 1).find(token => children.includes(token));
  if (argv[dataAt] !== "data" || (child !== "import" && child !== "ingest")) return;
  const guidance = agentDataWrite[child];

  function parserFailure(error: ParserError): 2 {
    const document = { ...guidance.parserTemplate, error_kind: error, message: messages[error] };
    if (!argv.includes("--json") && (argv.includes("--human") || isTerminal)) writeCliError(document, output);
    else writeDesktopJson(document, output);
    return 2;
  }

  function writeHelp(content: string = guidance.help): 0 | undefined {
    if (isTerminal) return;
    output.stdout.write(content);
    return 0;
  }

  const root = parseScope(argv, "root", ["data"]);
  if (root.kind === "error") return parserFailure(root.error);
  if (root.kind === "help") {
    if (root.remainder?.[0] !== "data" || root.remainder[1] !== child) return;
    return root.remainder.length === 2 ? writeHelp() : parserFailure("invalid_subcommand");
  }
  if (root.error !== undefined) return parserFailure(root.error);
  if (root.subcommandOffset === undefined) return;

  const branch = parseScope(argv.slice(root.subcommandOffset), "branch", children);
  if (branch.kind === "error") return parserFailure(branch.error);
  if (branch.kind === "help") {
    if (branch.flag !== undefined) return writeHelp(groupHelp.data);
    return branch.remainder?.length === 1 && branch.remainder[0] === child
      ? writeHelp() : parserFailure("invalid_subcommand");
  }
  if (branch.error !== undefined) return parserFailure(branch.error);
  if (branch.subcommandOffset === undefined || branch.subcommand !== child) return;

  const required = requiredFlags[child];
  const tail = argv.slice(root.subcommandOffset + branch.subcommandOffset);
  const leaf = parseScope(tail, "leaf", [], { flags: new Map(required.map(flag => [flag, pathValue])) });
  if (leaf.kind === "help") {
    const short = tail.find(token => token === "-h" || token === "--help") === "-h";
    return writeHelp(short ? guidance.shortHelp : guidance.help);
  }
  if (leaf.kind === "error") return parserFailure(leaf.error);
  if (leaf.error !== undefined) return parserFailure(leaf.error);
  if (required.some(flag => !leaf.options.has(flag))) return parserFailure("missing_required_argument");
}
