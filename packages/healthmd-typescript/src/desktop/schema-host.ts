import { writeDesktopJson, type DesktopOutput } from "./json.js";
import { renderSchemaPresentation } from "./schema-presentation.js";
import { directCatalog } from "../generated/direct-catalog.js";
import { dataCatalog } from "../generated/data-catalog.js";
import { schemaHelpText } from "../generated/cli-help.js";
import { SchemaLookupError, toolCatalog } from "../operations/schema.js";

export type DesktopSchemaOutput = DesktopOutput;

const outputFlags = new Set(["--json", "--human"]);
const parserMessages = {
  argument_conflict: "Two supplied arguments cannot be used together. Choose one documented request shape.",
  unknown_argument: "One argument is not recognized for this command. Review the accepted arguments below.",
  too_many_values: "One argument has the wrong number or form of values. Review the accepted syntax below.",
} as const;
type ParserFailure = keyof typeof parserMessages;

function parseSchemaArguments(arguments_: readonly string[]) {
  const group = arguments_.findIndex((argument) => !outputFlags.has(argument));
  if (arguments_[group] !== "mcp") return;
  const subcommand = arguments_.findIndex((argument, index) => index > group && !outputFlags.has(argument));
  if (arguments_[subcommand] !== "schema") return;
  const seen = new Set<string>();
  let tool: string | undefined;
  let toolOnly = false;
  let failure: ParserFailure | undefined;
  for (const [index, argument] of arguments_.entries()) {
    if (index === group || index === subcommand) continue;
    const option = argument.split("=", 1)[0]!;
    if (!toolOnly && argument === "--") {
      toolOnly = true;
    } else if (!toolOnly && (option === "--data" || outputFlags.has(option))) {
      if (argument !== option) failure = "too_many_values";
      else if (seen.has(option)) failure = "argument_conflict";
      else seen.add(option);
    } else if (!toolOnly && (option === "--help" || argument.startsWith("-h"))) {
      if (option === "--help" && argument !== option) failure = "too_many_values";
      else return { help: true } as const;
    } else if (!toolOnly && ["--transport", "--device", "--port"].includes(option)) {
      // Qualify value-taking global options separately.
      return;
    } else if ((!toolOnly && argument.startsWith("-") && argument !== "-") || tool !== undefined) {
      failure = "unknown_argument";
    } else {
      tool = argument;
    }
    if (failure !== undefined) break;
  }
  if (failure === undefined && seen.has("--json") && seen.has("--human")) failure = "argument_conflict";
  const modes = failure === undefined ? seen : new Set(arguments_);
  return { data: seen.has("--data"), tool, failure, json: modes.has("--json"), human: modes.has("--human") };
}

/** Execute the offline schema command through injected standard streams. */
export function runOfflineSchemaCli(arguments_: readonly string[], output: DesktopOutput): 0 | 1 | 2 {
  const parsed = parseSchemaArguments(arguments_);
  if (parsed === undefined) {
    output.stderr.write("Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n");
    return 2;
  }
  if ("help" in parsed) {
    output.stdout.write(schemaHelpText);
    return 0;
  }

  const command = "healthmd mcp schema";
  const help = command + " --help";
  const errorDocument = (message: string, description: string) => ({
    command, error: "invalid_request", help_command: help, message,
    next_actions: [{ command: help, description }], request_sent: false,
    schema: "healthmd.cli_error", schema_version: 1, status: "failure",
  });
  const terminal = "isTTY" in output.stdout && output.stdout.isTTY === true;
  const human = !parsed.json && (parsed.human || terminal);
  if (parsed.failure !== undefined) {
    const message = parserMessages[parsed.failure];
    const description = "Review the accepted syntax, constraints, and examples, then retry with only documented arguments.";
    const acceptedArguments = ["[--data]", "[TOOL]"];
    if (human) output.stdout.write(renderSchemaPresentation(undefined, output.presentation,
      { message, description, acceptedArguments }));
    else writeDesktopJson({
      ...errorDocument(message, description),
      accepted_arguments: acceptedArguments, error_kind: parsed.failure,
    }, output);
    return 2;
  }

  try {
    const catalog = toolCatalog(parsed.data ? dataCatalog : directCatalog, parsed.tool, parsed.data ? "data_read_only" : "local_direct");
    if (human) output.stdout.write(renderSchemaPresentation(catalog, output.presentation));
    else writeDesktopJson(catalog, output);
    return 0;
  } catch (error: unknown) {
    if (!(error instanceof SchemaLookupError)) throw error;
    if (human) output.stdout.write(renderSchemaPresentation(undefined, output.presentation,
      { message: error.message, description: "Review accepted arguments and examples." }));
    else writeDesktopJson(errorDocument(error.message, "Review accepted arguments and examples."), output);
    return 1;
  }
}
