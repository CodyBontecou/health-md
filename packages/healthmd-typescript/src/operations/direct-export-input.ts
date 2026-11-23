import type { DirectDateOptions } from "./direct-date-selection.js";
import type { ExportSelectionInput } from "./direct-export-selection.js";

export interface NativeExportContext {
  readonly jobId: string;
  readonly createdAt: string;
  readonly localToday: string;
}

export interface DirectExportOptions {
  readonly dates: DirectDateOptions;
  readonly selection: ExportSelectionInput;
  readonly timeoutSeconds: number;
}

export class DirectExportInvocationError extends Error {
  readonly code = "healthmd_invalid_arguments";
}

export function validateDirectExportTimeout(timeout: number, command: "export" | "extract"): void {
  if (!Number.isInteger(timeout) || timeout < 5 || timeout > 900) {
    throw new DirectExportInvocationError(command + " timeout must be between 5 and 900 seconds");
  }
}
