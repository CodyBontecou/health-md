# App milestones (anonymous onboarding counts)

Owner decision, 2026-12-12: the iOS/iPadOS app and the Google Play Android app send **anonymous milestone counts**
so we can see where new users leave onboarding. The first question they answer is why Android starts a trial for about
11% of installs and iOS for about 35% (Nov 3 – Dec 7, 2026; see [PR #723](https://github.com/CodyBontecou/health-md/pull/723)).

This replaces nothing from the retired pricing analytics (`apps/apple/worker/pricing-analytics/README.md`): no install
ID, no event stream, no attribution. The server side is the shared first-party Worker
([isolated-analytics](https://github.com/CodyBontecou/isolated-analytics), "App milestones"), mounted on healthmd.app.

## What is sent

```http
POST https://healthmd.app/_i/v1/app-events
Content-Type: application/json

{ "consent": "default", "platform": "android", "version": "3.5.9",
  "events": [{ "name": "onboarding_step", "label": "daily" }, { "name": "daily_offer", "label": "trial" }] }
```

- `consent`: `default` (opt-out region, the user hasn't turned it off) or `explicit` (the user chose Allow).
- `platform`: `ios` or `android`. `version`: the marketing version, `MAJOR.MINOR[.PATCH]` only. A version with any
  suffix (`-e2e`, `-debug`) is never sent.
- `events`: 1–20 milestones. A milestone is a `name` and a `label` (`""` when it has none).

**Never sent or stored:** health data or health types, permission details, folder names/paths, API URLs, prices,
product IDs, account or device identifiers, advertising IDs, install IDs, timestamps, error text. The server stores
only a daily count per platform, version, country (from Cloudflare), consent basis, name and label. It does not store
the IP address or user agent. Counts are kept 400 days.

## Once per install

Each `name`/`label` pair is sent **at most once per install**. The app keeps the set of pairs it already recorded,
excluded from backups and device transfer, so a count means "installs that reached this milestone". Reinstalling
starts a new set. Nothing links two milestones from the same install on the server.

## Milestones

| name | labels | when |
|---|---|---|
| `onboarding_step` | `welcome`, `packs`, `health`, `folder`, `first_note`, `daily` | the onboarding step appeared |
| `health_access` | `granted`, `partial`, `denied`, `skipped` | the health step ended (Health Connect / HealthKit request result, or Skip) |
| `destination` | `folder`, `api`, `drive`, `skipped` | the destination step ended |
| `first_note` | `real`, `sample_no_data`, `sample_no_access` | the first-note step showed real days, or the sample because there was no data / no access |
| `first_note_result` | `saved`, `skipped` | the first-note step ended with a save, or was left without one ("Continue without saving", "Finish setup" with nothing saved, free export already used) |
| `daily_offer` | `trial`, `subscribe`, `loading`, `billing_unavailable`, `enable` | what "Make it daily?" offered when it appeared (store trial; subscription without trial; no store price yet; billing unavailable; access already active) |
| `daily_offer_stuck` | `loading` | "Make it daily?" still had no store price 10 seconds after appearing |
| `purchase_tap` | `trial`, `subscribe`, `lifetime` | a purchase button on "Make it daily?" was tapped |
| `purchase_done` | `trial`, `subscribe`, `lifetime` | the store granted access after that tap, during onboarding |
| `onboarding_done` | `scheduled`, `manual` | onboarding finished with the daily schedule on, or "Not now" |
| `paywall_view` | `export`, `schedule`, `settings`, `upgrade_prompt`, `other` | the full paywall appeared, by what opened it |
| `paywall_tap` | `weekly`, `yearly`, `lifetime`, `family_weekly`, `family_yearly`, `family_lifetime`, `family_upgrade` | a plan's purchase button on the full paywall |
| `first_export` | `""` | the install's first successful export |

The server drops names and labels it doesn't know, so add a milestone to both this table and the Worker's
`HEALTHMD_APP_EVENTS` (`src/sites.ts`) in the same change. Keep the two platforms' meanings identical.

## Consent

The rule is the website's (healthmd.app privacy policy, "Website analytics"):

- The app asks `GET https://healthmd.app/_i/region` once and caches `{ "rule": "opt-in" | "opt-out" }`. If it can't
  get an answer it treats the user as **opt-in**.
- **Opt-out regions** (most of the world): on by default. The Welcome step shows one line saying anonymous setup counts
  are collected and can be turned off in Settings.
- **Opt-in regions** (EEA, UK, Switzerland, unknown): nothing is recorded or sent until the user taps **Allow** on the
  Welcome step's short prompt or turns the Settings switch on. "No thanks" or ignoring the prompt keeps it off.
- **Settings › Privacy › Share anonymous setup counts**: one switch on both platforms. Turning it off deletes the
  pending queue at once.
- Milestones are recorded only while sharing is on. Nothing is recorded before a decision in opt-in regions, so
  nothing is sent later "retroactively".

## Where it is off

- The **F-Droid** build has no analytics: none of this code, state or endpoint is compiled in.
- The macOS app, watchOS app, widgets, Shortcuts, the CLI and the Direct protocol send nothing.
- **Debug, e2e/UI-test and test-mode builds** never send to production: they log the batch instead. QA asserts on that
  log or on the local queue, not on server counts.
- **Google's Android test devices** (Firebase Test Lab, which also runs Play's pre-launch report on every upload) only
  log too, detected by the `firebase.test.lab` system setting. Builds up to 3.5.10 did send, so Android counts for a
  version around its upload date can include test devices.

## Delivery

Milestones go into a small local queue (at most 50 pairs) and are sent in one batch when onboarding moves to another
step, when the app goes to the background, and on the next launch. A failed send keeps the queue for the next attempt;
`400` drops it (the batch can never succeed); `204` clears it. No retries in a loop, no background job just for this.

## Reading the numbers

`pnpm report healthmd 30` in `isolated-analytics` prints "App milestones" by platform. Compare each step's count with
the step before it per platform. Counts include only users with sharing on, so compare ratios, not totals with store
installs.

## Store disclosures

Shipping this changes:

- App Store privacy label: **Usage Data › Product Interaction**, *not linked to the user*, *not used for tracking*,
  purpose **Analytics**.
- Google Play Data safety: **App activity › App interactions**, *collected*, *not shared*, *optional* (users can turn
  it off), purpose **Analytics**, encrypted in transit.
- The privacy policy (all languages) gets an "In-app analytics" section matching this page.
