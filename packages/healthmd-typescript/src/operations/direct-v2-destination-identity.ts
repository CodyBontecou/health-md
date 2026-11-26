import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { ByteSink, JsonEntry } from '../encoding/types.js';

interface IdentityWithPath {
  readonly canonicalPath: string;
}

type DestinationIdentity =
  | (IdentityWithPath & { readonly platform: 'unix'; readonly device: string; readonly inode: string })
  | (IdentityWithPath & { readonly platform: 'windows'; readonly volumeSerialNumber: string; readonly fileIndex: string });

type DestinationObservation =
  | { readonly kind: 'missing_root' | 'root_unavailable' | 'missing_binding' }
  | { readonly kind: 'opened'; readonly identity: DestinationIdentity; readonly expectedSha256: string };

interface DestinationCheck {
  readonly phase: 'fresh_manifest' | 'retained_manifest' | 'finalize';
  readonly observation: DestinationObservation;
}

/** Verify a native-opened directory against the binding in the original wire request. */
export function admitsDirectV2Destination(
  operation: 'manifest' | 'finalize', expectedSha256: string, observation: unknown,
): boolean {
  if (observation === null || typeof observation !== 'object' || Array.isArray(observation)) return false;
  const facts = observation as Record<string, unknown>;
  const phaseMatches = operation === 'manifest'
    ? facts.phase === 'fresh_manifest' || facts.phase === 'retained_manifest'
    : facts.phase === 'finalize';
  return phaseMatches && Object.keys(facts).length === 3 &&
    expectedSha256.length === 64 && /^[a-f0-9]+$/.test(expectedSha256) &&
    facts.expectedSha256 === expectedSha256 && facts.observedSha256 === expectedSha256;
}

function numberEntry(key: string, lexeme: string, maximum?: bigint): JsonEntry {
  const value = exactScalars.parseU64(lexeme);
  if (value === undefined || (maximum !== undefined && value > maximum)) throw Error('invalid destination identity integer');
  return { key, value: { kind: 'number', lexeme } };
}

/** Write the native directory identity using the durable sorted-key JSON encoding. */
export async function writeDirectV2DestinationIdentity(
  identity: DestinationIdentity,
  sink: ByteSink,
  yieldToHost: () => Promise<void>,
): Promise<void> {
  const entries: JsonEntry[] = [{ key: 'canonical_path', value: { kind: 'string', value: identity.canonicalPath } }];
  if (identity.platform === 'unix') {
    entries.push(numberEntry('device', identity.device), numberEntry('inode', identity.inode));
  } else {
    entries.push(numberEntry('volume_serial_number', identity.volumeSerialNumber, 0xffff_ffffn),
      numberEntry('file_index', identity.fileIndex));
  }
  await losslessJson.writeCanonical({ kind: 'object', entries }, sink, yieldToHost);
}

/** Work from the native open result. The host retains the directory and the commit. */
export async function planDirectV2DestinationIdentity(
  { phase, observation }: DestinationCheck,
  hashIdentity: (identity: DestinationIdentity) => Promise<string>,
) {
  if (observation.kind !== 'opened') return { action: observation.kind };
  const sha256 = await hashIdentity(observation.identity);
  if (sha256 !== observation.expectedSha256) return { action: 'changed', sha256 };
  return { action: phase === 'fresh_manifest' ? 'validate_stage' : phase === 'retained_manifest' ? 'reuse_stage' : 'finalize', sha256 };
}
