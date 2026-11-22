import { losslessJson } from "../encoding/json.js";
import type { JsonEntry, JsonValue } from "../encoding/types.js";

const schema = "healthmd.shared_setup";
const schemaVersion = 2;
const limits = {
  maximumDepth: 20,
  maximumValues: 262_144,
  maximumContainerEntries: 512,
  maximumStringScalars: 65_536,
};

export type SharedSetupEnvelopeResult =
  | Readonly<{ ok: true; schema: typeof schema; schemaVersion: typeof schemaVersion }>
  | Readonly<{ ok: false; reason: "too_large" | "invalid_json" | "invalid_envelope" | "unsupported_version" }>;

function field(entries: readonly JsonEntry[], key: string): JsonValue | undefined {
  // Match native generic object decoding when an input repeats a member.
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.key === key) return entry.value;
  }
  return undefined;
}

/** Checks generic JSON bounds and lexical version dispatch before typed setup validation. */
export async function preflightSharedSetupEnvelope(
  bytes: Uint8Array, yieldToHost: () => Promise<void>,
): Promise<SharedSetupEnvelopeResult> {
  const decoded = await losslessJson.parse(bytes, { maximumBytes: 4_194_304, limits, yieldToHost });
  if (!decoded.ok) return { ok: false, reason: decoded.reason === "too_large" ? "too_large" : "invalid_json" };
  if (decoded.value.kind !== "object") return { ok: false, reason: "invalid_envelope" };

  const name = field(decoded.value.entries, "schema");
  const version = field(decoded.value.entries, "schema_version");
  if (name?.kind !== "string" || name.value !== schema ||
      version?.kind !== "number" || !/^-?(0|[1-9][0-9]*)$/.test(version.lexeme)) {
    return { ok: false, reason: "invalid_envelope" };
  }
  if (version.lexeme !== "2") return { ok: false, reason: "unsupported_version" };
  return { ok: true, schema, schemaVersion };
}
