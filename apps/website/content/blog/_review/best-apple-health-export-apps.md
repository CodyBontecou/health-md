# Best Apple Health export apps claim verification

Verified: 2026-12-06 by Codex (agent), method: traced.

Documentation comparison only. No competitor app was installed or run; no device or browser QA of competitor behavior. No prices are quoted. "Not stated" cells mean the cited sources did not say; no claim is made that an app lacks the feature.

## Claims

### Competitor claims

- [x] Apple: Export All Health Data via Summary > profile > Export All Health Data, XML format: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios . "Free / part of Health app" is the app being built into iOS. The page does not mention daily files, schedule or CSV; the article says only that the guide does not mention them.
- [x] Health Auto Export formats (CSV, JSON, Markdown, FIT, GPX), destinations, built-in MCP server, Free/Basic one-time/Premium subscription or lifetime, 7-day trial, Premium for automatic exports, platforms: https://apps.apple.com/us/app/health-auto-export-json-csv/id1115567069 . Product page formats and platforms (iPhone, iPad, Mac, Apple Watch): https://www.healthyapps.dev/apps/health-auto-export/ . Destination types: https://help.healthyapps.dev/en/health-auto-export/automations/ .
- [x] Health Auto Export privacy (prepares data on device; direct to chosen destinations; email goes via its server): https://www.healthyapps.dev/health-auto-export/privacy-policy/ .
- [x] HealthSave formats, 7-day free limit, first Doctor Visit Pack free, Pro one-time/no subscription, sync to own server, no account/no cloud, iPhone: https://healthsave.app and https://apps.apple.com/app/apple-store/id6759843047 (free with in-app purchase, Home Assistant sync, Pro background sync).
- [x] HealthExport CSV and GPX, record-level vs aggregated, share-sheet destinations, Remote dashboard/hosted MCP, subscription, encrypted storage: https://healthexport.app . PDF/FIT mentions, Shortcuts automation, paid app with in-app purchases, Remote subscription, iPhone listing: https://apps.apple.com/us/app/health-export-csv/id1477944755 .
- [x] Health Auto Export, HealthSave and HealthExport Android: no source mentions Android; cells say "Not stated".

### Health.md claims

- [x] Markdown/CSV/JSON/Bases, daily files, daily note injection: `docs-src/src/content/docs/format.md`, `daily-notes.md`. API endpoint: `api-endpoint.md`. Schedules: `scheduling.md`. Clinician Report PDF: existing guide `content/blog/export-apple-health-data-pdf.md`.
- [x] Mac MCP helper needs the open Mac app: `docs-src/src/content/docs/mcp.md`. Android via Health Connect: `health-connect-export/index.html`.
- [x] First export free, weekly/yearly with 7-day trial for eligible subscribers, Lifetime: `docs-src/src/content/docs/paywall.md`.
- [x] Cloud wording follows the site rule (opt-in, single-owner, not generally available, no public signup): `privacy-policy.html#retention`, existing guides.
- [x] Does not import XML archives: see `content/blog/_review/apple-health-xml-export.md`.
