# Best Apple Health export apps claim verification

Verified: 2026-12-14 (re-checked; first published 2026-12-06) by Codex (agent), method: traced.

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

### Refresh 2026-12-14

- [x] Re-checked on 2026-12-14: Health Auto Export App Store listing (formats now include PDF; destinations, Basic one-time/Premium split, automatic integration exports under Premium, 7-day trial, MCP server, iPhone/iPad/Mac/Apple Vision platforms): https://apps.apple.com/us/app/health-auto-export-json-csv/id1115567069 . No prices quoted.
- [x] Re-checked HealthSave (CSV/JSON free for up to 7 days, first Doctor Visit Pack free, Pro one-time not subscription, sync to own server, no account/no cloud): https://healthsave.app .
- [x] Re-checked HealthExport (CSV, record-level vs aggregated, GPX routes, Remote requires subscription, hosted MCP): https://healthexport.app . PDF/FIT mentions unchanged from the App Store listing already cited.
- [x] "Best for" labels (table, H2s, "Which should I choose?", FAQ) are labels, each backed by the sources above: Apple free XML export (Apple guide); Health.md daily notes/folder CSV/JSON/Android from the Health.md claims above; Health Auto Export destinations; HealthSave doctor PDF and one-time Pro; HealthExport record-level CSV and GPX. No quality or performance claims are made.
- [x] Health.md App Store link https://apps.apple.com/us/app/health-md/id6757763969 matches the one in `content/blog/export-health-data-without-the-cloud.md`.
- [x] Inbound links added in `connect-apple-health-to-chatgpt-or-claude.md` and `export-health-data-without-the-cloud.md`.
