import { renderDirectPairingReceipt } from '../operations/direct-pairing-receipt.js';

/** Private projection of the fixed, native-authorized synthetic CLI pairing success. */
export class PrivateSyntheticPairingReceiptScope extends Error {
  constructor() {
    super('Private synthetic pairing receipt unavailable.');
    this.name = 'PrivateSyntheticPairingReceiptScope';
  }
}

function readPairedPort(marker: unknown): number | undefined {
  if (marker === null || typeof marker !== 'object') return undefined;
  const prototype = Object.getPrototypeOf(marker);
  if ((prototype !== Object.prototype && prototype !== null) ||
      !Object.isFrozen(marker) || Reflect.ownKeys(marker).length !== 3) return undefined;

  const fields: unknown[] = [];
  for (const key of ['version', 'outcome', 'port']) {
    const field = Object.getOwnPropertyDescriptor(marker, key);
    if (!field || !Object.hasOwn(field, 'value')) return undefined;
    fields.push(field.value);
  }
  const [version, outcome, port] = fields;
  return version === 1 && outcome === 'paired' && typeof port === 'number' &&
    Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}

/** Accept one host marker. The sole variable field is the public receipt port. */
export function projectSuccessfulSyntheticPairingReceipt(marker: unknown): string {
  if (arguments.length === 1) {
    try {
      const port = readPairedPort(marker);
      if (port !== undefined) {
        return renderDirectPairingReceipt({
          installationId: '01234567-89ab-4cde-8012-3456789ac301',
          displayName: 'Synthetic iPhone refreshed',
          platform: 'ios',
          port,
          addresses: [],
        });
      }
    } catch {
      // Inspection failures have the same fixed unavailable result.
    }
  }
  throw new PrivateSyntheticPairingReceiptScope();
}
