import { losslessJson } from "../../encoding/json.js";
import { encodeUtf8 } from "../../encoding/utf8.js";
import { listDirectDevices, listUnorderedDirectDevices, DirectDevicesFailure } from "../../operations/direct-devices.js";
import type { NativePairedSourcesPort, NativeUnorderedPairedSourcesPort } from "../../operations/direct-devices.types.js";
import { serializeDesktopJson, writeDesktopJson, type DesktopOutput } from "../json.js";
import { renderDocumentPresentation } from "./document-presentation.js";
import { directTrustError } from "./direct-trust-result.js";
import { writeCliError } from "./structured-presentation.js";

const command = "healthmd direct devices";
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
    writeFailure(directTrustError(command, error.code));
    return 1;
  }
}
