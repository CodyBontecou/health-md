# Does Apple Health have an API? claim verification

Verified: 2026-12-07 by Claude (agent), method: traced. No device run; no third-party app executed.

## Claims

- [x] HealthKit is an on-device framework with per-type authorization; no web API. Evidence: Apple docs https://developer.apple.com/documentation/healthkit and https://developer.apple.com/documentation/healthkit/authorizing-access-to-health-data (read-authorization privacy is described there); `docs-src/src/content/docs/api-endpoint.md` also points builders to the HealthKit docs.
- [x] Export All Health Data steps (Health, picture/initials, Export All Health Data, share sheet) and export.zip/export.xml. Evidence: Apple guide https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios and `content/blog/apple-health-xml-export.md`.
- [x] API Endpoint menu path Export → Export Target → API Endpoint, bearer token in Keychain, plain token sent as `Authorization: Bearer`, one POST per export, `healthmd.api_export` envelope, any 2xx success, idempotent by date, `records[].date` key. Evidence: `docs-src/src/content/docs/api-endpoint.md`, `reference/api-and-cli.md`.
- [x] Receiver fields (`schema`, `records`, `records[].date`) exist in `docs-src/public/reference/generated/automation/api-export-v1.json`. The sample returns 204 (any 2xx); Content-Type check is omitted in the sketch and the post says it is a sketch.
- [x] Local Folder target, one JSON file per day. Evidence: `export.md` (Local Folder option), `format.md` (JSON: one file per day).
- [x] Loopback API on port 17645, stays local, no bearer token, must not be exposed; CLI never reads Apple Health from the computer; MCP helper for Codex/Claude. Evidence: `agent-api.md`, `cli.md`, `mcp.md`.
- [x] Health Auto Export offers REST/webhook export: stated neutrally and only via the already-sourced comparison pages (`best-apple-health-export-apps.md` cites its App Store listing and help page). No pricing or feature claims added.
- [x] Aggregators described in general terms only; no pricing or features.
- [x] Privacy wording: folder workflow has no Health.md server copy; Cloud pilot separate, opt-in, single-owner, not generally available (`verified-snippets.md`, other published posts, privacy policy).
- [x] Health Connect is Android's on-device API; links to `/health-connect-export/`. App Store URL per `verified-snippets.md`.
