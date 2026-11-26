import { encodeDirectV1ExportRequest } from "../../protocol/direct-v1-export-request.js";
import { encodeUtf8 } from "../../encoding/utf8.js";
import {
  buildDirectV1ExtractInvocation, buildDirectV1GeneratedInvocation, buildDirectV1RawInvocation,
} from "../../operations/direct-v1-export-invocation.js";
import { serializeDesktopJson } from "../json.js";
import { prepareDirectV2ExportInvocation } from "./direct-v2-export-invocation.js";

type Check = (value: unknown) => boolean;
type Shape = Readonly<Record<string, Check>>;
type Fields = Record<string, unknown>;
type Hash = (bytes: Uint8Array) => Promise<string>;

const text: Check = value => typeof value === "string";
const bool: Check = value => typeof value === "boolean";
const u32: Check = value => typeof value === "number" &&
  Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
const strings: Check = value => Array.isArray(value) && value.every(text);
const oneOf = (...values: readonly unknown[]): Check => value => values.includes(value);

function object(value: unknown): Fields | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
}

function shape(value: unknown, required: Shape, optional: Shape = {}): boolean {
  const fields = object(value);
  if (fields === undefined) return false;
  return Object.keys(required).every(key => Object.hasOwn(fields, key)) &&
    Object.entries(fields).every(([key, item]) => {
      const check = Object.hasOwn(required, key) ? required[key] : Object.hasOwn(optional, key) ? optional[key] : undefined;
      return check?.(item) === true;
    });
}

const dates: Check = value => shape(value, {}, { yesterday: bool, last: u32, from: text, to: text, all: bool });
const selection: Check = value => shape(value, {}, {
  metricIds: strings, categories: strings, sourceIds: strings, fieldPointers: strings, objectPaths: strings,
  allMetrics: bool, detail: oneOf("summary", "lossless"),
});
const commonInput = { dates, selection, timeoutSeconds: u32 };
const nativeContext = { jobId: text, createdAt: text, localToday: text };
const v1GeneratedInput = {
  ...commonInput, useDeviceSettings: bool,
  nativeDestination: (value: unknown) => shape(value, { rootPath: text, absolute: bool }),
};
const v1RawInput = { ...commonInput, fullCorpus: bool, destinationSupplied: bool, useDeviceSettings: bool, profileSupplied: bool };
const v1Profile: Check = value => shape(value, { profileID: text }, { name: text });
const v2GeneratedInput = { ...commonInput, useDeviceSettings: bool, mode: oneOf("generated"), outputSupplied: bool,
  nativeDestination: (value: unknown) => shape(value, { bindingSha256: text }, { displayName: text }) };
const v2RawInput = { ...commonInput, useDeviceSettings: bool, mode: oneOf("raw"),
  destinationSupplied: bool, fullCorpus: bool };

function requireFrame(condition: boolean): asserts condition {
  if (!condition) throw new Error("invalid native export comparison");
}

async function digest(value: unknown, hash: Hash) {
  const bytes = encodeUtf8(serializeDesktopJson(value));
  requireFrame(bytes !== undefined);
  return { bytes: bytes.length, sha256: await hash(bytes) };
}

async function appleRequestDigest(value: unknown, hash: Hash, yieldToHost: () => Promise<void>) {
  const body = encodeUtf8(serializeDesktopJson(value));
  requireFrame(body !== undefined);
  const { fingerprint } = await encodeDirectV1ExportRequest(body, hash, yieldToHost);
  return { bytes: body.length, sha256: fingerprint };
}

/** Rebuild one native-admitted export request and return only its comparison metadata. */
export async function replayDirectExportInvocation(initial: unknown, hash: Hash, yieldToHost: () => Promise<void>) {
  const frame = object(initial);
  requireFrame(frame !== undefined && shape(frame, {
    version: oneOf(1), role: oneOf("direct_export_invocation_compare"), protocol: oneOf(1, 2),
    mode: oneOf("generated", "raw", "extract"), input: value => object(value) !== undefined,
    context: value => object(value) !== undefined,
  }));
  const { context, input, mode, protocol } = frame;
  if (protocol === 2) {
    requireFrame(shape(context, { ...nativeContext, sourceInstallationId: text }) && (
      mode === "generated" && shape(input, v2GeneratedInput, { profileId: text }) ||
      mode === "raw" && shape(input, v2RawInput, { profileId: text, provider: text, rawFormat: oneOf("json", "ndjson") })
    ));
    const result = await prepareDirectV2ExportInvocation(
      input as Parameters<typeof prepareDirectV2ExportInvocation>[0],
      context as Parameters<typeof prepareDirectV2ExportInvocation>[1], hash, yieldToHost,
    );
    return {
      requestSha256: result.fingerprint, timeoutSeconds: result.timeoutSeconds,
      envelope: { bytes: result.envelope.length, sha256: await hash(result.envelope) },
    };
  }
  requireFrame(shape(context, nativeContext));
  const owner = context as Parameters<typeof buildDirectV1GeneratedInvocation>[1];
  if (mode === "generated") {
    requireFrame(shape(input, v1GeneratedInput, { profile: v1Profile }));
    const result = buildDirectV1GeneratedInvocation(input as Parameters<typeof buildDirectV1GeneratedInvocation>[0], owner);
    return { request: await appleRequestDigest(result.request, hash, yieldToHost), timeoutSeconds: result.timeoutSeconds };
  }
  if (mode === "raw") {
    requireFrame(shape(input, v1RawInput));
    const result = buildDirectV1RawInvocation(input as Parameters<typeof buildDirectV1RawInvocation>[0], owner);
    return { request: await appleRequestDigest(result.request, hash, yieldToHost), timeoutSeconds: result.timeoutSeconds };
  }
  requireFrame(shape(input, commonInput));
  const result = buildDirectV1ExtractInvocation(input as Parameters<typeof buildDirectV1ExtractInvocation>[0], owner);
  return { request: await appleRequestDigest(result.request, hash, yieldToHost), projection: await digest(result.projectionPointers, hash),
    timeoutSeconds: result.timeoutSeconds };
}
