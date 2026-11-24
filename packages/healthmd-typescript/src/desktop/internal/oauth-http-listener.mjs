import { parseHttpAuthority } from './agent-data-http-policy.mjs';
import { startStreamableHttpListener } from './agent-data-http-listener.mjs';
import { renderOAuthResourceMetadata } from './oauth-discovery-response.js';
import { openOAuthJwtVerifier, secureOAuthUrl } from './oauth-jwks-verifier.mjs';
import { openOAuthRequestAuthorization } from './oauth-request-authorization.js';
import { openRemoteMcpSession } from './remote-mcp-session.mjs';

const wellKnown = '/.well-known/oauth-protected-resource';
const empty = status => ({ status, headers: {}, body: '' });

/** A co-resident proxy can supply the public Host. The socket itself is always loopback. */
export async function startPrivateOAuthHttpListener(configuration, readOnly) {
  const { bind, allowedHosts, allowedOrigins = [], ownerSubject } = configuration;
  const address = parseHttpAuthority(bind);
  if (!address?.family || address.port === undefined) throw Error('invalid Streamable HTTP bind address');
  if (!address.loopback) throw Error('Streamable HTTP must bind to loopback; terminate TLS in a co-resident reverse proxy');
  if (!allowedHosts?.length) throw Error('an OAuth-protected public MCP server requires an explicit Host allowlist');
  const hosts = allowedHosts.map(parseHttpAuthority);
  if (hosts.some(host => !host)) throw Error('invalid OAuth Host allowlist');
  if (typeof ownerSubject !== 'string' || !ownerSubject || typeof readOnly !== 'function') {
    throw Error('invalid private OAuth configuration');
  }
  const origins = new Set(allowedOrigins);
  const resource = secureOAuthUrl(configuration.resource);
  const issuer = secureOAuthUrl(configuration.issuer);
  const metadataUrl = new URL(resource.href);
  const resourcePath = resource.pathname.replace(/^\/+/, '');
  metadataUrl.pathname = resourcePath ? wellKnown + '/' + resourcePath : wellKnown;
  metadataUrl.search = metadataUrl.hash = '';
  const discovery = {
    resource: resource.href, resourceMetadataUrl: metadataUrl.href, authorizationServers: [issuer.href],
    scopesSupported: ['healthmd:read'], requiredScopes: ['healthmd:read'],
  };
  const authorize = openOAuthRequestAuthorization({
    configuration: discovery, ownerSubject,
    admitsHostAndOrigin(host, origin) {
      const value = parseHttpAuthority(host);
      return !!value && hosts.some(allowed => allowed.raw === value.raw && (allowed.port === undefined || allowed.port === value.port))
        && (origin === undefined || origins.has(origin));
    },
    verify: openOAuthJwtVerifier({ issuer: issuer.href, resource: resource.href, jwksUri: configuration.jwksUri }),
    monotonicMilliseconds: () => performance.now(),
  });
  return startStreamableHttpListener({ host: address.ip, port: address.port, admits: () => true }, {
    open: () => openRemoteMcpSession(readOnly, '0.1.0-alpha.7'),
    callerKey: caller => JSON.stringify([caller.subject, caller.tenant]),
    status: body => JSON.parse(Buffer.from(body).toString('utf8')).error?.code === -32003 ? 403 : 200,
    route(method, url, headers, next) {
      const path = url.split('?', 1)[0];
      if (path === '/mcp') return authorize({ method, headers }, next);
      const health = path === '/healthz';
      if (!health && path !== wellKnown && path !== metadataUrl.pathname) return empty(404);
      if (method !== 'GET' && method !== 'HEAD') return { ...empty(405), headers: { allow: 'GET,HEAD' } };
      if (health) return { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'ok' };
      return renderOAuthResourceMetadata(discovery);
    },
  });
}
