import { decodeSharedSetupEnvelope } from "./internal/shared-setup-envelope-json.js";
import type { SharedSetupEnvelopeResult } from "./internal/shared-setup-envelope-json.js";

export type { SharedSetupEnvelopeResult } from "./internal/shared-setup-envelope-json.js";

/** Checks generic JSON bounds and lexical version dispatch before typed setup validation. */
export async function preflightSharedSetupEnvelope(
  bytes: Uint8Array, yieldToHost: () => Promise<void>,
): Promise<SharedSetupEnvelopeResult> {
  const decoded = await decodeSharedSetupEnvelope(bytes, yieldToHost);
  return decoded.ok ? { ok: true, schema: decoded.schema, schemaVersion: decoded.schemaVersion } : decoded;
}
