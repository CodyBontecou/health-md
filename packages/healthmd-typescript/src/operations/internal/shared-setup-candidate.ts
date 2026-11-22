import { isReviewedSharedSetupPreview } from "./shared-setup-compatibility.js";
import type { SharedSetupImportPreview, SharedSetupProfilePreview } from "./shared-setup-compatibility.js";
import { sharedSetupNameKey, trimSharedSetupName, validSharedSetupName } from "./shared-setup-names.js";
import type { SharedSetupProfile } from "./shared-setup-project.js";

const maximumProfiles = 100;

export interface SharedSetupNativeSnapshot {
  readonly revision: string;
  readonly profiles: readonly { readonly profileId: string; readonly name: string }[];
  readonly schedules: readonly { readonly scheduleId: string; readonly profileId: string }[];
  readonly sidecarProfileIds: readonly string[];
  readonly blockedProfileIds: readonly string[];
  readonly activeProfileId: string | null;
}

export interface SharedSetupCandidateRequest {
  readonly mode: "add" | "replace";
  readonly selectedBundleIds: readonly unknown[];
  readonly snapshot: SharedSetupNativeSnapshot;
  readonly expectedRevision: string;
  /** Native code supplies fresh identities after selection validation. */
  readonly identities: readonly {
    readonly bundleId: string;
    readonly profileId: string;
    readonly scheduleId: string | null;
  }[];
}

export interface SharedSetupCandidate {
  readonly mode: "add" | "replace";
  readonly baseRevision: string;
  readonly selectedBundleIds: readonly string[];
  readonly activeProfileId: string;
  readonly retainedProfileIds: readonly string[];
  readonly retainedScheduleIds: readonly string[];
  readonly retainedSidecarProfileIds: readonly string[];
  readonly importedProfiles: readonly {
    readonly profileId: string;
    readonly name: string;
    readonly review: SharedSetupProfilePreview;
    readonly folderBindingId: null;
    readonly apiEndpointBindingId: null;
  }[];
  readonly importedSchedules: readonly {
    readonly scheduleId: string;
    readonly profileId: string;
    readonly intent: NonNullable<SharedSetupProfile["schedule"]>;
    readonly isEnabled: false;
  }[];
  readonly importedSidecarRows: readonly {
    readonly profileId: string;
    readonly sourceBundleId: string;
    readonly sourceProfile: SharedSetupProfile;
    readonly unsupportedSemanticIds: readonly string[];
  }[];
  readonly blockedProfileIds: readonly string[];
}

type SelectionError = Readonly<{ ok: false; reason: "invalid_preview" | "invalid_selection" }>;
type SelectionResult = SelectionError | Readonly<{ ok: true; selected: readonly SharedSetupProfilePreview[] }>;

export type SharedSetupCandidateResult = SelectionError
  | Readonly<{ ok: false; reason: "invalid_mode" | "invalid_snapshot" | "stale_snapshot"
      | "profile_limit" | "invalid_native_identity" | "profile_name_limit" }>
  | Readonly<{ ok: true; candidate: SharedSetupCandidate }>;

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function selection(preview: SharedSetupImportPreview, ids: readonly unknown[]): SelectionResult {
  if (!isReviewedSharedSetupPreview(preview)) return { ok: false, reason: "invalid_preview" };
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > preview.profiles.length) {
    return { ok: false, reason: "invalid_selection" };
  }
  const requested = new Set<string>();
  for (const id of ids) {
    if (!isId(id) || requested.has(id)) return { ok: false, reason: "invalid_selection" };
    requested.add(id);
  }
  const selected = preview.profiles.filter((profile) => requested.has(profile.source.bundle_id));
  return selected.length === requested.size
    ? { ok: true, selected }
    : { ok: false, reason: "invalid_selection" };
}

