import { losslessJson } from "../../encoding/json.js";
import type { JsonEntry, JsonValue } from "../../encoding/types.js";

const schema = "healthmd.shared_setup";
const schemaVersion = 2;
const maximumDepth = 20;
const maximumValues = 262_144;
const maximumContainerEntries = 512;
const maximumStringScalars = 65_536;

export type SharedSetupEnvelopeResult =
  | Readonly<{ ok: true; schema: typeof schema; schemaVersion: typeof schemaVersion }>
  | Readonly<{ ok: false; reason: "too_large" | "invalid_json" | "invalid_envelope" | "unsupported_version" }>;

export function sharedSetupField(entries: readonly JsonEntry[], key: string): JsonValue | undefined {
  // Foundation and Kotlin choose different values for repeated dispatch fields.
  const matches = entries.filter((entry) => entry.key === key);
  return matches.length === 1 ? matches[0]?.value : undefined;
}

function textFits(text: string): boolean {
  // The lossless parser has already checked UTF-8 and paired surrogate escapes.
  if (text.length <= maximumStringScalars) return true;
  let scalars = 0;
  for (const _scalar of text) {
    if (++scalars > maximumStringScalars) return false;
  }
  return true;
}

async function treeFits(root: JsonValue, yieldToHost: () => Promise<void>): Promise<boolean> {
  // Walk the byte-bounded generic tree without adding policy to the parser used by existing hosts.
  const pending = [{ value: root, depth: 0 }];
  let values = 0;
  while (pending.length !== 0) {
    const { value, depth } = pending.pop()!;
    if (depth > maximumDepth || ++values > maximumValues) return false;
    if (values % 16_384 === 0) await yieldToHost();
    switch (value.kind) {
      case "object":
        if (value.entries.length > maximumContainerEntries) return false;
        for (const entry of value.entries) {
          if (!textFits(entry.key)) return false;
          pending.push({ value: entry.value, depth: depth + 1 });
        }
        break;
      case "array":
        if (value.items.length > maximumContainerEntries) return false;
        for (const item of value.items) pending.push({ value: item, depth: depth + 1 });
        break;
      case "string":
        if (!textFits(value.value)) return false;
        break;
    }
  }
  return true;
}

export type SharedSetupEnvelopeFailure = Extract<SharedSetupEnvelopeResult, { ok: false }>;

export async function decodeSharedSetupEnvelope(
  bytes: Uint8Array, yieldToHost: () => Promise<void>,
): Promise<SharedSetupEnvelopeFailure | {
  ok: true;
  schema: typeof schema;
  schemaVersion: typeof schemaVersion;
  entries: readonly JsonEntry[];
}> {
  const decoded = await losslessJson.parse(bytes, { maximumBytes: 4_194_304, yieldToHost });
  if (!decoded.ok) return { ok: false, reason: decoded.reason === "too_large" ? "too_large" : "invalid_json" };
  if (!await treeFits(decoded.value, yieldToHost)) return { ok: false, reason: "invalid_json" };
  if (decoded.value.kind !== "object") return { ok: false, reason: "invalid_envelope" };

  const name = sharedSetupField(decoded.value.entries, "schema");
  const version = sharedSetupField(decoded.value.entries, "schema_version");
  if (name?.kind !== "string" || name.value !== schema ||
      version?.kind !== "number" || !/^-?(0|[1-9][0-9]*)$/.test(version.lexeme)) {
    return { ok: false, reason: "invalid_envelope" };
  }
  if (version.lexeme !== "2") return { ok: false, reason: "unsupported_version" };
  return { ok: true, schema, schemaVersion, entries: decoded.value.entries };
}
