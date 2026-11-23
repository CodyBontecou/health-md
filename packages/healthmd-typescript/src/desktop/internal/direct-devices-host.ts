import { losslessJson } from "../../encoding/json.js";
import { encodeUtf8 } from "../../encoding/utf8.js";
import { listDirectDevices, listUnorderedDirectDevices, DirectDevicesFailure } from "../../operations/direct-devices.js";
import type { NativePairedSourcesFailure, NativePairedSourcesPort, NativeUnorderedPairedSourcesPort } from "../../operations/direct-devices.types.js";
import { serializeDesktopJson, writeDesktopJson, type DesktopOutput } from "../json.js";
import { renderDocumentPresentation } from "./document-presentation.js";
import { writeCliError } from "./structured-presentation.js";

const command = "healthmd direct devices";
const helpCommand = command + " --help";
const envelope = {
  command, help_command: helpCommand, schema: "healthmd.cli_error", schema_version: 1, status: "failure",
} as const;

/** Present locally paired devices through the existing, explicit native metadata owner. */
export async function runDesktopDirectDevices(
  output: DesktopOutput, human: boolean,
  capabilities: { readonly pairedSources?: NativePairedSourcesPort; readonly unorderedPairedSources?: NativeUnorderedPairedSourcesPort },
): Promise<0 | 1 | undefined> {
  const ordered = Object.getOwnPropertyDescriptor(capabilities, "pairedSources");
  const unordered = Object.getOwnPropertyDescriptor(capabilities, "unorderedPairedSources");
  const offered = (property: PropertyDescriptor | undefined): property is PropertyDescriptor =>
    property !== undefined && (!Object.hasOwn(property, "value") || property.value !== undefined);
  const hasOrdered = offered(ordered);
  const hasUnordered = offered(unordered);
  if (!hasOrdered && !hasUnordered) return;
  function writeFailure(document: Parameters<typeof writeCliError>[0]) {
    if (human) writeCliError(document, output);
    else writeDesktopJson(document, output);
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
