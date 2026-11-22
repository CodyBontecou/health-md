const { planSharedSetupImport, planSharedSetupCandidate } = modules["operations/shared-setup-profile-registry.js"];
const { encodeUtf8, decodeUtf8 } = modules["encoding/utf8.js"];
const { decodeBase64UrlNoPad } = modules["encoding/base64-url-decode.js"];
const maximumSourceBytes = 4 * 1024 * 1024;
const maximumSnapshotBytes = 256 * 1024;
const invalidRequest = '{"ok":false,"reason":"invalid_request"}';

// App-free conformance entry. No native authority or callback is exposed to the bundle.
async function execute(sourceJSON, nativeRequestJSON, target) {
  if (typeof sourceJSON !== "string" || sourceJSON.length > maximumSourceBytes ||
      typeof nativeRequestJSON !== "string" || nativeRequestJSON.length > maximumSnapshotBytes) {
    return invalidRequest;
  }
  try {
    const source = encodeUtf8(sourceJSON);
    const nativeRequest = encodeUtf8(nativeRequestJSON);
    if (source === undefined || source.length > maximumSourceBytes ||
        nativeRequest === undefined || nativeRequest.length > maximumSnapshotBytes) return invalidRequest;
    const request = JSON.parse(nativeRequestJSON);
    if (request === null || typeof request !== "object" || Array.isArray(request)) return invalidRequest;
    const preview = await planSharedSetupImport(source, target, async () => {});
    if (!preview.ok) return JSON.stringify(preview);
    return JSON.stringify(planSharedSetupCandidate(preview.preview, request));
  } catch {
    return invalidRequest;
  }
}

// The Android conformance bridge has a 64 KiB byte channel separate from its 1 KiB control frame.
function decodeChunk(chunk) {
  if (typeof chunk !== "string" || chunk.length > 87_384 || chunk.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(chunk)) return undefined;
  const bytes = decodeBase64UrlNoPad(chunk.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_"));
  return bytes !== undefined && bytes.length <= 65_536 ? bytes : undefined;
}

async function executeChunk(sourceJSON, chunk, target) {
  const bytes = decodeChunk(chunk);
  if (bytes === undefined) return invalidRequest;
  const request = decodeUtf8(bytes);
  return request === undefined ? invalidRequest : execute(sourceJSON, request, target);
}

// A private framed observation. Result rows are read individually to keep every reply bounded.
function createPreviewObservation(yieldToHost) {
  let upload;
  let completed;
  const invalid = Object.freeze({ok: false, reason: "invalid_request"});
  function reset() {
    upload = undefined;
    completed = undefined;
  }
  async function exchange(control, chunk) {
    if (control.phase === "open") {
      reset();
      if (chunk !== "" || !Number.isSafeInteger(control.length) || control.length < 0) return invalid;
      if (control.length > maximumSourceBytes) return {ok: false, reason: "too_large"};
      upload = {bytes: new Uint8Array(control.length), received: 0, finishing: false};
      return {ok: true};
    }
    if (control.phase === "profile") {
      if (chunk !== "" || completed === undefined || !Number.isSafeInteger(control.index) ||
          control.index < 0 || control.index >= completed.profiles.length) return invalid;
      const profile = completed.profiles[control.index];
      return {
        ok: true,
        bundleId: profile.source.bundle_id,
        name: profile.source.name,
        supportedMetricIds: [...new Set([...profile.enabledMetrics, ...profile.individualMetrics]
          .map(({semanticId}) => semanticId))].sort(),
        unavailableMetricIds: profile.unavailableSemanticIds,
        destinationKind: profile.source.destination.kind,
        destinationKindIsSupported: profile.destinationKindIsSupported,
        hasSchedule: profile.source.schedule !== null,
        hasAppleExtension: profile.source.platform_extensions.apple !== null,
        hasAndroidExtension: profile.source.platform_extensions.android !== null,
      };
    }
    const current = upload;
    if (current === undefined || current.finishing) return invalid;
    if (control.phase === "append") {
      const bytes = decodeChunk(chunk);
      if (bytes === undefined || bytes.length === 0 || control.offset !== current.received ||
          bytes.length > current.bytes.length - current.received) {
        reset();
        return invalid;
      }
      current.bytes.set(bytes, current.received);
      current.received += bytes.length;
      return {ok: true};
    }
    if (control.phase !== "finish" || chunk !== "" || current.received !== current.bytes.length) {
      reset();
      return invalid;
    }
    current.finishing = true;
    try {
      const reply = await planSharedSetupImport(current.bytes, "android", async () => {
        await yieldToHost();
        if (current !== upload) throw new Error("cancelled");
      });
      if (current !== upload) return invalid;
      upload = undefined;
      if (!reply.ok) return reply;
      completed = reply.preview;
      return {ok: true, activeBundleId: completed.activeBundleId, profileCount: completed.profiles.length};
    } catch {
      if (current === upload) reset();
      return invalid;
    }
  }
  return Object.freeze({exchange, cancel: reset});
}

return Object.freeze({execute, executeChunk, createPreviewObservation});
