import { losslessJson } from "../../encoding/json.js";
import { encodeUtf8 } from "../../encoding/utf8.js";
import { serializeDesktopJson, writeDesktopJson, type DesktopOutput } from "../json.js";
import { ownData, readBoundCommandResult } from "./direct-job-native.js";
import { renderDocumentPresentation } from "./document-presentation.js";
import { writeCliError } from "./structured-presentation.js";
import type { NativePairedSourcesFailure } from "../../operations/direct-devices.types.js";

export interface NativeDirectTrustResult {
  readonly schema: "healthmd.native_direct_trust_result";
  readonly schemaVersion: 1;
  readonly argv: readonly string[];
  /** Read the settled disposition after native credential handling completed. */
  readBoundTrustResult(): Promise<unknown>;
}

const storageMessages: Readonly<Record<NativePairedSourcesFailure, string>> = {
  direct_trust_invalid: "The saved direct trust state is invalid. Reset trust explicitly before pairing again.",
  direct_storage_unavailable: "The native credential or private state store is unavailable.",
  direct_storage_outcome_unknown: "A native credential mutation may have completed. Inspect pairing state before retrying.",
};

export function directTrustError(
  command: string, code: NativePairedSourcesFailure | "direct_device_not_found", deviceId?: string,
) {
  const next = code === "direct_trust_invalid" ? [
    { command: "healthmd direct devices", description: "Inspect local trust before destructive recovery." },
    { command: "healthmd direct reset-trust", description: "Review the explicit reset requirements; this invocation does not remove trust." },
  ] : code === "direct_device_not_found" ? [
    { command: "healthmd direct devices", description: "Check which mobile sources are trusted locally and copy an exact installation UUID." },
    { command: "healthmd direct pair", description: "Pair an open mobile app when no usable trust exists." },
  ] : [
    { command: "healthmd direct devices", description: "Recheck the native credential store and current trust state before retrying a mutation." },
    { command: "healthmd --help", description: "See the platform credential-store recovery guidance." },
  ];
  return {
    command, help_command: command + " --help", schema: "healthmd.cli_error", schema_version: 1,
    status: "failure", error: code, next_actions: next,
    message: code === "direct_device_not_found"
      ? "No paired direct source has installation ID " + deviceId : storageMessages[code],
  };
}

type TrustScope = { readonly command: "unpair"; readonly deviceId: string }
  | { readonly command: "reset-trust"; readonly deviceId: null };

export async function runBoundDirectTrustResult(
  capabilities: object, argv: readonly string[], scope: TrustScope, output: DesktopOutput, human: boolean,
): Promise<0 | 1 | undefined> {
  try {
    const result = await readBoundCommandResult(capabilities, "directTrustResult",
      "healthmd.native_direct_trust_result", "readBoundTrustResult", { argv });
    if (!result) return;
    const [command, deviceId, outcome] = ownData(result.view, ["command", "deviceId", "outcome"]);
    if (command !== scope.command || deviceId !== scope.deviceId) throw new TypeError();
    if (outcome !== "success") {
      if (outcome !== "direct_trust_invalid" && outcome !== "direct_storage_unavailable" &&
          outcome !== "direct_storage_outcome_unknown" &&
          !(outcome === "direct_device_not_found" && scope.command === "unpair")) throw new TypeError();
      const document = directTrustError("healthmd direct " + scope.command, outcome, scope.deviceId ?? undefined);
      if (human) writeCliError(document, output);
      else writeDesktopJson(document, output);
      return 1;
    }
    const document = scope.command === "unpair" ? {
      status: "success", device_id: scope.deviceId,
      message: "Direct CLI source trust was removed from this computer. Forget it in the mobile app before pairing again.",
    } : {
      status: "success",
      message: "All local Direct CLI trust was removed. Forget the paired CLI in each mobile app before pairing again.",
    };
    if (human) {
      const bytes = encodeUtf8(serializeDesktopJson(document))!;
      const parsed = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} });
      if (!parsed.ok) throw new TypeError();
      output.stdout.write(renderDocumentPresentation(parsed.value, output.presentation));
    } else writeDesktopJson(document, output);
    return 0;
  } catch {
    output.stderr.write("healthmd: private native trust result unavailable\n");
    return 1;
  }
}
