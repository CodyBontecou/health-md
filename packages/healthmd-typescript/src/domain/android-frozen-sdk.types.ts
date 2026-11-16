import type { ExactScalarCodec, JsonValue, LosslessJsonCodec } from "../encoding/types.js";
import type { CancellationProbe } from "../operations/android-frozen-daily-shadow.types.js";

/** Only the existing Android frozen-v4 SDK aggregate/dependency path is admitted initially. */
export interface AndroidFrozenSdkDependencies {
  readonly json: LosslessJsonCodec;
  readonly scalars: ExactScalarCodec;
  readonly yieldToHost: () => Promise<void>;
}

export interface AndroidFrozenSdkSemanticSession {
  /** Canonical-result AST; callers stream it unchanged through the canonical byte writer. */
  processBatch(bytes: Uint8Array, cancellation: CancellationProbe): Promise<JsonValue>;
}

export interface ShadowDomainPolicy {
  readonly semantic_result_core_api_version: 3;
  readonly accepted_time_zone_labels: readonly string[];
  readonly limits: Readonly<{
    semantic_config_bytes: number;
    semantic_batch_bytes: number;
    semantic_batch_records: number;
    semantic_record_bytes: number;
    semantic_selection_ids: number;
    semantic_session_records: number;
    semantic_session_bytes: number;
    semantic_session_owner_dates: number;
    semantic_extensions_per_record: number;
    semantic_extension_token_bytes: number;
  }>;
}
