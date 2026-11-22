import type { JsonEntry, JsonValue } from "../encoding/types.js";
import { inventories } from "../generated/registry.js";
import { unicodeRenderPolicy } from "../generated/unicode-render-policy.js";
import { decodeSharedSetupEnvelope, sharedSetupField as field } from "./internal/shared-setup-envelope-json.js";
import type { SharedSetupEnvelopeFailure } from "./internal/shared-setup-envelope-json.js";
import { portableFieldsProblem } from "./internal/shared-setup-portable-fields.js";
import type { PortableFieldsFailure } from "./internal/shared-setup-portable-fields.js";
import { containsProhibitedSetupContent } from "./internal/shared-setup-prohibited-content.js";
import { makeSharedSetupPreview } from "./internal/shared-setup-compatibility.js";
import type { SharedSetupImportPreview, SharedSetupTarget } from "./internal/shared-setup-compatibility.js";
import { projectSharedSetup } from "./internal/shared-setup-project.js";

export type { SharedSetupImportPreview, SharedSetupTarget } from "./internal/shared-setup-compatibility.js";
export type { SharedSetupDocument, SharedSetupProfile } from "./internal/shared-setup-project.js";

const registrySchema = "healthmd.metric_registry";
const registrySha256 = "56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99";
const maximumProfileMetrics = 256;
const equivalences = new Set(["platform_exact_or_unavailable", "mapped_alias", "platform_distinct"]);
const caseFolds = new Map(unicodeRenderPolicy.full_non_turkic_casefolds);

export type SharedSetupProfileRegistryResult = SharedSetupEnvelopeFailure
  | Readonly<{ ok: false; reason: "invalid_creator" | "invalid_profiles" | "invalid_registry" | "invalid_aliases" | "registry_mismatch" }>
  | Readonly<{
      ok: true;
      profileCount: number;
      registryMatch: "exact" | "foreign";
      unknownSemanticIds: readonly string[];
      unavailableOnApple: readonly string[];
      unavailableOnAndroid: readonly string[];
    }>;

export type SharedSetupPortableFieldsResult = SharedSetupProfileRegistryResult
  | Readonly<{ ok: false; reason: "prohibited_content" | PortableFieldsFailure }>;

type RegistrySummary = Extract<SharedSetupProfileRegistryResult, { ok: true }>;
type PortableFieldsFailureResult = Extract<SharedSetupPortableFieldsResult, { ok: false }>;
export type SharedSetupPreviewResult = PortableFieldsFailureResult
  | Readonly<{ ok: false; reason: "invalid_target" | "invalid_projection" }>
  | Readonly<{ ok: true; preview: SharedSetupImportPreview }>;

interface Alias {
  readonly apple: string | null;
  readonly android: string | null;
  readonly equivalence: string;
}

interface RegistryV1 {
  readonly registry_version: number;
  readonly profiles: readonly { id: string; ordered_selection_ids: readonly string[] }[];
  readonly metrics: readonly {
    semantic_id: string;
    equivalence: string;
    apple: { selection_id?: string };
    android: { selection_id?: string };
  }[];
}

function localAliases(): ReadonlyMap<string, Alias> {
  const inventory = inventories.find((entry) => entry.sha256 === registrySha256);
  if (!inventory || inventory.document.registry_version !== 1) throw Error("Missing Shared Setup v2 registry inventory");
  const source: RegistryV1 = inventory.document;
  const projection = (id: string) => {
    const profile = source.profiles.find((entry) => entry.id === id);
    if (!profile) throw Error("Missing Shared Setup v2 registry projection");
    return new Set(profile.ordered_selection_ids);
  };
  const apple = projection("apple_health_data_v8");
  const android = projection("android_analytical_v5");
  const aliases = new Map<string, Alias>();
  for (const metric of source.metrics) {
    const a = metric.apple.selection_id;
    const b = metric.android.selection_id;
    const appleId = a !== undefined && apple.has(a) ? a : null;
    const androidId = b !== undefined && android.has(b) ? b : null;
    if (appleId !== null || androidId !== null) {
      aliases.set(metric.semantic_id, { apple: appleId, android: androidId, equivalence: metric.equivalence });
    }
  }
  return aliases;
}
const currentAliases = localAliases();

