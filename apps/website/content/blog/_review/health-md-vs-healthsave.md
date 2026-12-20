# Health.md vs HealthSave claim verification

Verified: 2026-12-13 by Claude (agent), method: mixed (HealthSave pages fetched; Health.md claims traced to docs).

Documentation comparison only. HealthSave was not installed. Unknowns are written "Not stated"; no claim that HealthSave lacks a feature. No ranking or superiority claim.

## Claims

### HealthSave claims (primary sources)

- [x] CSV, JSON, PDF via iOS share sheet; CSV/JSON free up to 7 calendar days; first Doctor Visit Pack free; Pro one-time, $24.99 US, varies by region, Family Sharing, no subscriptions; Pro adds longer ranges, more PDF reports, background sync to own server/database; Observatory free self-hosted (database, web dashboard, private API); "No HealthSave cloud. No account."; Weekly Brief may use Apple's cloud model if enabled. Source: https://healthsave.app (checked 2026-12-13).
- [x] Markdown, Obsidian, MCP, Mac, Home Assistant not mentioned on the home page: written "Not stated".
- [x] Android: home page presents an iPhone app; the HealthSave privacy policy page describes a separate Android app reading Health Connect. Stated as such, with a pointer to check current availability. Source: HealthSave privacy policy page on healthsave.app (checked 2026-12-13).
- [x] App Store listing linked for current terms: https://apps.apple.com/app/apple-store/id6759843047 (not re-fetched).

### Health.md claims (traced)

- [x] Markdown/CSV/JSON/Bases, Daily Note Injection, schedules, API Endpoint, MCP (Mac app open), Clinician Report: `docs-src/src/content/docs/format.md`, `daily-notes.md`, `scheduling.md`, `api-endpoint.md`, `mcp.md`, `clinician-report.md`, and existing `content/blog/export-apple-health-data-pdf.md`.
- [x] Pricing (first export free; weekly/yearly with 7-day trial for eligible subscribers; Lifetime) and Google Play individual access: `docs-src/src/content/docs/paywall.md`. No price asserted.
- [x] Privacy: folder export names local folder; Cloud pilot separate, opt-in, single-owner, not generally available (`privacy-policy.html#retention`). Mac companion and Android per `paywall.md` and `best-apple-health-export-apps.md`.
