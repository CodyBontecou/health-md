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

/** Build only the owned settings and the skipped-pairing receipt for a native commit. */
export function planCodexSetup(binding: NativeCodexSetupBinding, changed: boolean) {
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
      pairing: { status: "skipped", device_id: binding.deviceId, receipt: null },
      restart_codex: changed,
      message: "Codex is configured. Run `healthmd setup codex` with Health.md open on iPhone to pair.",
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

/** The comparison accepts an already resolved executable and an already committed result. */
export function replayCodexSetup(frame: unknown) {
  const value = object(frame);
  const binding = object(value?.binding);
  if (value === undefined || Object.keys(value).length !== 4 || value.version !== 1 ||
      value.role !== "codex_setup_configuration_compare" || typeof value.changed !== "boolean" ||
      binding === undefined || Object.keys(binding).length !== 4 ||
      !nativePath(binding.command) || !nativePath(binding.configPath) || !canonicalDevice(binding.deviceId) ||
      typeof binding.port !== "number" || !Number.isInteger(binding.port) || binding.port < 0 || binding.port > 65_535) {
    throw new TypeError("Invalid native Codex setup comparison.");
  }
  return planCodexSetup({
    command: binding.command, configPath: binding.configPath, deviceId: binding.deviceId, port: binding.port,
  }, value.changed);
}
