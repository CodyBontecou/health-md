export interface DirectPairingReceiptInput {
  readonly installationId: string;
  readonly displayName: string;
  readonly platform: 'ios' | 'android';
  readonly port: number;
  readonly addresses: readonly {
    readonly address: string;
    readonly interface: string;
    readonly tailscale: boolean;
  }[];
}

// Input comes from an authenticated native pairing result and native listener metadata.
// Keep member order identical to the Rust JSON writer, including nested addresses.
export function renderDirectPairingReceipt(input: DirectPairingReceiptInput): string {
  return JSON.stringify(directPairingReceipt(input), null, 2) + '\n';
}

export function directPairingReceipt(input: DirectPairingReceiptInput) {
  return {
    device: {
      installation_id: input.installationId,
      name: input.displayName,
      platform: input.platform,
    },
    listener: {
      addresses: input.addresses.map(address => ({
        address: address.address,
        interface: address.interface,
        tailscale: address.tailscale,
      })),
      port: input.port,
      service_type: null,
      transport: 'manual-ip',
    },
    schema: 'healthmd.direct_pairing_result',
    schema_version: 1,
    status: 'success',
  };
}
