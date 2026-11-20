import { writeDesktopJson, type DesktopOutput } from "./json.js";
import { renderSchemaPresentation } from "./schema-presentation.js";
import { directCatalog } from "../generated/direct-catalog.js";
import { dataCatalog } from "../generated/data-catalog.js";
import { SchemaLookupError, toolCatalog } from "../operations/schema.js";

export type DesktopSchemaOutput = DesktopOutput;

/** Execute the offline schema command through injected standard streams. */
export function runOfflineSchemaCli(arguments_: readonly string[], output: DesktopOutput): 0 | 1 | 2 {
  const jsonFlags = arguments_.filter((argument) => argument === "--json").length;
  const humanFlags = arguments_.filter((argument) => argument === "--human").length;
  const positional = arguments_.filter((argument) => argument !== "--json" && argument !== "--human");
  const schemaArguments = positional.slice(2);
  const dataFlags = schemaArguments.filter((argument) => argument === "--data");
  const toolArguments = schemaArguments.filter((argument) => argument !== "--data");
  if (jsonFlags > 1 || humanFlags > 1 || dataFlags.length > 1 || toolArguments.length > 1 ||
      positional[0] !== "mcp" || positional[1] !== "schema" ||
      toolArguments.some((argument) => argument.startsWith("-"))) {
    output.stderr.write("Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n");
    return 2;
  }

  const command = "healthmd mcp schema";
  const help = command + " --help";
  const errorDocument = (message: string, description: string) => ({
    command, error: "invalid_request", help_command: help, message,
    next_actions: [{ command: help, description }], request_sent: false,
    schema: "healthmd.cli_error", schema_version: 1, status: "failure",
  });
  if (jsonFlags && humanFlags) {
    writeDesktopJson({
      ...errorDocument(
        "Two supplied arguments cannot be used together. Choose one documented request shape.",
        "Review the accepted syntax, constraints, and examples, then retry with only documented arguments.",
      ),
      accepted_arguments: ["[--data]", "[TOOL]"], error_kind: "argument_conflict",
    }, output);
    return 2;
  }

  const terminal = "isTTY" in output.stdout && output.stdout.isTTY === true;
  const human = !jsonFlags && (humanFlags > 0 || terminal);
  try {
    const data = dataFlags.length === 1;
    const catalog = toolCatalog(data ? dataCatalog : directCatalog, toolArguments[0], data ? "data_read_only" : "local_direct");
    if (human) output.stdout.write(renderSchemaPresentation(catalog, output.presentation));
    else writeDesktopJson(catalog, output);
    return 0;
  } catch (error: unknown) {
    if (!(error instanceof SchemaLookupError)) throw error;
    if (human) output.stdout.write(renderSchemaPresentation(undefined, output.presentation, error.message));
    else writeDesktopJson(errorDocument(error.message, "Review accepted arguments and examples."), output);
    return 1;
  }
}
