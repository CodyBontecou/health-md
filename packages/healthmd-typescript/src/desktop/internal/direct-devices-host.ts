import { losslessJson } from "../../encoding/json.js";
import { encodeUtf8 } from "../../encoding/utf8.js";
import { listDirectDevices, listUnorderedDirectDevices, DirectDevicesFailure } from "../../operations/direct-devices.js";
import type { NativePairedSourcesFailure, NativePairedSourcesPort, NativeUnorderedPairedSourcesPort } from "../../operations/direct-devices.types.js";
import { serializeDesktopJson, writeDesktopJson, type DesktopOutput } from "../json.js";
import { messages, parseScope, rootCommands, type ParserError } from "./cli-option-parser.js";
import { renderDocumentPresentation } from "./document-presentation.js";
import { writeCliError } from "./structured-presentation.js";

const command = "healthmd direct devices";
const helpCommand = command + " --help";
const envelope = {
  command, help_command: helpCommand, schema: "healthmd.cli_error", schema_version: 1, status: "failure",
} as const;

const transportFailure = {
  ...envelope, error: "transport_unsupported",
  message: "Nearby uses Apple MultipeerConnectivity; use --transport manual-ip on the portable CLI",
  next_actions: [{
    command_template: "healthmd --transport manual-ip <COMMAND> [OPTIONS]",
    description: "Use the portable Manual IP/Tailscale transport.",
  }, { command: helpCommand, description: "Review accepted arguments and examples." }],
};

/** Present locally paired devices through the existing, explicit native metadata owner. */
export async function runDesktopDirectDevices(
  arguments_: readonly string[], output: DesktopOutput, isTerminal: boolean,
  capabilities: { readonly pairedSources?: NativePairedSourcesPort; readonly unorderedPairedSources?: NativeUnorderedPairedSourcesPort },
): Promise<0 | 1 | 2 | undefined> {
  const parsed = parseDirectDevices(arguments_);
  if (parsed === undefined) return;
  const ordered = Object.getOwnPropertyDescriptor(capabilities, "pairedSources");
  const unordered = Object.getOwnPropertyDescriptor(capabilities, "unorderedPairedSources");
  const offered = (property: PropertyDescriptor | undefined): property is PropertyDescriptor =>
    property !== undefined && (!Object.hasOwn(property, "value") || property.value !== undefined);
  const hasOrdered = offered(ordered);
  const hasUnordered = offered(unordered);
  if (!hasOrdered && !hasUnordered) return;
  const human = !parsed.json && (parsed.human || isTerminal);
  function writeFailure(document: Parameters<typeof writeCliError>[0]) {
    if (human) writeCliError(document, output);
    else writeDesktopJson(document, output);
  }

  if (parsed.kind === "error") {
    const document = {
      ...envelope, accepted_arguments: [], error: "invalid_request",
      error_kind: parsed.error, message: parsed.message,
      next_actions: [{ command: helpCommand,
        description: "Review the accepted syntax, constraints, and examples, then retry with only documented arguments." }],
      request_sent: false,
    };
    writeFailure(document);
    return 2;
  }
  if (parsed.transport === "nearby") {
    writeFailure(transportFailure);
    return 1;
  }

  try {
    const binding = hasUnordered ? unordered : ordered!;
    if ((hasOrdered && hasUnordered) || !Object.hasOwn(binding, "value")) {
      throw new DirectDevicesFailure("direct_storage_unavailable");
    }
    const document = hasUnordered
      ? await listUnorderedDirectDevices(binding.value)
      : await listDirectDevices(binding.value);
    if (human) {
      const bytes = encodeUtf8(serializeDesktopJson(document));
      if (bytes === undefined) throw new DirectDevicesFailure("direct_storage_unavailable");
      const decoded = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} });
      if (!decoded.ok) throw new DirectDevicesFailure("direct_storage_unavailable");
      output.stdout.write(renderDocumentPresentation(decoded.value, output.presentation));
    } else {
      writeDesktopJson(document, output);
    }
    return 0;
  } catch (error: unknown) {
    if (!(error instanceof DirectDevicesFailure)) throw error;
    writeFailure(nativeFailureDocument(error.code));
    return 1;
  }
}

function nativeFailureDocument(code: NativePairedSourcesFailure) {
  const messages: Readonly<Record<NativePairedSourcesFailure, string>> = {
    direct_trust_invalid: "The saved direct trust state is invalid. Reset trust explicitly before pairing again.",
    direct_storage_unavailable: "The native credential or private state store is unavailable.",
    direct_storage_outcome_unknown: "A native credential mutation may have completed. Inspect pairing state before retrying.",
  };
  const next = code === "direct_trust_invalid" ? [
    { command: "healthmd direct devices", description: "Inspect local trust before destructive recovery." },
    { command: "healthmd direct reset-trust", description: "Review the explicit reset requirements; this invocation does not remove trust." },
  ] : [
    { command: "healthmd direct devices", description: "Recheck the native credential store and current trust state before retrying a mutation." },
    { command: "healthmd --help", description: "See the platform credential-store recovery guidance." },
  ];
  return {
    ...envelope, error: code,
    message: messages[code], next_actions: next,
  };
}

function parseDirectDevices(arguments_: readonly string[]) {
  const commandAt = arguments_.findIndex(token => rootCommands.has(token));
  if (arguments_[commandAt] !== "direct") return;
  // The native parser uses raw command words to choose error guidance.
  const subcommand = arguments_.slice(commandAt + 1).find(
    token => token === "devices" || token === "pair" || token === "unpair" || token === "reset-trust",
  );
  if (subcommand !== "devices") return;
  const failure = (error: ParserError) => ({
    kind: "error" as const, error, message: messages[error],
    json: arguments_.includes("--json"), human: arguments_.includes("--human"),
  });
  const root = parseScope(arguments_, "root", "direct");
  if (root.kind === "help") return;
  if (root.kind === "error") return failure(root.error);
  if (root.subcommandOffset === undefined) return root.error === undefined ? undefined : failure(root.error);
  const branch = parseScope(arguments_.slice(root.subcommandOffset), "branch", "devices");
  if (branch.kind === "help") return;
  if (branch.kind === "error") return failure(branch.error);
  if (branch.subcommandOffset === undefined) return branch.error === undefined ? undefined : failure(branch.error);
  const leaf = parseScope(arguments_.slice(root.subcommandOffset + branch.subcommandOffset), "leaf");
  if (leaf.kind === "help") return;
  if (leaf.kind === "error") return failure(leaf.error);
  const error = leaf.error ?? branch.error ?? root.error;
  if (error !== undefined) return failure(error);
  return {
    kind: "devices" as const,
    json: leaf.options.has("--json") || branch.options.has("--json") || root.options.has("--json"),
    human: leaf.options.has("--human") || branch.options.has("--human") || root.options.has("--human"),
    transport: leaf.options.get("--transport") ?? branch.options.get("--transport") ?? root.options.get("--transport"),
  };
}
