import type { ExactScalarCodec, JsonValue, LosslessJsonCodec } from "../encoding/types.js";
import type {
  AndroidDailyShadowPorts, ArtifactDescriptor, ArtifactPlanHeader, ByteDescriptor,
  CancellationProbe, SpoolHandle, ShadowArtifactWriteMode,
} from "../operations/android-frozen-daily-shadow.types.js";

/** Internal only: supplied by the combined session's own completed TS semantic stage. */
export interface OwnedSemanticResult {
  readonly value: JsonValue;
  /** Frozen-v4 result omits this capture authority; retain it from accepted configuration. */
  readonly calendarTimeZone: string;
  readonly descriptor: ByteDescriptor;
}

export interface AndroidFrozenV4RenderDependencies {
  readonly json: LosslessJsonCodec;
  readonly scalars: ExactScalarCodec;
  readonly ports: AndroidDailyShadowPorts;
  /** Private operation admission; the existing factory remains local-only. */
  readonly operation?: "local_overwrite" | "local_append" | "local_direct_update" | "local_weight_entry" | "api_v1";
}

export interface ShadowPlannedArtifact {
  readonly descriptor: ArtifactDescriptor<ShadowArtifactWriteMode>;
  /** The operation owner retains this capability; it never crosses untrusted control JSON. */
  readonly storage: SpoolHandle;
}

export interface ShadowFinishedPlan {
  readonly header: ArtifactPlanHeader;
  readonly artifacts: readonly ShadowPlannedArtifact[];
}

export interface RenderAcceptedBatch {
  /** serde_json struct field order, not recursively sorted JSON-object order. */
  readonly bytes: Uint8Array;
  readonly nextBatchIndex: number;
  readonly finalBatchAccepted: boolean;
}

export interface AndroidFrozenV4Renderer {
  /** Exact Rust-compatible render receipt bytes, independently checked by tests. */
  processBatch(bytes: Uint8Array, cancellation: CancellationProbe): Promise<RenderAcceptedBatch>;
  finish(cancellation: CancellationProbe): Promise<ShadowFinishedPlan>;
  /** Release only this renderer's spool/hash capabilities; repeated cleanup is harmless. */
  dispose(): Promise<void>;
}
