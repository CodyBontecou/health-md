import { agentDataServe } from "../../generated/cli-agent-data-serve.js";
import { groupHelp } from "../../generated/cli-group-discovery.js";
import { writeDesktopJson, type DesktopOutput } from "../json.js";
import { messages, parseScope, rootCommands, type ParserError } from "./cli-option-parser.js";
import { writeCliError } from "./structured-presentation.js";

const backings = ["--directory", "--database", "--object-store-url"] as const;
const children = ["serve", "serve-read-only", "serve-data", "schema"];
const pathValue = (value: string): ParserError | undefined => value.length === 0 ? "invalid_value" : undefined;
const flags = new Map<string, (value: string) => ParserError | undefined>([
  ["--directory", pathValue], ["--database", pathValue], ["--grant", pathValue], ["--index", pathValue],
  ["--object-store-url", () => undefined], ["--bucket", () => undefined], ["--prefix", () => undefined],
  ["--serve-transport", value => value === "stdio" ? undefined : "invalid_value"],
]);

/** Default-feature CLI validation. Configured paths never enter the preview's private lease. */
export function runAgentDataServePreflight(
  argv: readonly string[], output: DesktopOutput, isTerminal: boolean,
): 0 | 2 | undefined {
  const mcpAt = argv.findIndex(token => rootCommands.has(token));
  const child = argv.slice(mcpAt + 1).find(token => children.includes(token));
  if (argv[mcpAt] !== "mcp" || child !== "serve-data") return;

  function parserFailure(error: ParserError): 2 {
    const document = { ...agentDataServe.parserTemplate, error_kind: error, message: messages[error] };
    if (!argv.includes("--json") && (argv.includes("--human") || isTerminal)) writeCliError(document, output);
    else writeDesktopJson(document, output);
    return 2;
  }

  function writeHelp(content: string = agentDataServe.help): 0 | undefined {
    if (isTerminal) return;
    output.stdout.write(content);
    return 0;
  }

  const root = parseScope(argv, "root", ["mcp"]);
  if (root.kind === "error") return parserFailure(root.error);
  if (root.kind === "help") {
    if (root.remainder?.[0] !== "mcp" || root.remainder[1] !== "serve-data") return;
    return root.remainder.length === 2 ? writeHelp() : parserFailure("invalid_subcommand");
  }
  if (root.error !== undefined) return parserFailure(root.error);
  if (root.subcommandOffset === undefined) return;

  const branch = parseScope(argv.slice(root.subcommandOffset), "branch", children);
  if (branch.kind === "error") return parserFailure(branch.error);
  if (branch.kind === "help") {
    if (branch.flag !== undefined) return writeHelp(groupHelp.mcp);
    return branch.remainder?.length === 1 && branch.remainder[0] === "serve-data"
      ? writeHelp() : parserFailure("invalid_subcommand");
  }
  if (branch.error !== undefined) return parserFailure(branch.error);
  if (branch.subcommandOffset === undefined || branch.subcommand !== "serve-data") return;

  const tail = argv.slice(root.subcommandOffset + branch.subcommandOffset);
  const leaf = parseScope(tail, "leaf", [], { flags });
  if (leaf.kind === "help") {
    const short = tail.find(token => token === "-h" || token === "--help") === "-h";
    return writeHelp(short ? agentDataServe.shortHelp : agentDataServe.help);
  }
  if (leaf.kind === "error") return parserFailure(leaf.error);
  if (leaf.error !== undefined) return parserFailure(leaf.error);

  const options = leaf.options;
  const selected = backings.filter(flag => options.has(flag));
  if (selected.length > 1) return parserFailure("argument_conflict");
  if (selected.length === 0 || !options.has("--grant")) return parserFailure("missing_required_argument");

  const backing = selected[0];
  const message = backing !== "--object-store-url" && (options.has("--bucket") || options.has("--prefix"))
    ? "--bucket and --prefix apply only to --object-store-url backing"
    : backing === "--database" && options.has("--index")
      ? "--index applies only to --directory and --object-store-url backing; the database store owns its index internally"
      : backing === "--object-store-url" && !options.has("--bucket")
        ? "--object-store-url requires --bucket" : undefined;
  if (message === undefined) return;
  output.stderr.write(`healthmd: ${message}\n`);
  return 2;
}