/** Returns the stable order before the native host allocates IDs or writes any state. */
export function normalizeSharedSetupSelection(
  preview: SharedSetupImportPreview, ids: readonly unknown[],
): SelectionError | Readonly<{ ok: true; bundleIds: readonly string[] }> {
  const result = selection(preview, ids);
  return result.ok ? { ok: true, bundleIds: Object.freeze(result.selected.map(({ source }) => source.bundle_id)) } : result;
}

interface SnapshotIndex {
  readonly profileIds: Set<string>;
  readonly scheduleIds: Set<string>;
}

function indexSnapshot(snapshot: SharedSetupNativeSnapshot): SnapshotIndex | undefined {
  if (!snapshot || !isId(snapshot.revision) || !Array.isArray(snapshot.profiles) ||
      !Array.isArray(snapshot.schedules) || !Array.isArray(snapshot.sidecarProfileIds) ||
      !Array.isArray(snapshot.blockedProfileIds) || snapshot.profiles.length > maximumProfiles ||
      (snapshot.activeProfileId !== null && !isId(snapshot.activeProfileId))) return undefined;

  const profileIds = new Set<string>();
  for (const profile of snapshot.profiles) {
    if (!isId(profile?.profileId) || profileIds.has(profile.profileId) ||
        typeof profile.name !== "string" || !trimSharedSetupName(profile.name)) return undefined;
    profileIds.add(profile.profileId);
  }

  const scheduleIds = new Set<string>();
  const scheduledProfiles = new Set<string>();
  for (const schedule of snapshot.schedules) {
    if (!isId(schedule?.scheduleId) || scheduleIds.has(schedule.scheduleId) ||
        !profileIds.has(schedule.profileId) || scheduledProfiles.has(schedule.profileId)) return undefined;
    scheduleIds.add(schedule.scheduleId);
    scheduledProfiles.add(schedule.profileId);
  }

  const sidecarIds = new Set(snapshot.sidecarProfileIds);
  const blockedIds = new Set(snapshot.blockedProfileIds);
  if (sidecarIds.size !== snapshot.sidecarProfileIds.length || blockedIds.size !== snapshot.blockedProfileIds.length ||
      [...sidecarIds].some((id) => !profileIds.has(id)) || [...blockedIds].some((id) => !sidecarIds.has(id))) {
    return undefined;
  }
  const orderedSidecar = [...profileIds].filter((id) => sidecarIds.has(id));
  if (orderedSidecar.some((id, index) => id !== snapshot.sidecarProfileIds[index])) return undefined;
  return { profileIds, scheduleIds };
}

function importName(sourceName: string, taken: ReadonlySet<string>): string {
  let name = sourceName;
  for (let suffix = 2; taken.has(sharedSetupNameKey(name)); suffix++) name = `${sourceName} ${suffix}`;
  return name;
}

