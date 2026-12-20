---
title: "Connect Withings to Health Connect: what syncs, the Withings+ rule, and fixes"
description: "Connect Withings to Health Connect on Android: the exact menu path, the Withings+ rule for accounts created on or after October 13, 2026, export vs import, fixes, and daily files."
lead: "Yes, Withings can write to Health Connect on Android. Here is the exact path, who needs Withings+, the export-vs-import mix-up, and a fix checklist for a stalled sync."
date: "2026-12-20"
updated: "2026-12-20"
verified: "2026-12-20"
verified_by: "Claude (agent)"
verified_method: traced
platform: android
category: "Workflow guide"
related:
  - withings-to-apple-health
  - export-withings-data
  - what-is-health-connect
draft: false
tags:
  - withings
  - health-connect
  - android
  - weight
---

**How do I connect Withings to Health Connect? Yes, you can: in the Withings app go to Profile → Settings (gear icon) → Export health data to Health Connect, tap Next, choose categories under Edit Permissions → Withings, tap Allow, then Done.** One catch: per Withings' [Health Connect policy notice](https://support.withings.com/hc/en-us/articles/23104637348241-Partner-Apps-What-is-Health-Connect), accounts created **on or after October 13, 2026** need an active Withings+ subscription to export data to third-party apps; accounts created before that date are exempt. These claims rest on Withings pages last read on 2026-12-15 (see our [Apple Health guide](/blog/withings-to-apple-health/)); I did not re-read them on the publish date. If Withings changes the notice, trust the notice over this page.

Quick eligibility check:

- Account created **before** October 13, 2026: the Withings+ rule does not apply to you.
- Account created **on or after** October 13, 2026: Withings+ is needed for the sync. The Withings pages I relied on show no price, so none is given here.

On an iPhone instead? See [Connect Withings to Apple Health](/blog/withings-to-apple-health/).

## Do you need Withings+ for Health Connect?

Only if your account was created on or after October 13, 2026. Withings' notice says users "will need an active Withings+ subscription in order to export their Withings data to third party apps" in that case, and that "you always have direct access to your data no matter what your subscription status."

