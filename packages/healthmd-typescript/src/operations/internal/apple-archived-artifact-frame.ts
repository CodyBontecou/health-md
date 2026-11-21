import { encodeUtf8 } from '../../encoding/utf8.js';

export type AppleArchivedSha256 = (chunks: readonly Uint8Array[]) => Promise<string>;

export function appleArchivedIdentifier(value: string, invalid: () => never): Uint8Array {
  const bytes = value.length <= 128 ? encodeUtf8(value) : undefined;
  if (!bytes?.length || bytes.length > 128 || /[\/\\{}\u0000-\u001f\u007f-\u009f]/u.test(value)) invalid();
  return bytes;
}

async function hash(
  sha256: AppleArchivedSha256,
  chunks: readonly Uint8Array[],
  unavailable: () => never,
): Promise<string> {
  try {
    const digest = await sha256(chunks);
    if (typeof digest === 'string' && digest.length === 64 && /^[0-9a-f]{64}$/u.test(digest)) return digest;
  } catch {
    // Treat diagnostics from the native SHA capability as private.
  }
  return unavailable();
}

/** Shared by the two archived fallback Bases routes, after separate admission. */
export async function identifyAppleArchivedArtifact<MediaType extends string, Mode extends string>(
  authority: {
    readonly profile: 'apple_health_data_v7' | 'apple_health_data_v8';
    readonly requestIdBytes: Uint8Array;
    readonly sessionIdBytes: Uint8Array;
    readonly unavailable: () => never;
  },
  relativePath: string,
  mediaType: MediaType,
  writeMode: Mode,
  bytes: Uint8Array,
  sha256: AppleArchivedSha256,
) {
  const contentDigest = await hash(sha256, [new Uint8Array(bytes)], authority.unavailable);
  const fields = [authority.requestIdBytes, authority.sessionIdBytes,
    ...[authority.profile, relativePath, mediaType, writeMode, contentDigest].map(value => encodeUtf8(value)!)];
  const identity = [encodeUtf8('healthmd.artifact_id.v1\0')!];
  for (const field of fields) {
    const length = new Uint8Array(8);
    // Profile admission bounds every field below 2^32; preserve Rust's u64 width.
    new DataView(length.buffer).setUint32(4, field.byteLength, false);
    identity.push(length, field);
  }
  return {
    artifact_id: await hash(sha256, identity, authority.unavailable),
    relative_path: relativePath,
    media_type: mediaType,
    write_mode: writeMode,
    byte_count: bytes.byteLength,
    sha256: contentDigest,
  };
}
