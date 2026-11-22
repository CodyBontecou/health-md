/** Lossless parser AST: duplicate object entries and original numeric tokens survive parsing. */
export type JsonValue =
  | Readonly<{ kind: "null" }>
  | Readonly<{ kind: "boolean"; value: boolean }>
  | Readonly<{ kind: "string"; value: string }>
  | Readonly<{ kind: "number"; lexeme: string }>
  | Readonly<{ kind: "array"; items: readonly JsonValue[] }>
  | Readonly<{ kind: "object"; entries: readonly JsonEntry[] }>;

export interface JsonEntry {
  readonly key: string;
  readonly value: JsonValue;
}

/** Writers emit bounded chunks instead of constructing an entire inline artifact first. */
export interface ByteSink {
  /** Each write is at most 65,536 bytes; serializers split escaped scalars as well as arrays. */
  write(bytes: Uint8Array): Promise<void>;
}

export interface JsonParseOptions {
  readonly maximumBytes: number;
  readonly limits?: JsonStructuralLimits;
  /** Yield without deciding domain cancellation; its exact precedence belongs to the session. */
  readonly yieldToHost: () => Promise<void>;
}

export interface JsonStructuralLimits {
  /** Depth of the root is zero. Object keys count as text, rather than JSON values. */
  readonly maximumDepth: number;
  readonly maximumValues: number;
  readonly maximumContainerEntries: number;
  readonly maximumStringScalars: number;
}

export type JsonParseResult =
  | Readonly<{ ok: true; value: JsonValue }>
  | Readonly<{ ok: false; reason: "malformed" | "too_large" }>;

export interface LosslessJsonCodec {
  parse(bytes: Uint8Array, options: JsonParseOptions): Promise<JsonParseResult>;
  /** Generic Serde Value semantics: duplicate keys last-win, scalar key order, exact number policy. */
  writeCanonical(value: JsonValue, sink: ByteSink, yieldToHost: () => Promise<void>): Promise<void>;
}

export type ExactNumber =
  | Readonly<{ representation: "signed_integer"; decimal: string }>
  | Readonly<{ representation: "unsigned_integer"; decimal: string }>
  | Readonly<{ representation: "binary64"; bits: string }>;

export interface ExactScalarCodec {
  encodeUtf8(value: string): Uint8Array | undefined;
  decodeUtf8(bytes: Uint8Array): string | undefined;
  compareStrings(left: string, right: string): -1 | 0 | 1;
  parseI64(decimal: string): bigint | undefined;
  parseU64(decimal: string): bigint | undefined;
  /** Semantic exact-number wrappers retain the incumbent 128-bit range independently of JSON u64. */
  parseI128(decimal: string): bigint | undefined;
  parseU128(decimal: string): bigint | undefined;
  binary64FromBits(bits: string): number | undefined;
  binary64Bits(value: number): string | undefined;
  /** Preserve the locked default-Serde parser, including its observed decimal rounding behavior. */
  parseSerdeNumber(lexeme: string): ExactNumber | undefined;
  formatSerdeNumber(value: ExactNumber): string | undefined;
}
