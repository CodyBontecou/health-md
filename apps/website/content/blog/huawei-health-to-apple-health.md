---
title: "Connect Huawei Health to Apple Health: which app, what syncs, and fixes"
description: "Turn on HealthKit sharing in the Huawei Health iPhone app, allow it in Apple Health, check which of the two Huawei apps you have, and fix syncing that stops."
lead: "Huawei Health can share data with Apple Health once you allow it on both sides. Here are the two switches, which of the two Huawei iPhone apps you have, what is documented versus reported, a fix list, and how to keep the records as daily files."
date: "2026-12-20"
updated: "2026-12-20"
verified: "2026-12-20"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
category: "Workflow guide"
related:
  - export-huawei-health-data
  - export-apple-health-steps-data
  - export-apple-health-sleep-data
draft: false
tags:
  - huawei
  - apple-health
  - healthkit
  - sync
---

**Does Huawei Health sync with Apple Health? Yes: the Huawei Health iPhone app can write to Apple Health once you allow it.** Turn on sharing in Huawei Health (Huawei's regional statement points to **Me → Privacy management → Data sharing and authorization**; wording varies by app version), then allow the categories in Apple's Health app. Both switches must be on.

> **Quick answer (checked 2026-12-20)**
> 1. **In Huawei Health:** Me → Privacy management → Data sharing and authorization, then the Apple Health / HealthKit option. Menu wording varies by version.
> 2. **In Apple Health:** tap your picture or initials, then below Privacy tap **Apps**, choose Huawei Health and turn on the categories you want.

I could not run a Huawei watch or the Huawei app, so the Huawei steps come from Huawei's own pages and the App Store listings, not a live walkthrough. If a menu differs on your phone, trust your phone.

## Which Huawei app do you have on iPhone?

There are two Huawei apps on the App Store, and a watch pairs with one of them:

- [HUAWEI Health](https://apps.apple.com/us/app/-/id1325481372) (checked 2026-12-20).
- [HUAWEI Health: Global](https://apps.apple.com/sa/app/id6740115642) (checked 2026-12-20). Its listing says it brings HUAWEI Health+ membership features to users across Europe.

Open the app your watch is paired with and use that one for the steps below. This page doesn't say which countries get which app beyond what the listings say. Both listings mention HealthKit in the same way (see the table).

## How do I set it up step by step?

**On the Huawei side**

1. Update Huawei Health and make sure your watch or band is paired and has synced.
2. Go to **Me → Privacy management → Data sharing and authorization** and find the Apple Health / HealthKit entry. Huawei's [September 2026 regional privacy statement](https://privacy-dre.dbankcdn.com/agreement/scope/huawei/health/privacy-statement/hkgroup_b0_20260910_0/default/privacy-statement-en-us.htm?bgmode=white&ctype=huawei&timestamp=2026100317) describes consent-based sharing of fitness and sleep data to Apple HealthKit under that path. It is regional documentation, so your version may differ.
3. Accept the Apple Health permission sheet if it appears and turn on the categories you want.

**On the Apple side**

Per Apple's [Share health and fitness data with apps and devices](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) (checked 2026-12-20): in the Health app tap your picture or initials, below Privacy tap **Apps** (or **Devices**), tap Huawei Health, then turn on permission to write data to Health. Menu labels differ between iOS versions; you can also look under Settings → Health → Data Access & Devices on versions that have it.

**Check that it worked**

Open Apple Health → Browse → Steps, scroll to Show All Data or Data Sources, and confirm Huawei Health is listed as a source. Menu names vary by iOS version.

## What syncs to Apple Health and what doesn't?

| Data type | What Huawei documents | What users report |
|---|---|---|
| Weight | Both App Store listings say Huawei Health can synchronize weight data with HealthKit | Not checked |
| Exercise / workouts | Both listings say exercise data can be synchronized to HealthKit | Users report workout active energy not showing in Apple Health |
| Steps | Not stated by Huawei in the pages cited here (the regional statement mentions fitness data generally) | Users report steps lower in Apple Health than in Huawei Health |
| Sleep | The regional statement mentions sleep data; stages and fields are not stated by Huawei | Users report sleep not syncing until the Huawei app is opened |
| Heart rate | Not stated by Huawei | Not checked |
| Huawei-only features and scores | Not stated by Huawei as shared; they stay in the Huawei app | Not checked |

"Users report" comes from the [Apple Community thread](https://discussions.apple.com/thread/254576993) and App Store reviews; these are individual reports, not confirmed behavior. A third-party vendor has made claims about how sleep arrives; I haven't confirmed them, so I leave them out.

**Older data:** no source I found says Huawei backfills older days into Apple Health. Check an older day in Apple Health before assuming history came across.

## Why did Huawei Health stop syncing with Apple Health?

Try in order:

1. **Update both apps** (Huawei Health and iOS).
2. **Open Huawei Health** so it syncs from the watch first. Users report that data can wait until the app is opened.
3. **Recheck both switches**: Huawei's Data sharing and authorization, and Apple Health's Apps list.
4. **Check Background App Refresh** for Huawei Health in iOS Settings (general iOS setting; not a Huawei-documented step).
5. **Watch for duplicate steps.** Apple Health ranks sources per data type, so iPhone and Huawei steps shouldn't normally be added twice. Look for a Data Sources & Access (or similar) option inside the data type to reorder sources; I couldn't confirm the exact menu on an Apple page, so the wording may differ on your iOS version.
6. **Last resort:** turn sharing off and on again in Huawei Health, then recheck the Apple permissions.

Steps 4 to 6 are community or general advice, not Huawei-documented.

## Does Apple Health data go back to Huawei?

The App Store listings say Huawei Health can obtain exercise data from HealthKit. Nothing more is stated here.

## What about Android phones?

Huawei's regional statement describes Health Connect sharing, but availability varies by app version and region. See [Export Huawei Health data](/blog/export-huawei-health-data/) and the [Health Connect export guide](/health-connect-export/). Nothing here is a promise that your phone offers it.

## Can I keep my Huawei data as daily files?

Once records are in Apple Health, Health.md can save the shared steps, sleep, workouts and weight as daily Markdown, CSV or JSON in a folder you choose. See [steps](/blog/export-apple-health-steps-data/), [sleep](/blog/export-apple-health-sleep-data/), [workouts](/blog/export-apple-health-workouts/) and [weight](/blog/export-apple-health-weight-data/), and the [iPhone first export](/docs/iphone-first-export/) and [Apple Health export](/apple-health-export/) guides. Export one completed day first and compare it with Apple Health.

Health.md doesn't sign in to Huawei, doesn't read Huawei's ZIP archive, and can't recover data that never reached Apple Health. For the full archive, use the [Huawei export guide](/blog/export-huawei-health-data/). If you also use Strava, see [Connect Strava to Apple Health](/blog/strava-to-apple-health/).

[Get Health.md for iPhone](https://apps.apple.com/us/app/health-md/id6757763969)

Export one completed day first and check the file.

## Is this private?

The local folder export workflow needs no Health.md account, and files go only to the folder you choose. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it. Huawei's own cloud sync follows Huawei's policy.

## FAQ

**Can I use a Huawei watch with an iPhone?** The two Huawei apps are on the iPhone App Store, so the watch can pair with one of them. Which features work on iOS is not stated here.

**Does it sync my old data?** Huawei doesn't state that older days are backfilled. Check an older day.

**Why are my steps different in the two apps?** Huawei doesn't state. Users report lower steps in Apple Health; check Data Sources and duplicates.

**Does sleep sync?** The regional statement mentions sleep data sharing; Huawei doesn't state stages or fields. Users report delays until the app is opened.
