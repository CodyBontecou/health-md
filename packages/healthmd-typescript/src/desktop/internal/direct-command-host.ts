import { directGuidance, directHelp } from "../../generated/direct-offline.js";
import { writeDesktopJson, type DesktopOutput } from "../json.js";
import { messages } from "./cli-option-parser.js";
import { parseDirectCommand, type DirectCommand } from "./direct-command-parser.js";
import { runDesktopDirectDevices } from "./direct-devices-host.js";
import { shellQuote, terminalPresentation, writeCliError } from "./structured-presentation.js";

type Action = { readonly command: string; readonly description: string };
type Guidance = {
  readonly command: string;
  readonly description?: string;
  readonly message: string;
  readonly available_commands?: readonly Action[];
  readonly required?: readonly { readonly argument: string; readonly description: string }[];
  readonly before_continuing?: readonly string[];
  readonly examples?: readonly ({ readonly argv: readonly string[] } | { readonly argv_template: readonly string[] })[];
  readonly next_actions: readonly Action[];
};

function renderGuidance(document: Guidance, presentation: DesktopOutput["presentation"]): string {
  const { lines, wrap, heading, section, finish } = terminalPresentation(presentation);
  heading(document.command);
  wrap(document.description);
  wrap(document.message);
  function actions(label: string, items: readonly Action[]) {
    section(label);
    for (const item of items) {
      wrap(item.command, 2);
      wrap(item.description, 4);
    }
  }
  if (document.required) {
    section("Required");
    for (const item of document.required) {
      wrap(item.argument, 2);
      wrap(item.description, 4);
    }
  }
  if (document.available_commands) actions("Available commands", document.available_commands);
  if (document.before_continuing) {
    section("Before continuing");
    for (const item of document.before_continuing) wrap("- " + item, 2);
  }
  if (document.examples) {
    section("Examples");
    for (const item of document.examples) {
      const argv = "argv" in item ? item.argv : item.argv_template;
      lines.push("    $ " + argv.map(shellQuote).join(" "));
    }
  }
  actions("Next steps", document.next_actions);
  section("Machine-readable output");
  lines.push("  " + document.command + " --json");
  return finish(false, {});
}

const acceptedArguments: Readonly<Record<DirectCommand, readonly string[]>> = {
  direct: [],
  devices: [],
  pair: ["--pairing-code <6 DIGITS>", "--android-pairing-code <20 DIGITS>", "--timeout <SECONDS>"],
  unpair: ["[DEVICE_UUID]"],
  "reset-trust": ["--confirm"],
};

function pairingRefusal(flags: ReadonlyMap<string, string | true> | undefined): string | undefined {
  const timeout = Number(flags?.get("--timeout") ?? 120);
  if (timeout < 10 || timeout > 600) return "pair timeout must be between 10 and 600 seconds";
  const legacy = flags?.get("--pairing-code");
  const shared = flags?.get("--shared-pairing-code") ?? flags?.get("--android-pairing-code");
  if ((typeof legacy === "string" && legacy.replace(/[^0-9]/gu, "").length !== 6) ||
      (typeof shared === "string" && shared.replace(/[^0-9]/gu, "").length !== 20)) {
    return "shared pairing requires 20 ASCII digits; legacy Apple v1 requires 6 ASCII digits";
  }
}

export async function runDesktopDirectCommand(
  argv: readonly string[], output: DesktopOutput, isTerminal: boolean,
  capabilities: Parameters<typeof runDesktopDirectDevices>[2],
): Promise<0 | 1 | 2 | undefined> {
  const parsed = parseDirectCommand(argv);
  if (parsed === undefined) return;
  const selected = parsed.command;
  if (parsed.kind === "help") {
    output.stdout.write(directHelp[selected]);
    return 0;
  }

  const human = !parsed.json && (parsed.human || isTerminal);
  const command = selected === "direct" ? "healthmd direct" : "healthmd direct " + selected;
  const help = { command: command + " --help", description: "Review accepted arguments and examples." };
  const envelope = {
    command, help_command: help.command, schema: "healthmd.cli_error", schema_version: 1, status: "failure",
  };
  function errorOutput(document: Parameters<typeof writeCliError>[0]) {
    if (human) writeCliError(document, output);
    else writeDesktopJson(document, output);
  }

  const guidance = selected === "pair" || selected === "devices" ? undefined : directGuidance[selected];
  if (parsed.kind === "error") {
    const document = {
      ...envelope, error: "invalid_request", error_kind: parsed.error, message: messages[parsed.error],
      accepted_arguments: acceptedArguments[selected], request_sent: false, guidance,
      available_commands: selected === "direct" ? directGuidance.direct.available_commands : undefined,
      next_actions: [{ command: help.command,
        description: "Review the accepted syntax, constraints, and examples, then retry with only documented arguments." }],
    };
    errorOutput(document);
    return 2;
  }

  if (guidance !== undefined && (selected === "direct" ||
      (selected === "unpair" && parsed.position === undefined) ||
      (selected === "reset-trust" && !parsed.flags?.has("--confirm")))) {
    if (human) output.stdout.write(renderGuidance(guidance, output.presentation));
    else writeDesktopJson(guidance, output);
    return 0;
  }

  if (parsed.transport === "nearby") {
    const document = {
      ...envelope, error: "transport_unsupported",
      message: "Nearby uses Apple MultipeerConnectivity; use --transport manual-ip on the portable CLI",
      next_actions: [{
        command_template: "healthmd --transport manual-ip <COMMAND> [OPTIONS]",
        description: "Use the portable Manual IP/Tailscale transport.",
      }, help],
    };
    errorOutput(document);
    return 1;
  }

  if (selected === "pair") {
    const message = pairingRefusal(parsed.flags);
    if (message !== undefined) {
      const document = { ...envelope, error: "invalid_request", message, next_actions: [help], request_sent: false };
      errorOutput(document);
      return 1;
    }
  }
  if (selected === "devices") return runDesktopDirectDevices(output, human, capabilities);
}
