import { compareStrings, encodeUtf8 } from "../../encoding/utf8.js";

/** Values from the owner of the validated OAuth configuration. */
export interface NativeOAuthDiscoveryConfiguration {
  readonly resource: string;
  readonly resourceMetadataUrl: string;
  readonly authorizationServers: readonly string[];
  readonly scopesSupported: readonly string[];
  readonly requiredScopes: readonly string[];
}

interface OAuthDiscoveryResponse {
  readonly status: 200 | 401 | 403 | 503;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const authenticate = "Authentication is required.";
const forbidden = "The authorization grant cannot access this MCP request.";
const unavailable = "Token verification is temporarily unavailable.";
const jsonHeaders = {
  "cache-control": "no-store",
  "content-type": "application/json",
} as const;

const refusals = {
  origin_forbidden: { status: 403, code: "forbidden", message: forbidden },
  missing_token: { status: 401, code: "unauthorized", message: authenticate, description: authenticate },
  invalid_token: {
    status: 401, code: "unauthorized", message: authenticate, error: "invalid_token", description: authenticate,
  },
  owner_mismatch: {
    status: 403, code: "forbidden", message: forbidden, error: "invalid_token",
    description: "The account is not this server's owner.",
  },
  scope_missing: {
    status: 403, code: "forbidden", message: forbidden, error: "insufficient_scope",
    description: "The access token lacks a required scope.",
  },
  session_denied: {
    status: 403, code: "forbidden", message: forbidden, error: "invalid_token",
    description: "The MCP session belongs to another authorization grant.",
  },
  verification_unavailable: { status: 503, code: "authorization_unavailable", message: unavailable },
} as const;

export type NativeOAuthRefusal = keyof typeof refusals;

function sortedScopes(scopes: readonly string[]): string[] {
  // Rust uses BTreeSet order. The scalar comparator also orders supplementary characters correctly.
  return [...new Set(scopes)].sort(compareStrings);
}

/** Render the public metadata response for a route already selected by the native host. */
export function renderOAuthResourceMetadata(config: NativeOAuthDiscoveryConfiguration): OAuthDiscoveryResponse {
  return {
    status: 200,
    headers: { "access-control-allow-origin": "*", ...jsonHeaders },
    body: JSON.stringify({
      authorization_servers: config.authorizationServers,
      bearer_methods_supported: ["header"],
      resource: config.resource,
      resource_documentation: "https://health.md/docs/mcp",
      scopes_supported: sortedScopes(config.scopesSupported),
    }),
  };
}

/** Render a native authorization decision before the host applies any request-specific CORS headers. */
export function renderOAuthRefusal(config: NativeOAuthDiscoveryConfiguration, reason: NativeOAuthRefusal): OAuthDiscoveryResponse {
  const refusal = refusals[reason];
  const headers: Record<string, string> = { ...jsonHeaders };
  if (refusal.status !== 503) {
    const scopes = sortedScopes(config.requiredScopes).join(" ");
    const parts = [`Bearer resource_metadata="${config.resourceMetadataUrl}"`];
    if (scopes) parts.push(`scope="${scopes}"`);
    if ("error" in refusal) parts.push(`error="${refusal.error}"`);
    if ("description" in refusal) parts.push(`error_description="${refusal.description}"`);
    const challenge = parts.join(", ");
    // The native HeaderValue accepts HTAB and UTF-8 bytes above DEL and omits invalid challenges.
    if (!/[\u0000-\u0008\u000a-\u001f\u007f]/u.test(challenge)) headers["www-authenticate"] = challenge;
  }
  return {
    status: refusal.status,
    headers,
    body: JSON.stringify({ error: refusal.code, message: refusal.message }),
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function boundedString(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2048 && encodeUtf8(value) !== undefined;
}

function boundedStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 32 && value.every(boundedString);
}

/** The comparison receives public configuration and the completed native decision. */
export function replayOAuthDiscovery(frame: unknown): OAuthDiscoveryResponse {
  const value = record(frame);
  const config = record(value?.configuration);
  if (value === undefined || Object.keys(value).length !== 4 || value.version !== 1 ||
      value.role !== "oauth_discovery_compare" || typeof value.action !== "string" ||
      config === undefined || Object.keys(config).length !== 5 ||
      !boundedString(config.resource) || !boundedString(config.resourceMetadataUrl) ||
      !boundedStrings(config.authorizationServers) || config.authorizationServers.length === 0 ||
      !boundedStrings(config.scopesSupported) || !boundedStrings(config.requiredScopes)) {
    throw new TypeError("Invalid native OAuth discovery comparison.");
  }
  const binding = {
    resource: config.resource, resourceMetadataUrl: config.resourceMetadataUrl,
    authorizationServers: config.authorizationServers, scopesSupported: config.scopesSupported,
    requiredScopes: config.requiredScopes,
  };
  if (value.action === "metadata") return renderOAuthResourceMetadata(binding);
  if (!Object.hasOwn(refusals, value.action)) throw new TypeError("Invalid native OAuth discovery action.");
  return renderOAuthRefusal(binding, value.action as NativeOAuthRefusal);
}
