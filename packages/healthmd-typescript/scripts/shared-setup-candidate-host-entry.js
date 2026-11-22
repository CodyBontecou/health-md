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
async function executeChunk(sourceJSON, chunk, target) {
  if (typeof chunk !== "string" || chunk.length > 87_384 || chunk.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(chunk)) return invalidRequest;
  const bytes = decodeBase64UrlNoPad(chunk.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_"));
  if (bytes === undefined || bytes.length > 65_536) return invalidRequest;
  const request = decodeUtf8(bytes);
  return request === undefined ? invalidRequest : execute(sourceJSON, request, target);
}

return Object.freeze({execute, executeChunk});
