type PairedPlatform = "ios" | "android" | "cli" | null;

interface PairedSource {
  readonly installationId: string;
  readonly platform: PairedPlatform;
}

type CodexSourceSelection =
  | { readonly status: "already_paired"; readonly deviceId: string }
  | { readonly status: "pair_required" }
  | { readonly status: "refused"; readonly code: string; readonly message: string };

/** Select from the native snapshot, including legacy records without a platform tag. */
export function selectCodexIphone(
  sources: readonly PairedSource[],
  requested: string | null,
): CodexSourceSelection {
  const iphones = sources.filter(({ platform }) => platform === null || platform === "ios");
  if (requested !== null) {
    return iphones.some(source => source.installationId === requested)
      ? { status: "already_paired", deviceId: requested }
      : { status: "refused", code: "direct_device_not_found", message: `No paired iPhone has installation ID ${requested}` };
  }
  if (iphones.length > 1) {
    return {
      status: "refused",
      code: "direct_device_selection_required",
      message: "More than one iPhone is paired; rerun setup with --device UUID",
    };
  }
  const selected = iphones[0];
  return selected ? { status: "already_paired", deviceId: selected.installationId } : { status: "pair_required" };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value);
}

function knownPlatform(value: unknown): value is PairedPlatform {
  return value === null || value === "ios" || value === "android" || value === "cli";
}

/** Replay only the native selection. The comparison receives no names, keys or trust records. */
export function replayCodexSourceSelection(frame: unknown): CodexSourceSelection {
  const value = record(frame);
  if (value === undefined || Object.keys(value).length !== 4 || value.version !== 1 ||
      value.role !== "codex_source_selection_compare" ||
      (value.requested !== null && !isUuid(value.requested)) ||
      !Array.isArray(value.sources) || value.sources.length > 64) {
    throw new TypeError("Invalid native Codex source comparison.");
  }
  const sources = value.sources.map((item: unknown) => {
    const source = record(item);
    if (source === undefined || Object.keys(source).length !== 2 ||
        !isUuid(source.installationId) || !knownPlatform(source.platform)) {
      throw new TypeError("Invalid native Codex source.");
    }
    return { installationId: source.installationId, platform: source.platform };
  });
  return selectCodexIphone(sources, value.requested);
}
