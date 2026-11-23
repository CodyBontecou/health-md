import { mcpLauncherHelp } from "../../generated/cli-mcp-launcher.js";
import type { DesktopOutput } from "../json.js";
import { messages, parseScope, unsignedIntegerError, uuidPattern, type ParserError } from "./cli-option-parser.js";

const name = "healthmd-mcp-js-preview";
const flags = new Map<string, ((value: string) => ParserError | undefined) | undefined>([
  ["--device-id", value => uuidPattern.test(value) ? undefined : "value_validation"],
  ["--port", value => unsignedIntegerError(value, "65535")],
  ["--timeout-seconds", value => unsignedIntegerError(value, "18446744073709551615")],
  ["--help", undefined],
  ["--version", undefined],
]);

function canonicalDevice(value: string): string {
  const digits = value.replace(/^urn:uuid:/u, "").replace(/[{}-]/gu, "").toLowerCase();
  return [digits.slice(0, 8), digits.slice(8, 12), digits.slice(12, 16), digits.slice(16, 20), digits.slice(20)].join("-");
}

export async function runMcpCompatibilityLauncher(
  args: readonly string[], version: string, output: DesktopOutput,
  serve: (args: readonly string[], output: DesktopOutput) => Promise<0 | 1 | 2>,
): Promise<0 | 1 | 2> {
  const parsed = parseScope(args, "launcher", [], { flags });
  if (parsed.kind === "help") {
    const help = mcpLauncherHelp.replace("Usage: healthmd-mcp [OPTIONS]", `Usage: ${name} [OPTIONS]`);
    output.stdout.write(parsed.flag === "--version" ? `${name} ${version}\n` : help);
    return 0;
  }
  const error = parsed.error;
  if (parsed.kind === "error" || error !== undefined) {
    output.stderr.write(`${name}: ${messages[parsed.error ?? "unknown_argument"]}\n`);
    return 2;
  }
  const device = parsed.options.get("--device-id");
  const port = BigInt(String(parsed.options.get("--port") ?? "17647")).toString();
  const timeout = BigInt(String(parsed.options.get("--timeout-seconds") ?? "1200")).toString();
  const forwarded = typeof device === "string" ? ["--device", canonicalDevice(device)] : [];
  forwarded.push("--port", port, "mcp", "serve", "--timeout-seconds", timeout);
  return serve(forwarded, output);
}
