/** Render path identity only. Desktop generated paths retain their distinct NFD policy. */
export interface UnicodeRenderPolicy {
  readonly schema: "healthmd.migration_unicode_tables";
  readonly format_version: 1;
  readonly normalization_unicode_version: readonly [17, 0, 0];
  readonly casefold_unicode_version: readonly [9, 0, 0];
  readonly compatibility_decompositions: readonly (readonly [number, readonly number[]])[];
  readonly combining_classes: readonly (readonly [number, number])[];
  readonly canonical_compositions: readonly (readonly [number, number, number])[];
  readonly full_non_turkic_casefolds: readonly (readonly [number, readonly number[]])[];
  readonly accepted_time_zone_labels: readonly string[];
  readonly semantic_result_core_api_version: 3;
  readonly limits: Readonly<Record<UnicodePolicyLimit, number>>;
  readonly [metadata: string]: unknown;
}

export type UnicodePolicyLimit =
  | "semantic_config_bytes" | "semantic_batch_bytes" | "semantic_batch_records"
  | "semantic_record_bytes" | "semantic_selection_ids" | "semantic_session_records"
  | "semantic_session_bytes" | "semantic_session_owner_dates" | "semantic_extensions_per_record"
  | "semantic_extension_token_bytes" | "render_config_bytes" | "render_semantic_result_bytes"
  | "render_batch_bytes" | "render_batch_facts" | "render_batch_dates" | "render_session_dates"
  | "render_artifacts" | "render_artifact_bytes" | "render_total_inline_bytes";