function object(value: JsonValue | undefined): readonly JsonEntry[] {
  return value?.kind === "object" ? value.entries : [];
}

function text(value: JsonValue | undefined): string | undefined {
  return value?.kind === "string" ? value.value : undefined;
}

function shortText(value: string | undefined): value is string {
  return value !== undefined && value.length <= 512 && value.trim().length !== 0 &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value) && [...value].length <= 256;
}

function foldedName(name: string): string {
  const characters: string[] = [];
  for (const character of name) {
    const replacement = caseFolds.get(character.codePointAt(0)!);
    characters.push(replacement === undefined ? character.toLowerCase() : String.fromCodePoint(...replacement));
  }
  return characters.join("");
}

function isIdentifier(value: string | undefined): value is string {
  return value !== undefined && value.length <= 128 && /^[a-z][a-z0-9_]*(?:[.-][a-z0-9_]+)*$/.test(value);
}

function nullableIdentifier(value: JsonValue | undefined): string | null | undefined {
  if (value?.kind === "null") return null;
  const id = text(value);
  return isIdentifier(id) ? id : undefined;
}

function collectProfileMetrics(profile: readonly JsonEntry[], referenced: Set<string>): boolean {
  const enabled = field(object(field(profile, "metrics")), "enabled_ids");
  const individual = field(object(field(profile, "individual_entries")), "metrics");
  if (enabled?.kind !== "array" || enabled.items.length > maximumProfileMetrics ||
      individual?.kind !== "object" || individual.entries.length > maximumProfileMetrics) return false;

  let previous = "";
  for (const item of enabled.items) {
    const id = text(item);
    if (!isIdentifier(id) || id <= previous) return false;
    referenced.add(id);
    previous = id;
  }
  const keys = new Set<string>();
  for (const { key, value } of individual.entries) {
    if (!isIdentifier(key) || keys.has(key) || value.kind !== "object") return false;
    const folder = field(value.entries, "custom_folder");
    if (field(value.entries, "enabled")?.kind !== "boolean" ||
        (folder?.kind !== "null" && folder?.kind !== "string")) return false;
    keys.add(key);
    // Disabled rows still refer to a meaning and require evidence in the union.
    referenced.add(key);
  }
  return true;
}

/** Validates profile identity and metric evidence before any import-plan or native apply work. */
export async function validateSharedSetupProfileRegistry(
  bytes: Uint8Array, yieldToHost: () => Promise<void>,
): Promise<SharedSetupProfileRegistryResult> {
  const decoded = await decodeSharedSetupEnvelope(bytes, yieldToHost);
  return decoded.ok ? validateProfileRegistry(decoded.entries) : decoded;
}

/** Checks portable profile fields and screens all content before reporting registry metadata. */
export async function validateSharedSetupPortableFields(
  bytes: Uint8Array, yieldToHost: () => Promise<void>,
): Promise<SharedSetupPortableFieldsResult> {
  const validated = await readValidatedSetup(bytes, yieldToHost);
  return validated.ok ? validated.registry : validated;
}

/** Makes a closed, immutable preview. Actual import still requires native confirmation. */
export async function planSharedSetupImport(
  bytes: Uint8Array, target: SharedSetupTarget, yieldToHost: () => Promise<void>,
): Promise<SharedSetupPreviewResult> {
  if (target !== "apple" && target !== "android") return { ok: false, reason: "invalid_target" };
  const validated = await readValidatedSetup(bytes, yieldToHost);
  if (!validated.ok) return validated;
  const document = projectSharedSetup(validated.entries);
  if (document === undefined) return { ok: false, reason: "invalid_projection" };
  const preview = makeSharedSetupPreview(document, target, validated.registry.registryMatch === "exact",
    (semanticId, platform) => currentAliases.get(semanticId)?.[platform] ?? null);
  return Object.freeze({ ok: true, preview });
}

