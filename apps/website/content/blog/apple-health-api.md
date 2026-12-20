---
title: "Does Apple Health have an API? Your real options"
description: "Apple Health has no web or REST API. Compare real ways to get your data out: Apple's XML export, JSON to your own endpoint, daily files, CLI or MCP, and HealthKit."
lead: "There is no cloud endpoint to call. Data is read on the iPhone by an app you permit, so the real choice is which route sends it where you need it."
date: "2026-12-09"
updated: "2026-12-09"
category: "Developer guide"
platform: apple
related:
  - private-health-data-webhooks
  - apple-health-xml-export
  - export-apple-health-data-to-json
draft: false
verified: "2026-12-09"
verified_by: "isobot (agent)"
verified_method: mixed
tags:
  - apple-health
  - healthkit
  - api
  - json
---

**No. Apple Health has no web or REST API and no cloud endpoint you can call with a key.** Health data can only be read on the device through HealthKit, by an app you have given permission. Apple's **Export All Health Data** gives a one-off XML archive, and every "Apple Health API" product is an iPhone app that reads HealthKit and sends the data on.

New to sending data to your own server? Start with [a private Apple Health webhook](/blog/private-health-data-webhooks/).

## What is HealthKit, and what can't it do?

Apple describes HealthKit as ["a central repository for health and fitness data on iPhone and Apple Watch"](https://developer.apple.com/documentation/healthkit); with the user's permission, apps communicate with the HealthKit store to access and share that data. The app is the only door, so your script cannot ask Apple for your data.

Apple's [Protecting user privacy](https://developer.apple.com/documentation/healthkit/protecting-user-privacy) page sets the rules that shape every option below:

- The user grants each app permission to read and write, separately for each data type.
- An app is not told when read permission is denied; from its point of view, no data of that type exists. An empty result is not proof of no data.
- The device encrypts the HealthKit store while locked, so an app may not be able to read it when it runs in the background.

## Which route should you use?

| Your goal | Route | Format | Automation | Caveat |
| --- | --- | --- | --- | --- |
| One-off full history | Apple's **Export All Health Data** (see the [XML export guide](/blog/apple-health-xml-export/)) | XML in an `export.zip` archive | Manual | One big archive; you parse it yourself |
| JSON to your own server or webhook | An iPhone app that POSTs JSON, such as Health.md's [API Endpoint](/docs/api-endpoint/) | JSON | Runs when you export; see [limits](#section-what-limits-should-you-plan-for) | You build and secure the receiver ([guide](/blog/private-health-data-webhooks/)) |
| Daily files for scripts | Health.md folder export ([CSV](/apple-health-to-csv/), [Python recipe](/blog/apple-health-to-python/)) | CSV, JSON or Markdown, one file per day | Scheduled exports, subject to iOS | Files land in a folder on or synced from the phone |
| Query from a computer or AI agent | Health.md [CLI and MCP](/blog/healthmd-cli-direct-iphone-mcp/) ([MCP docs](/docs/mcp/)) | Typed query results | On demand | The iPhone must be reachable; the portable CLI is a preview |
| Your own iOS app | HealthKit directly | Whatever you build | Yours | Needs an Apple developer setup and per-user permission |
| A product for many users | A third-party aggregator service (for example Terra or Open Wearables) | See their documentation | Their service | Aggregators are separate companies; check their own pages for terms and coverage |

Health.md is one option among several. Health Auto Export lists a REST API destination in its [App Store listing](https://apps.apple.com/us/app/health-auto-export-json-csv/id1115567069) and documents it on its [automations help page](https://help.healthyapps.dev/en/health-auto-export/automations/). Health.md is the wrong choice if you are building your own iOS app (use HealthKit) or need a multi-user backend (use an aggregator). For a wider comparison, see [best apps to export Apple Health data](/blog/best-apple-health-export-apps/).

<div class="cta-row">
<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Send one day of Apple Health JSON to your own endpoint</a>
<a class="button secondary" href="/docs/reference/generated/automation/api-export-v1.json">See the fictional JSON sample</a>
</div>

## What does the JSON look like?

Health.md's API Endpoint sends one POST per export action. The body is a `healthmd.api_export` envelope that contains daily `healthmd.health_data` records. This is the start of the [fictional sample file](/docs/reference/generated/automation/api-export-v1.json), copied unchanged:

```json
{
  "daily_record_schema" : "healthmd.health_data",
  "daily_record_schema_version" : 8,
  "date_range" : {
    "end" : "2026-03-16",
    "start" : "2026-03-15"
  },
  "exported_at" : "2026-03-15T12:34:56.000Z",
```

and the end of the same file:

```json
  "record_count" : 1,
  "schema" : "healthmd.api_export",
  "schema_version" : 1,
  "source" : "ios"
}
```

Between them sit `failed_date_details` and `records`, where each record has a `date`, `schema` and `schema_version`. The [API Endpoint docs](/docs/api-endpoint/) and the [API and CLI reference](/docs/reference/api-and-cli/) document every field. For daily JSON files instead of a POST, see [how to export Apple Health data to JSON](/blog/export-apple-health-data-to-json/). Your endpoint should accept `POST` with `application/json` and return a `2xx` status once it has safely stored the payload.

## What limits should you plan for?

- **The phone has to be available.** Apple says the store is encrypted while the device is locked, so background reads can fail. iOS does not guarantee background runs, so treat a scheduled export as a target, not a promise. See [automatic exports](/blog/automatically-export-apple-health-data/).
- **Back-fill in small chunks.** Test one day first, then widen the range. Long ranges are safer as resumable jobs; see [why multi-day exports should be resumable](/blog/resumable-multi-day-health-exports/).
- **Make the receiver idempotent by date.** A repeated export of the same range should update that day, not duplicate it.

## Where does the data go?

The folder export writes files to a folder you choose, so your data stays on your own devices and whatever sync service you pick. The API Endpoint sends selected data only to the URL you enter, so use an endpoint you control and prefer HTTPS. The separate Health.md Cloud pilot is opt-in, single-owner and not generally available; neither route above uploads to it unless you choose it. See the [privacy policy](/privacy-policy.html#retention).

## FAQ

### Does the Apple Health app have an API?

No web API. Apps access it on the device through HealthKit, with your permission for each data type.

### Can I pull data from Apple Health?

Yes, with an iPhone app you authorize: Apple's built-in XML export, or an app that writes files or POSTs JSON. A script on your computer cannot read Apple Health directly.

### Can ChatGPT access Apple Health?

Not by itself. See [Apple Health to ChatGPT](/blog/apple-health-to-chatgpt/) for the routes.

### Is there an Apple Health API for Android?

No. Android uses Health Connect, which is a separate on-device store; see [Health Connect export](/health-connect-export/).