A Withings staff reply in the [community thread](https://support.withings.com/hc/en-us/community/posts/51887047154577-Unacceptable-Apple-Health-Sync-is-now-behind-a-99-year-paywall-for-new-accounts) (October 15, 2026) says the cutoff follows the account, not the device you buy, and that every user can export their full history as CSV or PDF. Native CSV/PDF downloads therefore stay available to everyone; see [Export Withings data](/blog/export-withings-data/).

## Step by step: how do I export Withings data to Health Connect?

From Withings' [export guide](https://support.withings.com/hc/en-us/articles/27322856325905-Partner-Apps-Health-Connect-Exporting-Withings-data-into-Health-Connect):

1. Open the Withings app.
2. Open your **Profile**.
3. Open **Settings** (the gear icon).
4. Choose **Export health data to Health Connect**.
5. Tap **Next**.
6. In the permission screen, go to **Edit Permissions → Withings** and choose the categories to share, then tap **Allow**.
7. Tap **Done**.

Withings also says steps entered manually in Health Connect are not imported into Withings.

## Export vs import: two different switches

Withings has two separate Health Connect connections:

| Direction | Where in Withings | What it does |
| --- | --- | --- |
| Export (Withings → Health Connect) | Profile → Settings → Export health data to Health Connect | Withings writes the categories you allow |
| Import (Health Connect → Withings) | Share tab → Health Connect under "Apps" | Withings reads from Health Connect; see Withings' article "Importing Health Connect data into the Withings App" |

Turning on import does not mean Withings writes your measurements out. Many search results cover the import direction, so make sure you are following the export steps.

**What about Google Fit?** Withings' article on linking Google Fit says the link is no longer possible as of May 6, 2024; Health Connect is the replacement route. If you were searching "Withings Google Fit", use the steps above. See also [what Health Connect is](/blog/what-is-health-connect/).

## What does Withings sync to Health Connect?

Withings' articles don't list the exact data types. You choose categories on the permission screen, so the honest answer is: the categories you allow. To see what arrived, open Health Connect, look at **App permissions** and the data entries for one day you know has a reading, and check a real record. Don't assume a scale, watch or blood-pressure monitor sends every metric; confirm each one you want.

## Why isn't Withings syncing to Health Connect? (fix checklist)

1. **Check Withings+ eligibility.** Was your account created on or after October 13, 2026? If so, confirm your membership is active.
2. **Check export is on, not just import.** Profile → Settings → **Export health data to Health Connect**, not the Share tab connection.
3. **Check the categories.** Under **Edit Permissions → Withings**, make sure the ones you need are allowed.
4. **Open the Withings app** so it syncs from the device first; Health Connect can only receive what Withings has.
5. **Find Health Connect.** On Android 14 or later it is part of your phone's Settings; on Android 13 and earlier it is a separate app, as Google's [Get started with Health Connect](https://support.google.com/android/answer/12201227) explains. See [What is Health Connect?](/blog/what-is-health-connect/).
6. **Disconnect and reconnect export,** then repeat the seven steps.
7. **Check one specific record** for a known day in Health Connect rather than relying on a "connected" status.

Some users report that only part of their sleep data arrives; if that happens, check step 3 and step 7 for the sleep category.

## How far back does the older history go?

Per Android's developer docs on [reading older data](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data), Health Connect normally lets a reading app see data from up to 30 days before read permission was first granted, plus later data. That is separate from what Withings itself writes, and a new connection doesn't guarantee a backfill.

## How do I save Withings data as daily files with Health.md (Android)?

Limits first: Health.md does not connect to a Withings account, does not import Withings CSV files and cannot bypass Withings+. It reads records already in Health Connect that you authorize.

1. Install Health.md from Google Play.
2. Choose the **Health Connect** source.
3. Grant read access for the categories you verified above.
4. Export one completed day as CSV, JSON or Markdown to a folder you choose.
5. Open the file and compare it with Health Connect before widening the range.

See the fictional [sample CSV](/assets/samples/health-connect-summary-excerpt.csv), the [Health Connect export page](/health-connect-export/), the [Android guide](/docs/android/) and [Health Connect to Obsidian](/blog/export-health-connect-to-obsidian/).

Want your Withings weigh-ins and readings as daily CSV, JSON or Markdown files on Android? Health.md reads Health Connect only, has no Withings account connection and no Withings+ bypass. For files without a subscription, use Withings' CSV/PDF download.

<a class="button" href="https://play.google.com/store/apps/details?id=com.healthmd.android">Get Health.md on Google Play</a>

## Where do my files go?

The local folder export needs no Health.md account, and files go only to the folder you choose; there is no Health.md server copy by default. Withings, Google and any synced-folder service keep their own data handling. The Health.md Cloud pilot is separate, opt-in, single-owner and not generally available, and this folder workflow doesn't use it. See [exporting health data without the cloud](/blog/export-health-data-without-the-cloud/).

## On iPhone instead?

Read [Connect Withings to Apple Health](/blog/withings-to-apple-health/).

## FAQ

**Is Withings compatible with Health Connect?** Yes, through Profile → Settings → Export health data to Health Connect, subject to the Withings+ rule for accounts created on or after October 13, 2026.

**Do I need Withings+?** Only if your account was created on or after October 13, 2026, per Withings' notice.

**Why isn't Withings syncing to Health Connect?** Start with the fix checklist: eligibility, export (not import), categories under Edit Permissions → Withings, and a real record check.

**Can Withings read data from Health Connect?** Yes, through the separate import connection under the Share tab, but manually entered steps are not imported and import doesn't make Withings write data out.

**Can I get my Withings data without a subscription?** Yes: per Withings staff, CSV and PDF downloads are available to every user. See [Export Withings data](/blog/export-withings-data/).

<a class="button" href="https://play.google.com/store/apps/details?id=com.healthmd.android">Get Health.md on Google Play</a>