async function readValidatedSetup(
  bytes: Uint8Array, yieldToHost: () => Promise<void>,
): Promise<PortableFieldsFailureResult | { ok: true; registry: RegistrySummary; entries: readonly JsonEntry[] }> {
  const decoded = await decodeSharedSetupEnvelope(bytes, yieldToHost);
  if (!decoded.ok) return decoded;
  if (await containsProhibitedSetupContent(decoded.entries, yieldToHost)) {
    return { ok: false, reason: "prohibited_content" };
  }
  const registry = validateProfileRegistry(decoded.entries);
  if (!registry.ok) return registry;
  const creator = object(field(decoded.entries, "created_by"));
  const writerIsApple = text(field(creator, "platform")) === "apple";
  const profiles = field(decoded.entries, "profiles");
  if (profiles?.kind !== "array") return { ok: false, reason: "invalid_profiles" };
  for (const item of profiles.items) {
    const reason = portableFieldsProblem(object(item), writerIsApple);
    if (reason !== undefined) return { ok: false, reason };
  }
  return { ok: true, registry, entries: decoded.entries };
}

function validateProfileRegistry(root: readonly JsonEntry[]): SharedSetupProfileRegistryResult {
  const creator = object(field(root, "created_by"));
  const platform = text(field(creator, "platform"));
  if ((platform !== "apple" && platform !== "android") || !shortText(text(field(creator, "app_version")))) {
    return { ok: false, reason: "invalid_creator" };
  }

  const registry = object(field(root, "metric_registry"));
  const version = field(registry, "registry_version");
  const digest = text(field(registry, "registry_sha256"));
  if (text(field(registry, "schema")) !== registrySchema || version?.kind !== "number" ||
      version.lexeme !== "1" || digest?.length !== 64 || !/^[0-9a-f]{64}$/.test(digest)) {
    return { ok: false, reason: "invalid_registry" };
  }

  const profiles = field(root, "profiles");
  if (profiles?.kind !== "array" || profiles.items.length < 1 || profiles.items.length > 100) {
    return { ok: false, reason: "invalid_profiles" };
  }
  const referenced = new Set<string>();
  const names = new Set<string>();
  const active = text(field(root, "active_profile"));
  let activeFound = false;
  for (const [index, node] of profiles.items.entries()) {
    const profile = object(node);
    const id = text(field(profile, "bundle_id"));
    const name = text(field(profile, "name"));
    if (id !== `profile-${String(index + 1).padStart(3, "0")}` ||
        !shortText(name) || name !== name.trim() || !collectProfileMetrics(profile, referenced)) {
      return { ok: false, reason: "invalid_profiles" };
    }
    const folded = foldedName(name);
    if (names.has(folded)) return { ok: false, reason: "invalid_profiles" };
    names.add(folded);
    if (id === active) activeFound = true;
  }
  if (!activeFound) return { ok: false, reason: "invalid_profiles" };

  const aliases = field(root, "metric_aliases");
  const orderedIds = [...referenced].sort();
  if (aliases?.kind !== "array" || aliases.items.length !== orderedIds.length) {
    return { ok: false, reason: "invalid_aliases" };
  }

  const exact = digest === registrySha256;
  const unknownSemanticIds: string[] = [];
  const unavailableOnApple: string[] = [];
  const unavailableOnAndroid: string[] = [];
  for (const [index, node] of aliases.items.entries()) {
    const row = object(node);
    const id = orderedIds[index]!;
    const apple = nullableIdentifier(field(row, "apple_selection_id"));
    const android = nullableIdentifier(field(row, "android_selection_id"));
    const equivalence = text(field(row, "equivalence"));
    if (text(field(row, "semantic_id")) !== id || apple === undefined || android === undefined ||
        equivalence === undefined || !equivalences.has(equivalence)) {
      return { ok: false, reason: "invalid_aliases" };
    }
    const canonical = currentAliases.get(id);
    if (exact && (canonical === undefined || canonical.apple !== apple ||
        canonical.android !== android || canonical.equivalence !== equivalence)) {
      return { ok: false, reason: "registry_mismatch" };
    }
    // A foreign alias never supplies local selection IDs or availability.
    if (!canonical) unknownSemanticIds.push(id);
    else {
      if (canonical.apple === null) unavailableOnApple.push(id);
      if (canonical.android === null) unavailableOnAndroid.push(id);
    }
  }
  return {
    ok: true, profileCount: profiles.items.length, registryMatch: exact ? "exact" : "foreign",
    unknownSemanticIds, unavailableOnApple, unavailableOnAndroid,
  };
}
