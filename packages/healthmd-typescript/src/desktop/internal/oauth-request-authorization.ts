import { renderOAuthRefusal, type NativeOAuthDiscoveryConfiguration, type NativeOAuthRefusal } from "./oauth-discovery-response.js";

interface OAuthPrincipalBinding {
  readonly subject: string;
  readonly tenant: string | null;
  readonly issuer: string;
  readonly audience: string;
}

export interface VerifiedOAuthPrincipal extends OAuthPrincipalBinding {
  readonly scopes: readonly string[];
}

type Verification =
  | { readonly kind: "verified"; readonly principal: VerifiedOAuthPrincipal }
  | { readonly kind: "invalid" | "unavailable" };

interface OAuthRequest {
  readonly method: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
}

interface OAuthResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | Uint8Array;
}

interface OAuthAuthorizationPorts {
  readonly configuration: NativeOAuthDiscoveryConfiguration;
  readonly ownerSubject: string | null;
  /** Check the configured Host and Origin allowlists, including proxied public hosts. */
  admitsHostAndOrigin(host: string | undefined, origin: string | undefined): boolean;
  /** Resolve a token through a trusted verifier. Its result must be independent of request headers. */
  verify(token: string): Promise<Verification>;
  monotonicMilliseconds(): number;
}

const maximumAuthorizedRequests = 64;
const maximumSessionOwners = 4096;
const ownerTtl = 600_000;
const noStore = Object.freeze({ "cache-control": "no-store" });
const allowedMethods = new Set(["GET", "POST", "PUT", "DELETE"]);
const allowedHeaders = ["authorization", "content-type", "mcp-protocol-version", "mcp-session-id"];
const trimHttp = (value: string) => value.replace(/^[\t ]+|[\t ]+$/gu, "");
const asciiHeader = (value: string | undefined) => value !== undefined && /^[\t\x20-\x7e]*$/u.test(value)
  ? value : undefined;

function bearer(value: string | undefined): string | undefined {
  return asciiHeader(value)?.match(/^bearer ([!-~]+)$/iu)?.[1];
}

function preflight(headers: OAuthRequest["headers"]): OAuthResponse {
  const method = asciiHeader(headers["access-control-request-method"]);
  const requested = asciiHeader(headers["access-control-request-headers"]);
  if (method === undefined || !allowedMethods.has(trimHttp(method)) ||
      requested?.split(",").some(name => !allowedHeaders.includes(trimHttp(name).toLowerCase()))) {
    return { status: 403, headers: noStore, body: "" };
  }
  return {
    status: 204, body: "",
    headers: {
      ...noStore,
      "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
      "access-control-allow-headers": allowedHeaders.join(", "),
      "access-control-max-age": "600",
    },
  };
}

const sameBinding = (left: OAuthPrincipalBinding, right: OAuthPrincipalBinding) =>
  left.subject === right.subject && left.tenant === right.tenant &&
  left.issuer === right.issuer && left.audience === right.audience;

/** Private OAuth admission. The downstream handler receives only a verified principal. */
export function openOAuthRequestAuthorization(ports: OAuthAuthorizationPorts) {
  const configuration = {
    ...ports.configuration,
    requiredScopes: [...ports.configuration.requiredScopes],
  };
  const { ownerSubject } = ports;
  const owners = new Map<string, { binding: OAuthPrincipalBinding; seen: number }>();
  let active = 0;
  const refused = (reason: NativeOAuthRefusal) => renderOAuthRefusal(configuration, reason);

  function bind(session: string, binding: OAuthPrincipalBinding): boolean {
    const now = ports.monotonicMilliseconds();
    for (const [id, owner] of owners) {
      if (now - owner.seen > ownerTtl) owners.delete(id);
    }
    const previous = owners.get(session);
    if (previous ? !sameBinding(previous.binding, binding) : owners.size >= maximumSessionOwners) return false;
    owners.set(session, { binding, seen: now });
    return true;
  }

  async function authorize(
    request: OAuthRequest, permittedOrigin: boolean, next: (principal: VerifiedOAuthPrincipal) => Promise<OAuthResponse>,
  ): Promise<OAuthResponse> {
    if (!permittedOrigin) return refused("origin_forbidden");
    if (request.method === "OPTIONS") return preflight(request.headers);
    const session = asciiHeader(request.headers["mcp-session-id"]);
    const deleting = request.method === "DELETE";
    const token = bearer(request.headers.authorization);
    if (token === undefined) return refused("missing_token");
    let result: Verification;
    try { result = await ports.verify(token); }
    catch { return refused("verification_unavailable"); }
    if (result.kind === "unavailable") return refused("verification_unavailable");
    if (result.kind !== "verified" || result.principal.audience !== configuration.resource) return refused("invalid_token");
    const { subject, tenant, issuer, audience, scopes } = result.principal;
    if (ownerSubject !== null && subject !== ownerSubject) return refused("owner_mismatch");
    if (configuration.requiredScopes.some(scope => !scopes.includes(scope))) return refused("scope_missing");
    const binding = { subject, tenant, issuer, audience };
    if (session !== undefined) {
      const owner = owners.get(session);
      const now = ports.monotonicMilliseconds();
      if (!owner || now - owner.seen > ownerTtl || !sameBinding(owner.binding, binding)) return refused("session_denied");
      owner.seen = now;
    }
    const reply = await next({ ...binding, scopes: [...scopes] });
    if (reply.status >= 200 && reply.status < 300) {
      const newSession = asciiHeader(reply.headers["mcp-session-id"]);
      if (newSession !== undefined && !bind(newSession, binding)) return refused("verification_unavailable");
      if (deleting && session !== undefined) owners.delete(session);
    }
    return { ...reply, headers: { ...reply.headers, ...noStore } };
  }

  return async (request: OAuthRequest, next: (principal: VerifiedOAuthPrincipal) => Promise<OAuthResponse>): Promise<OAuthResponse> => {
    const origin = asciiHeader(request.headers.origin);
    const permitted = ports.admitsHostAndOrigin(asciiHeader(request.headers.host), origin);
    let response: OAuthResponse;
    if (active >= maximumAuthorizedRequests) response = refused("verification_unavailable");
    else {
      active++;
      try { response = await authorize(request, permitted, next); }
      finally { active--; }
    }
    if (!permitted || origin === undefined) return response;
    return { ...response, headers: { ...response.headers,
      "access-control-allow-origin": origin,
      "access-control-expose-headers": "mcp-session-id, www-authenticate",
      vary: "Origin",
    } };
  };
}
