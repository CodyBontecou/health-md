export interface DesktopOutput {
  readonly stdout: { write(value: string): unknown };
  readonly stderr: { write(value: string): unknown };
  readonly presentation?: { readonly columns?: string; readonly color: boolean };
}

/** Fixed CLI documents have ASCII keys; retain serde_json::Value key/array ordering. */
export function serializeDesktopJson(value: unknown, indent?: number): string {
  return JSON.stringify(value, (_key, current: unknown) => {
    if (current !== null && typeof current === "object" && !Array.isArray(current)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(current).sort()) {
        Object.defineProperty(sorted, key, { value: (current as Record<string, unknown>)[key], enumerable: true });
      }
      return sorted;
    }
    return current;
  }, indent);
}

export function writeDesktopJson(value: unknown, output: DesktopOutput): void {
  output.stdout.write(serializeDesktopJson(value, 2) + "\n");
}
