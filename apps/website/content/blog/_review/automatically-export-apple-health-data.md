# Automatically export Apple Health data claim verification

Verified: 2026-12-07 by Claude (agent), method: traced.

Traced against in-repo docs and Apple support pages. No device or app run. No prices quoted. No competitor app installed.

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
