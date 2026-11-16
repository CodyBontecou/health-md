#!/usr/bin/env node
import { directCatalog } from "../generated/direct-catalog.js";
import { dataCatalog } from "../generated/data-catalog.js";
import { SchemaLookupError, toolCatalog } from "../operations/schema.js";

// Keep Node's ambient APIs out of portable packages. This host uses only argv and
// standard streams; wider host authority must be introduced through reviewed ports.
declare const process: {
  readonly argv: string[];
  readonly stdout: { write(value: string): unknown };
  readonly stderr: { write(value: string): unknown };
  exitCode: number | undefined;
};

// This preview exposes only offline direct-device and Agent Data schema discovery. It never opens
// a native trust store, a listener, a data store or an export destination.
const arguments_ = process.argv.slice(2);
const jsonFlags = arguments_.filter((argument) => argument === "--json");
const positional = arguments_.filter((argument) => argument !== "--json");
const schemaArguments = positional.slice(2);
const dataFlags = schemaArguments.filter((argument) => argument === "--data");
const toolArguments = schemaArguments.filter((argument) => argument !== "--data");
if (jsonFlags.length !== 1 || dataFlags.length > 1 || toolArguments.length > 1
    || positional[0] !== "mcp" || positional[1] !== "schema"
    || toolArguments.some((argument) => argument.startsWith("-"))) {
  process.stderr.write("Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n");
  process.exitCode = 2;
} else {
  try {
    const data = dataFlags.length === 1;
    writeJson(toolCatalog(data ? dataCatalog : directCatalog, toolArguments[0], data ? "data_read_only" : "local_direct"));
  } catch (error: unknown) {
    if (!(error instanceof SchemaLookupError)) throw error;
    writeJson({
      command: "healthmd mcp schema",
      error: error.code,
      help_command: "healthmd mcp schema --help",
      message: error.message,
      next_actions: [{ command: "healthmd mcp schema --help", description: "Review accepted arguments and examples." }],
      request_sent: false,
      schema: "healthmd.cli_error",
      schema_version: 1,
      status: "failure",
    });
    process.exitCode = 1;
  }
}

// The frozen catalog has only ASCII object keys and integral schema bounds.
// Match serde_json::Value's sorted keys without altering declaration array order.
function writeJson(value: unknown): void {
  process.stdout.write(JSON.stringify(value, (_key, current: unknown) => {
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
