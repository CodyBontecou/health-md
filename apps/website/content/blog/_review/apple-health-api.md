# Does Apple Health have an API? claim verification

Verified: 2026-12-09 by isobot (agent), method: mixed.

## Claims

- [x] HealthKit is "a central repository for health and fitness data on iPhone and Apple Watch"; apps access it with user permission. Source: https://developer.apple.com/documentation/healthkit (overview, read via Apple's documentation JSON). The "no web/REST/cloud API" statement is the absence of any such endpoint in Apple's HealthKit documentation; it is a negative claim, stated as "no cloud endpoint you can call with a key", not independently provable.
- [x] Separate per-type read and write permission; an app is not aware when read is denied and sees no data of that type; the store is encrypted while locked and background reads may fail. Source: https://developer.apple.com/documentation/healthkit/protecting-user-privacy (quoted sentences retrieved 2026-12-09).
- [x] Export All Health Data (Health app, profile picture/initials) exports health and fitness data in XML. Source: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios. The export.zip name follows the existing ledger for /blog/apple-health-xml-export/ (not on the cited Apple page text I could retrieve).
- [x] API Endpoint: one POST per export, `healthmd.api_export` envelope with schema-v8 `healthmd.health_data` records, accept POST/application/json, 2xx on success, idempotent by date, send only to the URL entered. Evidence: docs-src/src/content/docs/api-endpoint.md. Traced; no device run.
- [x] JSON excerpt is copied unchanged from docs-src/public/reference/generated/automation/api-export-v1.json (first ten lines and last four fields, fictional data). The sentence on `failed_date_details`, `records`, `date`, `schema`, `schema_version` matches that file.
- [x] Folder export formats (CSV, JSON, Markdown), one file per day, scheduled exports subject to iOS: follows content/blog/apple-health-to-python.md, best-apple-health-export-apps.md and automatically-export-apple-health-data.md ledgers. CLI/MCP: preview status follows docs-src/src/content/docs/mcp.md and healthmd-cli-direct-iphone-mcp.md; the iPhone must be reachable per those pages.
- [x] Third parties: Health Auto Export lists a REST API destination, per its App Store listing and automations help page (the same sources already verified in best-apple-health-export-apps.md). Terra and Open Wearables are named only as aggregator examples with no claims about their features; the page tells readers to check their own documentation.
- [x] Privacy: folder export stays on the user's devices and chosen sync service; API Endpoint sends only to the entered URL; the Health.md Cloud pilot is separate, opt-in, single-owner, not generally available (privacy-policy.html#retention; same wording as other ledgered posts). Health.md Cloud is not denied.
- [x] Android uses Health Connect (/health-connect-export/ exists in the site). Link targets /docs/*, /blog/* and /apple-health-to-csv/ exist in the repository.
- Deliberately omitted because the Apple pages could not be retrieved as text: Shortcuts "Find Health Samples" action details, HealthKit clinical records, and Mac/iPad availability.
