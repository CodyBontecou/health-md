---
title: "Connect Withings to Apple Health: what syncs, the Withings+ rule, and fixes"
description: "Connect Withings to Apple Health on iPhone: the menu path, the Withings+ rule for accounts created on or after October 13, 2026, export vs import, fixes, and daily files."
lead: "Yes, Withings syncs with Apple Health on iPhone. Here is the exact path, who needs Withings+, the export-vs-import mix-up, and a fix checklist for a stalled sync."
date: "2026-12-15"
updated: "2026-12-15"
verified: "2026-12-15"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
category: "Workflow guide"
related:
  - export-withings-data
  - export-apple-health-weight-data
  - whoop-to-apple-health
draft: false
tags:
  - withings
  - apple-health
  - iphone
---

**Does Withings sync with Apple Health? Yes, on iPhone: in the Withings app open Profile, tap the gear icon (Settings), choose Export health data to Apple Health, then pick the categories to share.** One catch: per Withings' [Health Connect policy notice](https://support.withings.com/hc/en-us/articles/23104637348241-Partner-Apps-What-is-Health-Connect), accounts created **on or after October 13, 2026** need an active Withings+ subscription to export data to third-party apps such as Apple Health; accounts that existed before that date are exempt. I checked these Withings pages on 2026-12-15. If Withings changes the notice, trust the notice over this page.

Quick answer:

- Path: **Profile → Settings (gear) → Export health data to Apple Health**.
- Account created before October 13, 2026: the rule does not apply to you.
- Account created on or after October 13, 2026: Withings+ is needed for the sync. Withings' pages I checked show no price, so none is given here.
- The sync is not automatic on iOS; you refresh it by hand (see the checklist).
- Withings' own CSV and PDF download stays free. See [Export Withings data](/blog/export-withings-data/).

Using Strava? See [Connect Strava to Apple Health](/blog/strava-to-apple-health/).

## Do you need Withings+ for Apple Health?

Only if your account was created on or after October 13, 2026. Withings' notice says users "will need an active Withings+ subscription in order to export their Withings data to third party apps" in that case, that accounts existing before the date are not affected, and that "you always have direct access to your data no matter what your subscription status."

