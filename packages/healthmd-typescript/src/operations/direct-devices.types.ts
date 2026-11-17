/** Native-owned, owner-bound metadata. Reusable trust/wake secrets never cross this port. */
export interface NativePairedSourceView {
  readonly installationId: string;
  readonly displayName: string;
  /** Already validated/formatted by the native date owner; copy without reparsing. */
  readonly pairedAtUtcSeconds: string;
  readonly lastConnectedAtUtcSeconds: string;
  readonly platform: "ios" | "android" | null;
}

export type NativePairedSourcesFailure =
  | "direct_trust_invalid"
  | "direct_storage_unavailable"
  | "direct_storage_outcome_unknown";

export type NativePairedSourcesReply =
  | Readonly<{
      status: "success";
      installationId: string;
      /** Preserve native stable lowercase sort, equal-key order and duplicate IDs. */
      sources: readonly NativePairedSourceView[];
    }>
  | Readonly<{ status: "failure"; reason: NativePairedSourcesFailure }>;

/**
 * One native context operation owns identity load-or-create, matching trust load,
 * validation and ordering. Calling this can initialize private native state.
 * No account, raw record, path, interpreter, transport or mutation API is exposed.
 * The real packaged broker and its signed identity remain separately qualified.
 */
export interface NativePairedSourcesPort {
  loadOwnerBoundSources(): Promise<NativePairedSourcesReply>;
}

/** Redacted native metadata before ordering, in the persisted trust record's order. */
export type NativeUnorderedPairedSourcesReply =
  | Readonly<{ status: "success"; installationId: string; sources: readonly NativePairedSourceView[] }>
  | Readonly<{ status: "failure"; reason: NativePairedSourcesFailure }>;

/** Native identity, trust validation and date formatting stay native; ordering is portable. */
export interface NativeUnorderedPairedSourcesPort {
  loadOwnerBoundUnorderedSources(): Promise<NativeUnorderedPairedSourcesReply>;
}

export interface DirectDevicesDocument {
  readonly schema: "healthmd.direct_devices";
  readonly schema_version: 1;
  readonly installation_id: string;
  readonly devices: readonly Readonly<{
    installation_id: string;
    name: string;
    paired_at: string;
    last_connected_at: string;
    platform: "ios" | "android" | null;
  }>[];
}
