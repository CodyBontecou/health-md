# Automatically export Apple Health data claim verification

Verified: 2026-12-14 by Claude (agent), method: traced.

Traced against in-repo docs and Apple support pages. No device or app run. Competitor facts re-checked 2026-12-14 from listings and docs only; no competitor app installed.

## Claims

### Apple

- [x] Export All Health Data (Summary > profile picture), manual XML export.zip: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios ; same claim already traced in `_review/best-apple-health-export-apps.md` and `apple-health-xml-export.md`.
- [x] "You can also enable an automation to run without asking", otherwise a notification asks you to run it: https://support.apple.com/guide/shortcuts/apd690170742/ios . The article does not claim that unattended runs skip notifications (not stated by the page).
- [x] Time of Day is an event trigger: https://support.apple.com/guide/shortcuts/apd932ff833f/ios (page lists the event-trigger topic).

### Health.md (docs-src/src/content/docs)

- [x] Profile first, run one day manually, Automations > Schedule, Daily/Weekly/Custom, one-day lookback, re-export of whole window, 3-day lookback, Only update days that changed (on for new iPhone schedules; rewrites changed, missing, today and yesterday), target time, locked device, pending recovery, Retry uses current settings: `scheduling.md`.
- [x] Destinations folder or API endpoint: `export-profiles.md`, `api-endpoint.md`.
- [x] Shortcuts action names, morning automation, iPhone folder semantics, locked execution, sleep attribution: `shortcuts.md`, `sleep-date-attribution.md`. Mac context actions not mentioned.
- [x] Access wording (one free export; trial, subscription, Lifetime, preserved access): `paywall.md`, `scheduling.md`.
- [x] Android has different permissions: `scheduling.md`, `android.md`.
- [x] Health Auto Export Home Assistant, MQTT, cloud-drive automations: https://help.healthyapps.dev/en/health-auto-export/automations/ (also `_review/best-apple-health-export-apps.md`).
- [x] Privacy: folder exports go to the chosen folder; Cloud pilot opt-in/separate/not generally available: `privacy-policy.html#retention`.

### Competitors (checked 2026-12-14, listings and docs only)

- [x] Health Auto Export: integrations iCloud Drive, Google Drive, Dropbox, REST API, Home Assistant, MQTT; formats PDF, CSV, JSON, Markdown, FIT, GPX; "Automatically export data to your own or any of the integrated platforms" listed under Premium; free download, Basic one-time purchase, Premium subscription or lifetime, 7-day Premium trial: https://apps.apple.com/us/app/health-auto-export-json-csv/id1115567069 . No exact Premium prices quoted on the page.
- [x] Health Auto Export automation types (REST API, MQTT, Home Assistant, iCloud Drive, Google Drive, Dropbox): https://help.healthyapps.dev/en/health-auto-export/automations/ . That page states no Premium requirement; the Premium claim rests on the App Store listing only.
- [x] Health Exporter & Shortcuts: $2.99, "No subscriptions. No in-app purchases."; JSON, Markdown, optional GPX routes; actions Export Health Data, Export Workouts, Export Medications; custom start/end dates, unattended runs (v1.6.0/1.7.0 notes): https://apps.apple.com/us/app/health-exporter-shortcuts/id6759006922
- [x] vitalina: PDF/CSV/JSON; Export Health Data action; free ranges up to 14 days; each automated run counts toward 5 free exports; Pro one-time purchase: https://vitalina.app/tutorial/shortcuts
- [x] DIY Shortcuts: opinion ("manual to build, awkward for many metrics"), labelled as such; no Apple source claimed.

### Triggers

- [x] HealthKit can't be read while locked; locked execution doesn't unlock Health; Health Export Needs Attention: `shortcuts.md`, `scheduling.md`. "When waking up" Sleep Focus and app-open triggers are Apple Shortcuts personal-automation triggers (event-trigger page above); the article gives them as patterns, not as tested.
- [x] Dropped: the claim that re-running Export Yesterday rewrites the same day's file. Docs don't state it for Shortcuts, so the article says only that app-open triggers can fire several times a day.
- [x] No claim of exact run time or reading Health data while locked.