A Withings staff reply in the [community thread](https://support.withings.com/hc/en-us/community/posts/51887047154577-Unacceptable-Apple-Health-Sync-is-now-behind-a-99-year-paywall-for-new-accounts) (October 15, 2026) says: "Every user, member or not, can export their full history as CSV or PDF at any time," and that if a membership ends, sync pauses, no data is lost, and sync resumes when the membership is active again. The rule follows the account's creation date, not the device you buy. Only the staff response is relied on here; other replies are not.

## How do I turn on Withings to Apple Health?

From Withings' [export guide](https://support.withings.com/hc/en-us/articles/46746224229777-Partner-Apps-Apple-Health-Exporting-Withings-data-into-Apple-Health):

1. In the Withings app, open your **Profile**.
2. Tap the **gear icon** in the upper right to open Settings.
3. Choose **Export health data to Apple Health** and connect to Apple Health.
4. Continue to the data selection screen, turn each data type on or off, then tap **Allow**.
5. Wait for the connection to finish, then close the confirmation.
6. Open the Health app, browse a metric, open a recent day and tap **Data Sources** to confirm **Withings** appears.

## What does Withings send to Apple Health, and what does it read?

Withings' articles do not list the data types by name; they say only that you choose categories on the selection screen.

| Direction | Where in Withings | What Withings names |
| --- | --- | --- |
| Withings → Apple Health (export) | Profile → Settings → Export health data to Apple Health | The categories you choose; individual types not stated |
| Apple Health → Withings (import) | Share tab → Apps → Health | The categories you choose; steps from the iPhone's built-in tracker and Apple Watch are named, other types not stated |
| Weight, body composition, blood pressure, heart rate, sleep | Either | Not stated |

Because Withings doesn't name types, check in the Health app which ones actually arrived rather than assuming a scale, watch, blood-pressure monitor or sleep mat sends everything. Withings also says steps from other trackers, or entered manually in Apple Health, are not imported into Withings.

## Export vs import: which switch am I flipping?

They are separate. **Export** (Profile → Settings → Export health data to Apple Health) makes Withings write to Apple Health. **Import** ([Importing Apple Health data into the Withings App](https://support.withings.com/hc/en-us/articles/203728916-Partner-Apps-Apple-Health-Importing-Apple-Health-data-into-the-Withings-App)) lives under **Share → Health** in the Apps section and makes Withings read Apple Health. Turning on import does not send your scale readings to Apple Health. Many top search results cover the import direction, so make sure you are following the export steps.

## Why isn't Withings syncing with Apple Health? (fix checklist)

Withings' [sync-issues article](https://support.withings.com/hc/en-us/articles/203956733-Partner-Apps-Apple-Health-Data-Synchronization-Issues) and export article say the iOS sync is not automatic. Work through these in order:

1. **Check the Withings+ rule.** Was your account created on or after October 13, 2026? If so, confirm your membership is active.
2. **Wait and confirm the data reached Withings.** Withings says to allow at least 15 minutes after adding data, then check the web dashboard.
3. **Refresh by hand.** Open Withings, open Apple Health, return to Withings, and pull down from the top of the Home tab. Repeat when you want fresh data.
4. **Re-run the setting.** Profile → Settings → **Export health data to Apple Health**, tap OK.
5. **Check permissions.** On the iPhone: Settings → Apps → Health → Data Access & Devices → Withings, and confirm reading or writing is enabled for the categories you want.
6. **If the Health slider is missing or stays disabled,** restart the phone.
7. **Update the Withings app and iOS** (general advice, not from Withings' article).
8. **Community tip, not Withings documentation:** users report turning on Background App Refresh for Withings in iPhone settings helps.
9. **Still stuck:** use the Contact us button on Withings' support page.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

Once readings show in Apple Health, export one completed day with Health.md and check the file against the Health app.

## Can Withings and my iPhone or Apple Watch double count?

Yes. An iPhone or Apple Watch can write steps and other records to Apple Health, and Withings may also hold or read activity, so the same day can carry more than one source. Apple Health lets you choose which source wins per category; see Apple's guide on [changing data source priority](https://support.apple.com/guide/iphone/iph5ede58c3d/ios). Withings also notes its step algorithm and Apple's differ, so totals can disagree. See [how overlapping step records work](/blog/export-apple-health-steps-data/).

## How do I save my Withings readings as daily files?

Health.md reads only what Apple Health holds, with its own permission, and writes one CSV, JSON or Markdown file per day to a folder you choose. If your Withings weight, body composition, blood pressure, heart rate or sleep reached Apple Health, it can include them. Whether Withings sends a given type is up to Withings; see the table above.

1. Open Health.md and connect Apple Health.
2. Pick a destination folder and a few metrics.
3. Export **Yesterday**, preview it and open the file.
4. Compare with the Health app, then widen the date range.

Guides: [weight](/blog/export-apple-health-weight-data/), [blood pressure](/blog/export-apple-health-blood-pressure/), [sleep](/blog/export-apple-health-sleep-data/), [Apple Health export](/apple-health-export/) and [Obsidian](/blog/export-apple-health-data-to-obsidian/).

Limits: Health.md does not connect to a Withings account, does not import Withings CSV files and cannot bypass Withings+. For files without a subscription, use Withings' own CSV/PDF download, covered in [Export Withings data](/blog/export-withings-data/).

The local folder export needs no Health.md account, and files go only to the folder you choose. Withings, Apple and any synced-folder service keep their own data handling. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it.

## What about Android?

Withings has a separate Health Connect route: see [Connect Withings to Health Connect](/blog/withings-to-health-connect/). For the native CSV/PDF download, see [Export Withings data](/blog/export-withings-data/).

## FAQ

**Is Withings compatible with Apple Health?** Yes, through Profile → Settings → Export health data to Apple Health, subject to the Withings+ rule for accounts created on or after October 13, 2026.

**Why isn't my Withings scale syncing with Apple Health?** Start with the fix checklist above: the account rule, a manual refresh, and the permissions under Data Access & Devices.

**Does Withings sync blood pressure to Apple Health?** Withings' export article doesn't name data types, so this page can't confirm it. Check the Health app after enabling the categories.

**Can I get my data out without Withings+?** Yes: per Withings staff, CSV and PDF downloads are available to every user. See [Export Withings data](/blog/export-withings-data/).

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>
