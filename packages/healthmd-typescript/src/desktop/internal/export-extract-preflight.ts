import { exportExtract } from "../../generated/cli-export-extract.js";
import { ExportSelectionError, normalizeExtractSelection } from "../../operations/direct-export-selection.js";
import { writeDesktopJson, type DesktopOutput } from "../json.js";
import { messages, parseScope, rootCommands, unsignedIntegerError, type ParserError } from "./cli-option-parser.js";
import { renderGuidance, writeCliError } from "./structured-presentation.js";

const repeatable = new Set(["--metric", "--category", "--object", "--field", "--source"]);
const dateModes = ["--yesterday", "--last", "--from", "--all"];
const aliases = new Map([["--use-iphone-settings", "--use-device-settings"]]);
const stringValue = () => undefined;
const pathValue = (value: string) => value === "" ? "invalid_value" : undefined;
const u64 = (value: string) => unsignedIntegerError(value, "18446744073709551615");
const oneOf = (...possible: string[]) => (value: string) => possible.includes(value) ? undefined : "invalid_value";
const commonFlags = new Map<string, ((value: string) => ParserError | undefined) | undefined>([
  ["--yesterday", undefined], ["--last", value => unsignedIntegerError(value, "4294967295")],
  ["--from", stringValue], ["--to", stringValue], ["--all", undefined],
  ...Array.from(repeatable, flag => [flag, stringValue] as const),
  ["--all-metrics", undefined], ["--detail", oneOf("summary", "lossless")],
  ["--allow-partial", undefined], ["--output", pathValue],
  ["--timeout", u64], ["--wake-timeout", u64], ["--no-wake", undefined],
]);
const flags = {
  export: new Map([
    ...commonFlags, ["--raw", undefined], ["--full-corpus", undefined], ["--destination", pathValue],
    ["--use-device-settings", undefined], ["--profile", stringValue],
    ["--provider", stringValue], ["--raw-format", oneOf("json", "ndjson")],
  ]),
  extract: new Map([...commonFlags, ["--format", oneOf("json", "jsonl")]]),
};

function constraintError(options: ReadonlyMap<string, string | true>): ParserError | undefined {
  const dateCount = Number(options.has("--yesterday")) + Number(options.has("--last")) +
    Number(options.has("--from") || options.has("--to")) + Number(options.has("--all"));
  if (dateCount > 1 || (options.has("--all-metrics") && (options.has("--metric") || options.has("--category")))) {
    return "argument_conflict";
  }
  if (options.has("--from") !== options.has("--to") || (options.has("--full-corpus") && !options.has("--raw"))) {
    return "missing_required_argument";
  }
}

/** Present offline guidance and preflight failures before an incumbent export or extraction can run. */
export function runExportExtractPreflight(
  argv: readonly string[], output: DesktopOutput, isTerminal: boolean,
): 0 | 1 | 2 | undefined {
  const root = parseScope(argv, "root", [...rootCommands]);
  const selected = root.kind === "help" ? root.remainder?.[0]
    : root.kind === "error" ? argv.find(token => rootCommands.has(token)) : root.subcommand;
  if (selected !== "export" && selected !== "extract") return;
  const command = "healthmd " + selected;
  const helpText = exportExtract.help[selected];
  const guide = exportExtract.guidance[selected];
  const parser = exportExtract.parser[selected];
  const reference = { ...guide, message: parser.reference_message, missing: [] };
  const help = { command: command + " --help", description: "Review accepted arguments and examples." };
  const envelope = { command, help_command: help.command, schema: "healthmd.cli_error", schema_version: 1, status: "failure" };
  function showHelp(): 0 {
    output.stdout.write(helpText);
    return 0;
  }
  function showError<Document extends Parameters<typeof writeCliError>[0]>(document: Document) {
    if (!argv.includes("--json") && (argv.includes("--human") || isTerminal)) writeCliError(document, output);
    else writeDesktopJson(document, output);
  }
  function parserFailure(error: ParserError): 2 {
    showError({
      ...envelope, error: "invalid_request", error_kind: error, message: messages[error],
      accepted_arguments: parser.accepted_arguments, request_sent: false, guidance: reference,
      next_actions: [{ command: help.command,
        description: "Review the accepted syntax, constraints, and examples, then retry with only documented arguments." }],
    });
    return 2;
  }

  if (root.kind === "help") return root.remainder?.length === 1 ? showHelp() : parserFailure("invalid_subcommand");
  if (root.kind === "error") return parserFailure(root.error);
  const leaf = parseScope(argv.slice(root.subcommandOffset), "leaf", [], {
    flags: flags[selected], repeatable, ...(selected === "export" ? { aliases } : {}),
  });
  if (leaf.kind === "help") return showHelp();
  if (leaf.kind === "error") return parserFailure(leaf.error);
  const options = leaf.options;
  const error = leaf.error ?? root.error ?? constraintError(options);
  if (error !== undefined) return parserFailure(error);

  const hasDates = dateModes.some(mode => options.has(mode));
  const primary = selected === "export" ? ["--raw", "--destination"] : ["--all-metrics", "--metric", "--category", "--object"];
  const hasScope = primary.some(flag => options.has(flag));
  if (!hasDates || !hasScope) {
    const discovery = { ...guide, missing: guide.missing.filter((_, index) => index === 0 ? !hasDates : !hasScope) };
    const json = root.options.has("--json") || options.has("--json");
    if (!json && (root.options.has("--human") || options.has("--human") || isTerminal)) {
      output.stdout.write(renderGuidance(discovery, output.presentation));
    } else {
      writeDesktopJson(discovery, output);
    }
    return 0;
  }
  if ((options.get("--transport") ?? root.options.get("--transport")) === "nearby") {
    showError({
      ...envelope, error: "transport_unsupported",
      message: "Nearby uses Apple MultipeerConnectivity; use --transport manual-ip on the portable CLI",
      next_actions: [{
        command_template: "healthmd --transport manual-ip <COMMAND> [OPTIONS]",
        description: "Use the portable Manual IP/Tailscale transport.",
      }, help],
    });
    return 1;
  }
  const timeout = Number(options.get("--timeout") ?? 300);
  const wake = Number(options.get("--wake-timeout") ?? 120);
  const message = timeout < 5 || timeout > 900
    ? selected + " timeout must be between 5 and 900 seconds"
    : wake > 3600 ? "wake timeout must be between 0 and 3600 seconds" : undefined;
  if (message !== undefined) return requestFailure(message);
  if (selected === "extract") {
    const values = (flag: string) => leaf.repeated.get(flag) ?? [];
    try {
      normalizeExtractSelection({
        metricIds: values("--metric"), categories: values("--category"), allMetrics: options.has("--all-metrics"),
        detail: options.get("--detail") === "lossless" ? "lossless" : "summary",
        objectPaths: values("--object"), fieldPointers: values("--field"), sourceIds: values("--source"),
      });
    } catch (error) {
      if (!(error instanceof ExportSelectionError)) throw error;
      return requestFailure(error.message);
    }
  }

  function requestFailure(message: string): 1 {
    const document = { ...envelope, error: "invalid_request", message, guidance: reference,
      next_actions: [help], request_sent: false };
    showError(document);
    return 1;
  }
}
