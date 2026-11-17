/** Private, ephemeral shadow host v1. Public export and persisted engine versions are unchanged. */
export const DAILY_SHADOW_INTERFACE_VERSION = 1;
export const DAILY_SHADOW_CHUNK_BYTES = 65_536;

export const DAILY_SHADOW_LIMITS = Object.freeze({
  semanticConfigurationBytes: 262_144,
  semanticBatchBytes: 1_048_576,
  renderConfigurationBytes: 262_144,
  renderBatchBytes: 2_097_152,
  semanticResultBytes: 33_554_432,
  artifactBytes: 8_388_608,
  apiArtifactBytes: 33_554_432,
  totalArtifactBytes: 33_554_432,
  // A completed semantic result and all artifacts may coexist. Input uploads are separate.
  nativeSpoolBytes: 67_108_864,
});

declare const hashHandleBrand: unique symbol;
declare const spoolHandleBrand: unique symbol;
export type Sha256Handle = string & { readonly [hashHandleBrand]: true };
export type SpoolHandle = string & { readonly [spoolHandleBrand]: true };

export interface ByteDescriptor {
  readonly byteCountDecimal: string;
  readonly sha256: string;
}

/** The adapter validates session ownership and bounds again; TypeScript brands are not authority. */
export interface ShadowSha256Port {
  create(): Promise<Sha256Handle>;
  update(handle: Sha256Handle, bytes: Uint8Array): Promise<void>;
  finish(handle: Sha256Handle): Promise<string>;
  discard(handle: Sha256Handle): Promise<void>;
}

/** Bounded in-memory chunks only. No destination, path, file, credential or network capability. */
export interface ShadowSpoolPort {
  begin(purpose: "semantic_result" | "artifact" | "api_artifact", maximumByteCountDecimal: string): Promise<SpoolHandle>;
  append(handle: SpoolHandle, offsetDecimal: string, bytes: Uint8Array): Promise<void>;
  seal(handle: SpoolHandle, descriptor: ByteDescriptor): Promise<void>;
  read(handle: SpoolHandle, offsetDecimal: string, maximumBytes: number): Promise<Uint8Array>;
  drop(handle: SpoolHandle): Promise<void>;
}

export interface CancellationProbe {
  isCancelled(): boolean;
}

export interface AndroidDailyShadowPorts {
  readonly sha256: ShadowSha256Port;
  readonly spool: ShadowSpoolPort;
  /** An asynchronous native tick, not an endlessly resolved microtask or ambient timer. */
  yieldToHost(): Promise<void>;
}

export interface SemanticProgressReceipt {
  readonly state: "processing" | "completed" | "cancelled";
  readonly nextBatchIndex: number;
  /** The exact canonical result of this accepted batch, including nonfinal/cancelled results. */
  readonly result: ByteDescriptor;
}

export interface RenderBatchReceipt {
  readonly nextBatchIndex: number;
  readonly finalBatchAccepted: boolean;
}

export interface ArtifactPlanHeader {
  readonly schema: "healthmd.artifact_plan";
  readonly artifactPlanVersion: 1;
  readonly requestId: string;
  readonly sessionId: string;
  readonly profile: "android_frozen_v4";
  readonly artifactCount: number;
  readonly totalByteCountDecimal: string;
}

export type ShadowArtifactWriteMode = "overwrite" | "append" | "markdown_merge" | "api_post";

export interface ArtifactDescriptor<Mode extends ShadowArtifactWriteMode = "overwrite"> extends ByteDescriptor {
  readonly artifactId: string;
  readonly relativePath: string;
  readonly mediaType: string;
  readonly writeMode: Mode;
}

export type ShadowHostErrorCode =
  | "host_scope_unsupported" | "host_sequence_invalid" | "host_limit_exceeded"
  | "host_digest_mismatch" | "host_busy" | "host_disposed" | "host_cancelled"
  | "host_unavailable" | "host_output_invalid";

export interface AndroidFrozenDailyShadowSession<Mode extends ShadowArtifactWriteMode = "overwrite"> {
  acceptSemanticConfiguration(bytes: Uint8Array): Promise<void>;
  processSemanticBatch(bytes: Uint8Array): Promise<SemanticProgressReceipt>;
  /** Latest successfully committed semantic result; a rejected batch cannot replace it. */
  semanticResultDescriptor(): Promise<ByteDescriptor>;
  readSemanticResult(offsetDecimal: string, maximumBytes: number): Promise<Uint8Array>;
  /** Rendering consumes this session's own completed TS result, never a caller replacement. */
  acceptRenderConfiguration(bytes: Uint8Array): Promise<void>;
  processRenderBatch(bytes: Uint8Array): Promise<RenderBatchReceipt>;
  finish(): Promise<ArtifactPlanHeader>;
  artifactDescriptor(index: number): Promise<ArtifactDescriptor<Mode>>;
  readArtifact(index: number, offsetDecimal: string, maximumBytes: number): Promise<Uint8Array>;
  cancel(): void;
  dispose(): Promise<void>;
}

/** The API operation may retain ordinary local helpers beside its API envelope. */
export type AndroidFrozenApiShadowSession = AndroidFrozenDailyShadowSession<"overwrite" | "api_post">;

/** @internal Append-only candidate; no destination or persisted engine authority. */
export type AndroidFrozenAppendShadowSession = AndroidFrozenDailyShadowSession<"append">;

/** @internal Direct UPDATE only; ordinary local/API/append session modes are unchanged. */
export type AndroidFrozenDirectUpdateShadowSession = AndroidFrozenDailyShadowSession<"markdown_merge" | "overwrite">;
