export interface DesktopOutput {
  readonly stdout: { write(value: string): unknown };
  readonly stderr: { write(value: string): unknown };
}

/** Fixed CLI documents have ASCII keys; retain serde_json::Value key/array ordering. */
export function writeDesktopJson(value: unknown, output: DesktopOutput): void {
  output.stdout.write(JSON.stringify(value, (_key, current: unknown) => {
    if (current !== null && typeof current === "object" && !Array.isArray(current)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(current).sort()) {
        Object.defineProperty(sorted, key, { value: (current as Record<string, unknown>)[key], enumerable: true });
      }
      return sorted;
    }
    return current;
  }, 2) + "\n");
}
