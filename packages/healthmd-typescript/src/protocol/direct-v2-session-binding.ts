import { exactScalars } from '../encoding/numbers.js';
import { encodeUtf8 } from '../encoding/utf8.js';

type Product = 'generated_files_v1' | 'android_provider_native_snapshot_v1' | 'android_daily_records_v1';

interface Peer {
  readonly source_installation_id: string;
  readonly destination_installation_id: string;
}

interface Binding {
  readonly job: string;
  readonly peer: Peer;
  readonly fingerprint: string;
}

interface ExactSession {
  readonly request: string;
  readonly accepted: string;
  readonly session: string;
  /** Whole-second wire serialization omits these native timestamp fractions. */
  readonly nanos: readonly [number, number, number, number];
}

type V2SessionInput =
  | {
    readonly phase: 'initial';
    readonly scope: 1 | null;
    readonly requestBody: string;
    readonly job: string;
    readonly source: string;
    readonly product: Product;
    readonly accepted: Binding & { readonly product: Product };
    readonly session: Binding & { readonly targetBytes: string };
  }
  | {
    readonly phase: 'reopen';
    readonly scope: 1 | null;
    readonly candidate: ExactSession;
    readonly saved: { readonly scope: 1 | null; readonly version: number; readonly exact: ExactSession };
  };

function sameSession(a: ExactSession, b: ExactSession): boolean {
  return a.request === b.request && a.accepted === b.accepted && a.session === b.session &&
    a.nanos.every((fraction, index) => fraction === b.nanos[index]);
}

/** Compare the receiver's binding and immutable on-disk session without exercising journal authority. */
export async function assessDirectV2SessionBinding(
  input: V2SessionInput,
  sha256: (bytes: Uint8Array) => Promise<string>,
) {
  if (input.phase === 'reopen') {
    const { saved, scope, candidate } = input;
    if ((saved.scope !== null && saved.scope !== scope) || !sameSession(candidate, saved.exact)) {
      return { action: 'refuse', reason: 'durable v2 transfer session changed' };
    }
    const version = saved.scope === null ? 3 : 4;
    return { action: saved.version === version ? 'reuse' : 'upgrade', version };
  }
  if (input.scope !== null && input.product !== 'generated_files_v1') {
    return { action: 'refuse', reason: 'scoped note negotiation requires generated files' };
  }
  const request = encodeUtf8(input.requestBody);
  if (!request) throw Error('invalid canonical v2 request bytes');
  const fingerprint = await sha256(request);
  const { accepted, session } = input;
  const target = exactScalars.parseU64(session.targetBytes);
  if (input.job !== accepted.job || input.job !== session.job ||
      input.source !== accepted.peer.source_installation_id ||
      accepted.peer.source_installation_id !== session.peer.source_installation_id ||
      accepted.peer.destination_installation_id !== session.peer.destination_installation_id ||
      input.product !== accepted.product || fingerprint !== accepted.fingerprint ||
      fingerprint !== session.fingerprint || target === undefined ||
      target < 32n * 1024n ** 2n || target > 64n * 1024n ** 2n) {
    return { action: 'refuse', reason: 'v2 request, acceptance, and session do not agree' };
  }
  return { action: 'admit' };
}
