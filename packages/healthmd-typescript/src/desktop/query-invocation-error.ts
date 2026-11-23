import { losslessJson } from "../encoding/json.js";
import { encodeUtf8 } from "../encoding/utf8.js";
import { queryInvocationError } from "../operations/internal/query-invocation-validation.js";
import { queryDiscovery } from "./query-discovery.js";
import type { parseOfflineQuery } from "./query-parse-error.js";

type Invocation = Extract<ReturnType<typeof parseOfflineQuery>, { kind: "invocation" }>;

const help = { command: "healthmd query --help", description: "Review accepted arguments and examples." };
const envelope = {
  schema: "healthmd.cli_error", schema_version: 1, status: "failure",
  command: "healthmd query", help_command: help.command,
};

function invalidRequest(operation: string, message: string) {
  return {
    ...envelope, error: "invalid_request", message, next_actions: [help],
    request_sent: false, guidance: queryDiscovery(operation),
  };
}

/** Refuse only failures the incumbent detects before opening its native backend. */
export async function offlineQueryInvocationError(query: Invocation) {
  if (query.transport === "nearby") {
    return {
      ...envelope, error: "transport_unsupported",
      message: "Nearby uses Apple MultipeerConnectivity; use --transport manual-ip on the portable CLI",
      next_actions: [{
        command_template: "healthmd --transport manual-ip <COMMAND> [OPTIONS]",
        description: "Use the portable Manual IP/Tailscale transport.",
      }, help],
    };
  }
  if (typeof query.timeout === "string" && (Number(query.timeout) < 1 || Number(query.timeout) > 3_600)) {
    return invalidRequest(query.operation, "query timeout must be between 1 and 3600 seconds");
  }
  if (typeof query.wakeTimeout === "string" && Number(query.wakeTimeout) > 3_600) {
    return invalidRequest(query.operation, "wake timeout must be between 0 and 3600 seconds");
  }
  const bytes = encodeUtf8(query.argumentText);
  const parsed = bytes === undefined ? undefined : await losslessJson.parse(bytes, {
    maximumBytes: bytes.length, yieldToHost: async () => {},
  });
  if (!parsed?.ok || parsed.value.kind !== "object") {
    return invalidRequest(query.operation, "--arguments must be one valid JSON object");
  }
  const error = queryInvocationError(query.operation, parsed.value);
  if (error !== undefined) return invalidRequest(query.operation, error);
}
