import type { CancellationProbe } from '../android-frozen-daily-shadow.types.js';
import { planAppleV11FDailyJsonShadow } from './apple-v11-f-daily-json-shadow.js';
import { planAppleV11FRangeJsonShadow } from './apple-v11-f-range-json-shadow.js';

type Sha256 = (chunks: readonly Uint8Array[]) => Promise<string>;

/** Replay the full raw Rust plan. The native probe selects only its range item. */
export async function planAppleV11FFullJsonShadow(
  frames: readonly [
    renderConfiguration: Uint8Array,
    completedSemanticResult: Uint8Array,
    renderBatch: Uint8Array,
  ],
  sha256: Sha256,
  cancellation: CancellationProbe,
) {
  if (cancellation.isCancelled()) throw Error('cancelled');
  // Bound copies before the child comparators admit the exact frames.
  if (frames.length !== 3 || frames.some(frame => !(frame instanceof Uint8Array) || frame.length > 4096)) {
    throw Error('unsupported_frame_scope');
  }
  const config = new Uint8Array(frames[0]);
  const semantic = new Uint8Array(frames[1]);
  const batch = new Uint8Array(frames[2]);

  // The range comparator admits all three snapshots before the daily phase
  // can hash artifacts. Send no plan result until both phases have completed.
  const range = await planAppleV11FRangeJsonShadow([config, semantic, batch], sha256, cancellation);
  const daily = await planAppleV11FDailyJsonShadow([config, batch], sha256, cancellation);
  if (cancellation.isCancelled()) throw Error('cancelled');
  return {
    plan: {
      ...daily.plan,
      items: [...daily.plan.items, ...range.plan.items],
      total_byte_count: daily.plan.total_byte_count + range.plan.total_byte_count,
    },
    artifactBytes: [...daily.artifactBytes, range.artifactBytes],
  };
}
