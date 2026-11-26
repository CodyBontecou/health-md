import { encodeUtf8 } from '../encoding/utf8.js';
import { fields, label, type Fields } from './direct-v2-json-shape.js';

function objectAt(source: Fields | undefined, key: string): Fields | undefined {
  const value = source?.get(key);
  return value && fields(value);
}

/** Bind the authenticated acceptance to the original request and local installation. */
export function admitDirectV2ExportAcceptance(
  request: Fields | undefined, accepted: Fields | undefined, facts: unknown,
): number | undefined {
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return undefined;
  const { destination, startDay, endDay, zoneKnown, acceptedAtNanos } = facts as Record<string, unknown>;
  const peer = objectAt(accepted, 'peer_binding');
  const selection = objectAt(request, 'date_selection');
  const range = objectAt(accepted, 'resolved_range');
  const product = objectAt(request, 'product');
  const productId = label(product, 'product_id');
  const zone = label(range, 'time_zone_id');
  if (!selection || !range || !product || typeof destination !== 'string' ||
      label(peer, 'source_installation_id') !== label(request, 'source_installation_id') ||
      label(peer, 'destination_installation_id') !== destination ||
      productId !== label(accepted, 'product_id') || zoneKnown !== true ||
      !zone || (encodeUtf8(zone)?.length ?? Infinity) > 64 ||
      typeof acceptedAtNanos !== 'number' || !Number.isInteger(acceptedAtNanos) ||
      acceptedAtNanos < 0 || acceptedAtNanos >= 2_000_000_000) return undefined;

  const datesMatch = label(selection, 'type') === 'exact'
    ? label(range, 'start_date') === label(selection, 'start_date') &&
      label(range, 'end_date') === label(selection, 'end_date')
    : typeof startDay === 'number' && typeof endDay === 'number' &&
      Number.isSafeInteger(startDay) && Number.isSafeInteger(endDay) && startDay <= endDay;
  const provider = label(accepted, 'provider_id');
  const settings = label(accepted, 'settings_snapshot_sha256');
  const productMatches = productId === 'android_provider_native_snapshot_v1'
    ? provider === label(product, 'provider_id') && settings === undefined
    : productId === 'generated_files_v1' && provider === undefined && settings !== undefined;
  return datesMatch && productMatches ? acceptedAtNanos : undefined;
}
