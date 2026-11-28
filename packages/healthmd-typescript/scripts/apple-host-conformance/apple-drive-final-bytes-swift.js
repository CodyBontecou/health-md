(function merge(intent, prior, incoming, recordProfile, mergeScopedNote) {
  const { decodeBase64UrlNoPad } = modules["encoding/base64-url-decode.js"];
  const { encodeBase64UrlNoPad } = modules["encoding/base64-url.js"];
  const { mergeAppleDriveFinalBytes } = modules["operations/internal/apple-drive-final-bytes.js"];
  const baseline = prior === null ? null : decodeBase64UrlNoPad(prior);
  const fragment = decodeBase64UrlNoPad(incoming);
  if (baseline === undefined || fragment === undefined) throw Error("Invalid byte input");
  const dailyNotePolicy = recordProfile === null ? undefined : {
    recordProfile,
    merge(existing) {
      const merged = mergeScopedNote(existing);
      if (typeof merged !== "string") throw Error("Native scoped-note policy failed");
      return merged;
    },
  };
  const result = mergeAppleDriveFinalBytes({ intent, baseline, fragment, dailyNotePolicy });
  return result.outcome === "merged"
    ? { outcome: "merged", bytes: encodeBase64UrlNoPad(result.bytes) }
    : { outcome: "remote_conflict" };
})
