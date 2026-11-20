import { writeDesktopJson, type DesktopOutput } from "./json.js";
import { renderSchemaPresentation } from "./schema-presentation.js";
import { directCatalog } from "../generated/direct-catalog.js";
import { dataCatalog } from "../generated/data-catalog.js";
import { schemaHelpText } from "../generated/cli-help.js";
import { SchemaLookupError, toolCatalog } from "../operations/schema.js";

export type DesktopSchemaOutput = DesktopOutput;

const outputFlags = new Set(["--json", "--human"]);
const valueOptions = new Set(["--transport", "--device", "--port"]);
const uuid = "[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}";
const devicePattern = new RegExp(`^(?:[0-9a-fA-F]{32}|${uuid}|\\{${uuid}\\}|urn:uuid:${uuid})$`, "u");
const invalidValue = "One argument has an invalid value. Review its documented format and allowed values.";
const parserMessages = {
  invalid_subcommand: "That subcommand is not available. Choose one of the documented commands below.",
  invalid_value: invalidValue,
  value_validation: invalidValue,
  argument_conflict: "Two supplied arguments cannot be used together. Choose one documented request shape.",
  unknown_argument: "One argument is not recognized for this command. Review the accepted arguments below.",
  too_many_values: "One argument has the wrong number or form of values. Review the accepted syntax below.",
} as const;
type ParserFailure = keyof typeof parserMessages;

function validateOption(option: string, value: string): ParserFailure | undefined {
  if (option === "--transport") return value === "manual-ip" || value === "nearby" ? undefined : "invalid_value";
  if (option === "--port") return /^\+?[0-9]+$/u.test(value) && Number(value) <= 65_535 ? undefined : "value_validation";
  return devicePattern.test(value) ? undefined : "value_validation";
}

function splitOption(argument: string): [string, string | undefined] {
  const equals = argument.indexOf("=");
  return equals === -1 ? [argument, undefined] : [argument.slice(0, equals), argument.slice(equals + 1)];
}

function absentValue(next: string | undefined): ParserFailure {
  if (next === undefined || next === "--" || next.startsWith("-h")) return "invalid_value";
  const [option, value] = splitOption(next);
  const isSwitch = option === "--data" || option === "--help" || outputFlags.has(option);
  if (isSwitch) return value === undefined ? "invalid_value" : "too_many_values";
  return valueOptions.has(option) ? "invalid_value" : "unknown_argument";
}

function commandOffset(arguments_: readonly string[], start: number, word: string): number {
  for (let index = start; index < arguments_.length; index++) {
    const argument = arguments_[index]!;
    if (argument === word) return index;
    const [option, inlineValue] = splitOption(argument);
    if (outputFlags.has(option)) continue;
    if (!valueOptions.has(option)) return -1;
    const next = arguments_[index + 1];
    if (inlineValue === undefined && next !== undefined && next !== word) {
      const [nextOption] = splitOption(next);
      if (!outputFlags.has(nextOption) && !valueOptions.has(nextOption)) index++;
    }
  }
  return -1;
}

function parseSchemaArguments(arguments_: readonly string[]) {
  const group = commandOffset(arguments_, 0, "mcp");
  if (group === -1) return;
  const subcommand = commandOffset(arguments_, group + 1, "schema");
  if (subcommand === -1) return;
  const modes = new Set<string>();
  const seenHere = new Set<string>();
  let modeConflict = false;
  let tool: string | undefined;
  let toolOnly = false;
  let failure: ParserFailure | undefined;
  for (let index = 0; index < arguments_.length; index++) {
    if (index === group || index === subcommand) {
      seenHere.clear();
      continue;
    }
    const argument = arguments_[index]!;
    const [option, inlineValue] = splitOption(argument);
    if (!toolOnly && argument === "--") {
      toolOnly = true;
    } else if (!toolOnly && (option === "--data" || outputFlags.has(option))) {
      if (inlineValue !== undefined) failure = "too_many_values";
      else if (seenHere.has(option)) failure = "argument_conflict";
      else {
        seenHere.add(option);
        if (outputFlags.has(option)) {
          modes.add(option);
          modeConflict ||= seenHere.has("--json") && seenHere.has("--human");
        }
      }
    } else if (!toolOnly && (option === "--help" || argument.startsWith("-h"))) {
      if (option === "--help" && inlineValue !== undefined) failure = "too_many_values";
      else return { help: true } as const;
    } else if (!toolOnly && valueOptions.has(option)) {
      const next = arguments_[index + 1];
      const separate = next !== undefined && (next === "-" || !next.startsWith("-")) ? next : undefined;
      const value = inlineValue ?? separate;
      if (value === undefined) failure = next === "--" && index < subcommand ? "unknown_argument" : absentValue(next);
      // A root flag can consume "mcp" as its operand. Only the raw words
      // remain for the incumbent's error-guidance command label.
      else if (inlineValue === undefined && index + 1 === group) failure = "invalid_subcommand";
      else if (seenHere.has(option)) failure = "argument_conflict";
      else {
        failure = validateOption(option, value);
        seenHere.add(option);
        if (inlineValue === undefined) index++;
      }
    } else if ((!toolOnly && argument.startsWith("-") && argument !== "-") || tool !== undefined) {
      failure = "unknown_argument";
    } else {
      tool = argument;
    }
    if (failure !== undefined) break;
  }
  if (failure === undefined && modeConflict) failure = "argument_conflict";
  const outputModes = failure === undefined ? modes : new Set(arguments_);
  return { data: seenHere.has("--data"), tool, failure, json: outputModes.has("--json"), human: outputModes.has("--human") };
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
