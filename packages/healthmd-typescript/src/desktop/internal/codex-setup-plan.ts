import { directPairingReceipt, type DirectPairingReceiptInput } from "../../operations/direct-pairing-receipt.js";

const defaultDirectPort = 17_647;
const exportTools = [
  "healthmd_export_files", "healthmd_export_raw", "healthmd_export_job_resume", "healthmd_export_job_cancel",
] as const;

interface NativeCodexSetupBinding {
  readonly command: string;
  readonly configPath: string;
  readonly deviceId: string | null;
  readonly port: number;
}

type NativePairing =
  | { readonly status: "skipped" | "already_paired" }
  | ({ readonly status: "paired" } & Pick<DirectPairingReceiptInput, "displayName" | "port" | "addresses">);

/** Build the owned settings and receipt for a native configuration commit. */
export function planCodexSetup(
  binding: NativeCodexSetupBinding, changed: boolean, pairing: NativePairing = { status: "skipped" },
) {
  if (pairing.status !== "skipped" && binding.deviceId === null) {
    throw new TypeError("Paired Codex setup requires a native device.");
  }
  const args = binding.deviceId === null ? [] : ["--device", binding.deviceId];
  if (binding.port !== defaultDirectPort) args.push("--port", String(binding.port));
  args.push("mcp", "serve");
  const settings = {
    command: binding.command, args, enabled: true,
    startup_timeout_sec: 10, tool_timeout_sec: 1_200, default_tools_approval_mode: "prompt",
    tools: Object.fromEntries(exportTools.map(tool => [tool, { approval_mode: "prompt" }])),
  };
  return {
    settings,
    receipt: {
      schema: "healthmd.codex_setup", schema_version: 1, status: "success",
      configuration: {
        host: "codex", path: binding.configPath, changed, command: binding.command, args,
        same_executable_identity: true, export_approval_mode: "prompt",
      },
      pairing: {
        status: pairing.status,
        device_id: binding.deviceId,
        receipt: pairing.status === "paired" && binding.deviceId !== null ? directPairingReceipt({
          installationId: binding.deviceId, displayName: pairing.displayName, platform: "ios",
          port: pairing.port, addresses: pairing.addresses,
        }) : null,
      },
      restart_codex: changed,
      message: pairing.status === "skipped"
        ? "Codex is configured. Run `healthmd setup codex` with Health.md open on iPhone to pair."
        : "Codex is configured for the paired iPhone. Restart Codex, keep Health.md foreground, and call healthmd_doctor.",
    },
  };
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const nativePath = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0");
const canonicalDevice = (value: unknown): value is string | null =>
  value === null || typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

function nativePairing(input: unknown): NativePairing {
  const pairing = object(input);
  if (pairing?.status === "already_paired" && Object.keys(pairing).length === 1) {
    return { status: "already_paired" };
  }
  if (pairing?.status !== "paired" || Object.keys(pairing).length !== 4 ||
      !nativePath(pairing.displayName) || typeof pairing.port !== "number" ||
      !Number.isInteger(pairing.port) || pairing.port < 1 || pairing.port > 65_535 ||
      !Array.isArray(pairing.addresses) || pairing.addresses.length > 32) {
    throw new TypeError("Invalid native Codex pairing result.");
  }
  const addresses = pairing.addresses.map((value: unknown) => {
    const address = object(value);
    if (!address || Object.keys(address).length !== 3 || !nativePath(address.address) ||
        !nativePath(address.interface) || typeof address.tailscale !== "boolean") {
      throw new TypeError("Invalid native Codex listener address.");
    }
    return { address: address.address, interface: address.interface, tailscale: address.tailscale };
  });
  return { status: "paired", displayName: pairing.displayName, port: pairing.port, addresses };
}

/** The comparison accepts an already resolved executable and an already committed result. */
export function replayCodexSetup(frame: unknown) {
  const value = object(frame);
  const binding = object(value?.binding);
  if (value === undefined || (value.version !== 1 && value.version !== 2) ||
      Object.keys(value).length !== (value.version === 1 ? 4 : 5) ||
      value.role !== "codex_setup_configuration_compare" || typeof value.changed !== "boolean" ||
      binding === undefined || Object.keys(binding).length !== 4 ||
      !nativePath(binding.command) || !nativePath(binding.configPath) || !canonicalDevice(binding.deviceId) ||
      typeof binding.port !== "number" || !Number.isInteger(binding.port) || binding.port < 0 || binding.port > 65_535) {
    throw new TypeError("Invalid native Codex setup comparison.");
  }
  return planCodexSetup({
    command: binding.command, configPath: binding.configPath, deviceId: binding.deviceId, port: binding.port,
  }, value.changed, value.version === 2 ? nativePairing(value.pairing) : undefined);
}
