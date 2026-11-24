import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { openOAuthRequestAuthorization } from "../dist/desktop/internal/oauth-request-authorization.js";

const { metadata, refusals } = JSON.parse(readFileSync(new URL("./fixtures/desktop-oauth-discovery-native-rust-v1.json", import.meta.url)));
const configuration = metadata[0].configuration;
const origin = "https://app.example.com";
const host = "mcp.example.com";
const denied = Object.fromEntries(refusals.filter(row => isDeepStrictEqual(row.configuration, configuration))
  .map(row => [row.reason, row.result]));
const principal = { subject: "owner", tenant: null, issuer: "https://auth.example.com/",
  audience: configuration.resource, scopes: configuration.requiredScopes };
const verified = value => ({ kind: "verified", principal: { ...principal, ...value } });
const noDispatch = () => assert.fail("refused request reached MCP");
const admitted = async () => ({ status: 200, headers: { "cache-control": "public" }, body: "{}" });
const issuing = session => async () => ({ status: 200, headers: { "mcp-session-id": session }, body: "{}" });
const request = (authorization, fields = {}, method = "POST") => ({
  method, headers: { host, authorization, ...fields },
});
const fixture = (verify, extras) => openOAuthRequestAuthorization({
  configuration, ownerSubject: "owner",
  admitsHostAndOrigin: (actual, supplied) => actual === host && (supplied === undefined || supplied === origin),
  verify, monotonicMilliseconds: () => 0, ...extras,
});

test("OAuth bad headers, verifier outcomes and principal refusals match the native response fixtures", async () => {
  const tokens = {
    owner: verified(), other: verified({ subject: "other", scopes: [] }),
    unscoped: verified({ scopes: [] }), audience: verified({ audience: "https://outside.example.com/" }),
    offline: { kind: "unavailable" },
  };
  const observed = [];
  const check = fixture(async token => {
    observed.push(token);
    if (token === "exception") throw Error("synthetic verifier detail");
    return tokens[token] ?? { kind: "invalid" };
  });
  const cases = [
    ["origin_forbidden", request("Bearer owner", { origin: "https://outside.example.com" })],
    ["origin_forbidden", request("Bearer owner", { host: "outside.example.com" })],
    ["missing_token", request(undefined)],
    ["missing_token", request("Bearer\towner")],
    ["missing_token", request("Bearer owner compound")],
    ["missing_token", request("Bearer é")],
    ["invalid_token", request("Bearer invalid")],
    ["invalid_token", request("Bearer audience", { "mcp-session-id": "unbound" })],
    ["owner_mismatch", request("Bearer other")],
    ["scope_missing", request("Bearer unscoped", { "mcp-session-id": "unbound" })],
    ["session_denied", request("bEaReR owner", { "mcp-session-id": "unbound" })],
    ["verification_unavailable", request("Bearer offline")],
    ["verification_unavailable", request("Bearer exception")],
  ];
  for (const [reason, incoming] of cases) assert.deepEqual(await check(incoming, noDispatch), denied[reason]);
  assert.deepEqual(observed, ["invalid", "audience", "other", "unscoped", "owner", "offline", "exception"]);
});

test("OAuth CORS admits preflight without a verifier call and decorates only allowlisted origins", async () => {
  const check = fixture(async () => assert.fail("preflight reached verifier"));
  const cors = { "access-control-allow-origin": origin,
    "access-control-expose-headers": "mcp-session-id, www-authenticate", vary: "Origin" };
  const preflight = fields => check(request(undefined, { origin, ...fields }, "OPTIONS"), noDispatch);
  assert.deepEqual(await preflight({
    "access-control-request-method": "\tPOST ", "access-control-request-headers": "Authorization,\tContent-Type",
  }), { status: 204, headers: { "cache-control": "no-store", ...cors,
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
    "access-control-max-age": "600" }, body: "" });
  assert.deepEqual(await preflight({ "access-control-request-method": "PATCH" }),
    { status: 403, headers: { "cache-control": "no-store", ...cors }, body: "" });
  assert.equal((await preflight({ "access-control-request-method": "POST", "access-control-request-headers": "cookie" })).status, 403);
  assert.deepEqual(await check(request(undefined, { origin }), noDispatch),
    { ...denied.missing_token, headers: { ...denied.missing_token.headers, ...cors } });
  assert.deepEqual(await check(request(undefined, { origin: "https://outside.example.com" }), noDispatch), denied.origin_forbidden);
});

test("OAuth refreshes one bound principal and uses current scopes on every admitted request", async () => {
  let now = 0;
  const check = fixture(async token => ({
    reduced: verified({ scopes: [] }), changed: verified({ scopes: [...principal.scopes, "healthmd:export"] }),
    other: verified({ subject: "other" }), tenant: verified({ tenant: "other-tenant" }),
    issuer: verified({ issuer: "https://outside.example.com/" }),
  })[token] ?? verified(), { ownerSubject: null, monotonicMilliseconds: () => now });
  const session = { "mcp-session-id": "session-a" };
  const send = (token, next, method) => check(request(`Bearer ${token}`, session, method), next);
  assert.equal((await check(request("Bearer owner"), issuing(session["mcp-session-id"]))).status, 200);
  now = 600_000;
  for (const label of ["other", "tenant", "issuer"]) assert.deepEqual(await send(label, noDispatch), denied.session_denied);
  assert.deepEqual(await send("reduced", noDispatch), denied.scope_missing);
  const useCurrent = await send("changed", async caller => {
    assert.deepEqual(caller, { ...principal, scopes: [...principal.scopes, "healthmd:export"] });
    assert.equal(Object.hasOwn(caller, "authorization"), false);
    return admitted();
  });
  assert.equal(useCurrent.headers["cache-control"], "no-store");
  assert.deepEqual(await check(request("Bearer other"), issuing(session["mcp-session-id"])), denied.verification_unavailable);
  now = 1_200_001;
  assert.deepEqual(await send("owner", noDispatch), denied.session_denied);
  assert.equal((await check(request("Bearer owner"), issuing(session["mcp-session-id"]))).status, 200);
  assert.equal((await send("owner", async () => ({ status: 400, headers: {}, body: "" }), "DELETE")).status, 400);
  assert.equal((await send("owner", admitted, "DELETE")).status, 200);
  assert.deepEqual(await send("owner", noDispatch), denied.session_denied);
});

test("OAuth limits verification concurrency and bounds retained owners with expiry recovery", async () => {
  let now = 0;
  let calls = 0;
  const release = Promise.withResolvers();
  const check = fixture(async () => { calls++; await release.promise; return verified(); },
    { monotonicMilliseconds: () => now });
  const incoming = request("Bearer owner", { origin });
  const pending = Array.from({ length: 64 }, () => check(incoming, admitted));
  const refused = await check(incoming, noDispatch);
  assert.equal(calls, 64);
  assert.equal(refused.status, 503);
  assert.equal(refused.headers["access-control-allow-origin"], origin);
  release.resolve();
  assert.ok((await Promise.all(pending)).every(reply => reply.status === 200));
  for (let index = 0; index < 4096; index++) {
    assert.equal((await check(incoming, issuing(`session-${index}`))).status, 200);
  }
  assert.equal((await check(incoming, issuing("fresh"))).status, 503);
  now = 600_001;
  assert.equal((await check(incoming, issuing("fresh"))).status, 200);
});