/** Describes a candidate against a host snapshot. The host owns encoding, byte bounds and compare-and-set commit. */
export function planSharedSetupCandidate(
  preview: SharedSetupImportPreview, request: SharedSetupCandidateRequest,
): SharedSetupCandidateResult {
  const normalized = selection(preview, request.selectedBundleIds);
  if (!normalized.ok) return normalized;
  if (request.mode !== "add" && request.mode !== "replace") return { ok: false, reason: "invalid_mode" };
  const { snapshot, mode } = request;
  const index = indexSnapshot(snapshot);
  if (index === undefined) return { ok: false, reason: "invalid_snapshot" };
  if (snapshot.revision !== request.expectedRevision) return { ok: false, reason: "stale_snapshot" };

  const add = mode === "add";
  const retainedProfileIds = add ? [...index.profileIds] : [];
  if (retainedProfileIds.length + normalized.selected.length > maximumProfiles) {
    return { ok: false, reason: "profile_limit" };
  }

  if (!Array.isArray(request.identities) || request.identities.length !== normalized.selected.length) {
    return { ok: false, reason: "invalid_native_identity" };
  }
  const allocated = new Map<string, SharedSetupCandidateRequest["identities"][number]>();
  for (const identity of request.identities) {
    if (!isId(identity?.bundleId) || allocated.has(identity.bundleId)) {
      return { ok: false, reason: "invalid_native_identity" };
    }
    allocated.set(identity.bundleId, identity);
  }

  const usedProfileIds = index.profileIds;
  const usedScheduleIds = index.scheduleIds;
  const sourceIds = new Set(preview.profiles.map(({ source }) => source.bundle_id));
  const taken = new Set(add ? snapshot.profiles.map(({ name }) => sharedSetupNameKey(name)) : []);
  const importedProfiles: SharedSetupCandidate["importedProfiles"][number][] = [];
  const importedSchedules: SharedSetupCandidate["importedSchedules"][number][] = [];
  const importedSidecarRows: SharedSetupCandidate["importedSidecarRows"][number][] = [];
  const selectedBundleIds: string[] = [];
  let importedActive: string | undefined;

  for (const review of normalized.selected) {
    const source = review.source;
    const identity = allocated.get(source.bundle_id);
    if (!identity || !isId(identity.profileId) || usedProfileIds.has(identity.profileId) || sourceIds.has(identity.profileId)) {
      return { ok: false, reason: "invalid_native_identity" };
    }
    usedProfileIds.add(identity.profileId);

    const schedule = review.scheduleCanApplyExactly ? source.schedule : null;
    if (schedule !== null) {
      if (!isId(identity.scheduleId) || usedScheduleIds.has(identity.scheduleId) || sourceIds.has(identity.scheduleId)) {
        return { ok: false, reason: "invalid_native_identity" };
      }
      usedScheduleIds.add(identity.scheduleId);
      importedSchedules.push(Object.freeze({
        scheduleId: identity.scheduleId, profileId: identity.profileId, intent: schedule, isEnabled: false,
      }));
    } else if (identity.scheduleId !== null) return { ok: false, reason: "invalid_native_identity" };

    const name = add ? importName(source.name, taken) : source.name;
    if (!validSharedSetupName(name)) return { ok: false, reason: "profile_name_limit" };
    taken.add(sharedSetupNameKey(name));
    importedProfiles.push(Object.freeze({
      profileId: identity.profileId, name, review, folderBindingId: null, apiEndpointBindingId: null,
    }));
    importedSidecarRows.push(Object.freeze({
      profileId: identity.profileId, sourceBundleId: source.bundle_id, sourceProfile: source,
      unsupportedSemanticIds: review.unavailableSemanticIds,
    }));
    selectedBundleIds.push(source.bundle_id);
    if (source.bundle_id === preview.activeBundleId) importedActive = identity.profileId;
  }

  const priorActive = snapshot.activeProfileId;
  const activeProfileId = add && priorActive !== null && retainedProfileIds.includes(priorActive)
    ? priorActive : importedActive ?? importedProfiles[0]!.profileId;
  const blocked = new Set(snapshot.blockedProfileIds);
  const blockedProfileIds = retainedProfileIds.filter((id) => blocked.has(id)).concat(importedProfiles.map(({ profileId }) => profileId));

  return { ok: true, candidate: Object.freeze({
    mode, baseRevision: snapshot.revision, activeProfileId, selectedBundleIds: Object.freeze(selectedBundleIds),
    retainedProfileIds: Object.freeze(retainedProfileIds),
    retainedScheduleIds: Object.freeze(add ? snapshot.schedules.map(({ scheduleId }) => scheduleId) : []),
    retainedSidecarProfileIds: Object.freeze(add ? [...snapshot.sidecarProfileIds] : []),
    importedProfiles: Object.freeze(importedProfiles), importedSchedules: Object.freeze(importedSchedules),
    importedSidecarRows: Object.freeze(importedSidecarRows), blockedProfileIds: Object.freeze(blockedProfileIds),
  }) };
}
