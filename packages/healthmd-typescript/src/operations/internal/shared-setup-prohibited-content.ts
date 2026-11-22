import type { JsonEntry, JsonValue } from "../../encoding/types.js";
import { sharedSetupField as field } from "./shared-setup-envelope-json.js";

// Reconcile the Apple and Android v2 preflight lists, including Android's
// camel-case normalization and Apple's separator-independent checks.
const forbiddenKeyParts = [
  "absolute_path", "account_id", "alarm_id", "api_endpoint_id", "api_endpoint_url", "api_key",
  "attempt_count", "authorization", "bearer", "bookmark", "category_selection", "completed_at",
  "content_uri", "cookie", "created_at", "credential", "destination_fingerprint", "destination_id",
  "destination_identity", "destination_name", "destination_path", "destination_root", "device_id", "display_grant",
  "document_uri", "enabled_at", "enabled_categories", "endpoint_header", "endpoint_id", "endpoint_url",
  "engine_authority", "engine_pin", "entitlement", "export_history", "file_path", "fingerprint",
  "first_failed", "folder_grant", "folder_id", "folder_identity", "folder_path", "folder_uri",
  "folder_vault_id", "grant", "grant_state", "header", "headers", "health_data",
  "health_record", "http_header", "install_id", "installation_id", "last_attempt", "last_export",
  "last_refresh", "last_run", "last_success", "native_id", "native_identity", "native_path",
  "native_profile", "native_profile_id", "oauth", "onboarding", "operation_id", "pairing",
  "password", "pending", "pending_request", "pending_work", "permission", "profile_id",
  "profile_uuid", "progress", "purchase", "refresh_history", "renderer_pin", "request_header",
  "retry", "root_path", "runtime", "saf_uri", "secret", "session_id",
  "source_data", "standardized_path", "started_at", "time_zone", "timestamp", "timezone",
  "token", "updated_at", "url_string", "user_id", "uuid", "vault_name",
  "vault_path", "worker_id", "zone_id",
].map((key) => key.replaceAll("_", ""));

const privatePath = /\/(?:users|home|private|var\/mobile|data\/user|storage\/emulated|sdcard|mnt)\//iu;
const uuid = /(?:^|[^0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![0-9a-f])/iu;
const windowsPath = /(?:^|[\s"'])(?:[a-z]:[\\/])/iu;
const authentication = /\b(?:bearer|basic)\s+[a-z0-9+/=_-]|authorization:|-----begin private key/iu;
const urlUserinfo = /https?:\/\/[^\s/@]+@/iu;
const secretQuery = /[?&](?:access_?token|api_?key|password|secret|authorization)=/iu;
const localUri = /(?:content|file|saf):\/\//iu;

type Location = "root" | "profiles" | "profile" | "presentation" | "markdown" | "destination" | "endpoint" | "other";

function childLocation(location: Location, key: string): Location {
  if (location === "root" && key === "profiles") return "profiles";
  if (location === "profile" && key === "presentation") return "presentation";
  if (location === "profile" && key === "destination") return "destination";
  if (location === "presentation" && key === "markdown") return "markdown";
  if (location === "destination" && key === "api_endpoint") return "endpoint";
  return "other";
}

function httpsEndpoint(location: Location, parent: readonly JsonEntry[]): boolean {
  const scheme = field(parent, "scheme");
  return location === "endpoint" && scheme?.kind === "string" && scheme.value === "https" &&
    field(parent, "host")?.kind === "string" && field(parent, "path")?.kind === "string" &&
    field(parent, "query_omitted")?.kind === "boolean";
}

function forbiddenString(value: string, endpointComponent: boolean): boolean {
  if (localUri.test(value) || authentication.test(value) || urlUserinfo.test(value) || secretQuery.test(value)) return true;
  return !endpointComponent && (uuid.test(value) || windowsPath.test(value) || privatePath.test(value) || value.startsWith("~/"));
}

/** Runs on the bounded lossless tree, including unknown fields and repeated members. */
export async function containsProhibitedSetupContent(
  entries: readonly JsonEntry[], yieldToHost: () => Promise<void>,
): Promise<boolean> {
  const pending: { node: JsonValue; location: Location; endpointComponent?: boolean }[] = [
    { node: { kind: "object", entries }, location: "root" },
  ];
  let visited = 0;
  while (pending.length !== 0) {
    const { node, location, endpointComponent } = pending.pop()!;
    if (++visited % 16_384 === 0) await yieldToHost();
    if (node.kind === "object") {
      const isEndpoint = httpsEndpoint(location, node.entries);
      for (const { key, value } of node.entries) {
        const compact = key.toLowerCase().replace(/[^a-z0-9]+/g, "");
        const reviewedField = (location === "markdown" && key === "header_level") ||
          (isEndpoint && key === "credentials_required" && value.kind === "boolean" && value.value);
        if (!reviewedField && forbiddenKeyParts.some((part) => compact.includes(part))) return true;
        pending.push({
          node: value,
          location: childLocation(location, key),
          endpointComponent: isEndpoint && (key === "host" || key === "path"),
        });
      }
    } else if (node.kind === "array") {
      const child = location === "profiles" ? "profile" : "other";
      for (const item of node.items) pending.push({ node: item, location: child });
    } else if (node.kind === "string" && forbiddenString(node.value, endpointComponent === true)) return true;
  }
  return false;
}
