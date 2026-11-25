import { jobGuidance, jobHelp } from "../../generated/cli-job-commands.js";
import { writeDesktopJson, type DesktopOutput } from "../json.js";
import { messages, parseScope, rootCommands, unsignedIntegerError, uuidPattern, type ParserError } from "./cli-option-parser.js";
import { renderGuidance, writeCliError } from "./structured-presentation.js";
import type { BoundResumeRequest } from "./direct-resume.js";

const commands = ["status", "resume", "cancel"] as const;
type Command = typeof commands[number];
const isUuid = (value: string) => uuidPattern.test(value) ? undefined : "value_validation";
const u64 = (value: string) => unsignedIntegerError(value, "18446744073709551615");

const wakeFlags = new Map<string, ((value: string) => ParserError | undefined) | undefined>([
  ["--wake-timeout", u64], ["--no-wake", undefined],
]);
const commandFlags = {
  status: new Map([["--job", isUuid]]),
  cancel: wakeFlags,
  resume: new Map([
    ...wakeFlags,
    ["--output", value => value.length === 0 ? "invalid_value" : undefined],
    ["--format", value => value === "json" || value === "jsonl" ? undefined : "invalid_value"],
    ["--allow-partial", undefined],
    ["--timeout", u64],
  ]),
} as const;
const acceptedArguments: Readonly<Record<Command, readonly string[]>> = {
  status: ["--job <JOB_UUID>"],
  resume: ["[JOB_UUID]", "--output <FILE>", "--format <json|jsonl>", "--allow-partial", "--timeout <SECONDS>",
    "--wake-timeout <SECONDS>"],
  cancel: ["[JOB_UUID]", "--wake-timeout <SECONDS>"],
};

type NativeJobRequest =
  | { readonly kind: "source"; readonly human: boolean }
  | { readonly kind: "job" | "cancel"; readonly jobId: string; readonly human: boolean }
  | ({ readonly kind: "resume" } & BoundResumeRequest);

function normalizeJobId(job: string): string {
  const digits = job.replace(/^(?:urn:uuid:|\{)|\}$|-/gu, "").toLowerCase();
  return digits.replace(/^(........)(....)(....)(....)(............)$/u, "$1-$2-$3-$4-$5");
}

/** Handle job discovery and preflight errors before any existing native capability route. */
export function runJobCommandPreflight(
  argv: readonly string[], output: DesktopOutput, isTerminal: boolean,
): 0 | 1 | 2 | NativeJobRequest | undefined {
  const firstCommand = argv.find(token => rootCommands.has(token));
  const selected = commands.find(command => command === firstCommand);
  if (selected === undefined) return;
  const command = "healthmd " + selected;
  const helpText = jobHelp[selected];
  const accepted = acceptedArguments[selected];
  const reference = selected === "status" ? undefined : jobGuidance[selected];
  const help = { command: command + " --help", description: "Review accepted arguments and examples." };
  const envelope = { command, help_command: help.command, schema: "healthmd.cli_error", schema_version: 1, status: "failure" };
  function writeHelp(): 0 {
    output.stdout.write(helpText);
    return 0;
  }
  function writeError(document: Parameters<typeof writeCliError>[0]) {
    if (!argv.includes("--json") && (argv.includes("--human") || isTerminal)) writeCliError(document, output);
    else writeDesktopJson(document, output);
  }
  function parserFailure(error: ParserError): 2 {
    const document = {
      ...envelope, error: "invalid_request", error_kind: error, message: messages[error],
      accepted_arguments: accepted, request_sent: false, guidance: reference,
      next_actions: [{ command: help.command,
        description: "Review the accepted syntax, constraints, and examples, then retry with only documented arguments." }],
    };
    writeError(document);
    return 2;
  }

  const root = parseScope(argv, "root", commands);
  if (root.kind === "help") {
    if (root.remainder?.[0] !== selected) return;
    return root.remainder.length === 1 ? writeHelp() : parserFailure("invalid_subcommand");
  }
  if (root.kind === "error") return parserFailure(root.error);
  if (root.subcommandOffset === undefined) return root.error === undefined ? undefined : parserFailure(root.error);

  const leaf = parseScope(argv.slice(root.subcommandOffset), "leaf", [], {
    flags: commandFlags[selected], ...(selected === "status" ? {} : { positional: isUuid }),
  });
  if (leaf.kind === "help") return writeHelp();
  if (leaf.kind === "error") return parserFailure(leaf.error);
  const error = leaf.error ?? root.error;
  if (error !== undefined) return parserFailure(error);

  const json = root.options.has("--json") || leaf.options.has("--json");
  const human = !json && (root.options.has("--human") || leaf.options.has("--human") || isTerminal);
  if (reference !== undefined && leaf.operation === undefined) {
    if (human) {
      output.stdout.write(renderGuidance(reference, output.presentation));
    } else {
      writeDesktopJson(reference, output);
    }
    return 0;
  }
  if ((leaf.options.get("--transport") ?? root.options.get("--transport")) === "nearby") {
    const document = {
      ...envelope, error: "transport_unsupported",
      message: "Nearby uses Apple MultipeerConnectivity; use --transport manual-ip on the portable CLI",
      next_actions: [{
        command_template: "healthmd --transport manual-ip <COMMAND> [OPTIONS]",
        description: "Use the portable Manual IP/Tailscale transport.",
      }, help],
    };
    writeError(document);
    return 1;
  }
  if (selected === "status") {
    const job = leaf.options.get("--job");
    if (typeof job !== "string") return { kind: "source", human };
    return { kind: "job", jobId: normalizeJobId(job), human };
  }
  const timeout = Number(leaf.options.get("--timeout") ?? 300);
  const wake = Number(leaf.options.get("--wake-timeout") ?? 120);
  const message = selected === "resume" && (timeout < 5 || timeout > 900)
    ? "resume timeout must be between 5 and 900 seconds"
    : wake > 3600 ? "wake timeout must be between 0 and 3600 seconds" : undefined;
  if (message === undefined) {
    if (leaf.operation === undefined) return;
    const jobId = normalizeJobId(leaf.operation);
    if (selected === "cancel") return { kind: "cancel", jobId, human };
    const format = leaf.options.get("--format");
    return {
      kind: "resume", argv, jobId, human, wakeSeconds: wake,
      format: format === "json" || format === "jsonl" ? format : undefined,
      allowPartial: leaf.options.has("--allow-partial"), toDestination: leaf.options.has("--output"),
    };
  }
  const document = { ...envelope, error: "invalid_request", message, guidance: reference,
    next_actions: [help], request_sent: false };
  writeError(document);
  return 1;
}
