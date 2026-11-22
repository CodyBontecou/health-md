const { planSharedSetupCandidate } = modules["operations/shared-setup-profile-registry.js"];
const { encodeUtf8, decodeUtf8 } = modules["encoding/utf8.js"];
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

async function executeChunk(sourceJSON, chunk, target) {
  const bytes = decodeChunk(chunk);
  if (bytes === undefined) return invalidRequest;
  const request = decodeUtf8(bytes);
  return request === undefined ? invalidRequest : execute(sourceJSON, request, target);
}

return Object.freeze({execute, executeChunk, createPreviewObservation});
