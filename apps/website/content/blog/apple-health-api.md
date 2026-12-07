---
title: "Does Apple Health have an API? (No, but here's how to get your data as JSON)"
description: "No. Apple Health has no web or REST API; HealthKit is on-device only. Compare 5 real ways to get your own Apple Health data as JSON or HTTP."
lead: "There is no Apple server to call. Here are the five real routes to your own Apple Health data, ranked by effort, with a minimal receiver you can run."
date: "2026-12-07"
updated: "2026-12-07"
category: "Workflow guide"
platform: apple
related:
  - private-health-data-webhooks
  - best-apple-health-export-apps
  - healthmd-cli-direct-iphone-mcp
draft: false
verified: "2026-12-07"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - api
  - json
  - healthkit
  - webhooks
---

**No. Apple Health has no web or REST API, and there is no Apple server you can call.** [HealthKit](https://developer.apple.com/documentation/healthkit) is an on-device framework: only an app running on the iPhone (or Apple Watch, iPad or Vision Pro) can read your data, after you grant permission for each data type.

So "getting an API" really means choosing which on-device app moves the data to your code. This guide lists every real route and what each costs in effort.

## Why is there no Apple Health web API?

- **The data lives on the device.** HealthKit is a framework that apps link against and call locally; it is not a hosted service with an endpoint.
- **Access is granted per data type.** An app must request permission for each type it wants to read, as described in Apple's [Authorizing access to health data](https://developer.apple.com/documentation/healthkit/authorizing-access-to-health-data).
- **Read permission is private.** Apple's authorization documentation explains that apps are not told whether read access was granted, so an app cannot probe what you have declined.

## Which route should you use?

| Route | Output | Automatic? | Effort | Best for |
|---|---|---|---|---|
| 1. Apple's "Export All Health Data" | `export.zip` with `export.xml` | No, manual and one-off | Low to start, high to parse | A one-time full archive |
| 2. Build your own iOS app with HealthKit | Whatever your app writes or sends | Whatever you code | High: Xcode, Apple developer account, on-device code | Custom apps and full control |
| 3. An iPhone app that writes JSON/CSV files | One JSON (or CSV) file per day in a folder | You choose when to export | Low | Scripts that read local files |
| 4. An iPhone app that POSTs JSON to your endpoint | HTTP POST body | Per export | Medium: you run a receiver | Self-hosted servers and webhooks |
| 5. Query from a Mac, terminal or AI tool | Typed query results, files | On demand | Medium | Terminal workflows and AI assistants |

Health.md covers routes 3, 4 and 5, but it is not the only option: routes 1 and 2 need no third-party app, and other apps also offer file or webhook export (see [Health.md vs Health Auto Export](/blog/health-md-vs-health-auto-export/) and [best apps to export Apple Health data](/blog/best-apple-health-export-apps/)).

<div class="cta-row">
<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Send one day of Apple Health data as JSON to your endpoint: Get Health.md for iPhone</a>
<a class="button secondary" href="/docs/reference/generated/automation/api-export-v1.json">Inspect the fictional JSON sample</a>
</div>

## Route 1: How do I use Apple's built-in export?

1. Open **Health** on your iPhone and tap your picture or initials.
2. Choose **Export All Health Data**.
3. Pick where to save the share-sheet output; Apple documents the steps in its [Health sharing guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios).
4. Unzip a copy of `export.zip` and parse `export.xml` with your own code.

It is free and complete, but manual, one-off and heavy XML. See [Apple Health XML export](/blog/apple-health-xml-export/) for opening and converting it.

## Route 2: How do I build my own HealthKit app?

1. Create an iOS app in Xcode with an Apple developer account and add the HealthKit capability.
2. Request read authorization for the types you need, per Apple's [authorization guide](https://developer.apple.com/documentation/healthkit/authorizing-access-to-health-data).
3. Query HealthKit on the device.
4. If you want the data elsewhere, write your own code to send it to your server; HealthKit itself never exposes a server API.

## Route 3: How do I get JSON files my script can read?

1. In Health.md on iPhone, open **Export** and, under **Export Target**, choose **Local Folder**, then pick a folder.
2. Choose JSON as the format, your date range and metrics, then tap **Export**.
3. Health.md writes one JSON file per day. Read the folder from Python or Node.

See [Apple Health to CSV](/apple-health-to-csv/) for the CSV variant and the [format reference](/docs/format/) for fields.

## Route 4: How do I POST Apple Health JSON to my own endpoint?

1. In Health.md, go to **Export**, and in **Export Target** choose **API Endpoint**.
2. Enter your URL, such as `https://api.example.com/healthmd/ingest`.
3. Optional: enter a bearer token. Health.md stores it in Keychain and sends a plain token as `Authorization: Bearer <token>`.
4. Tap **Done**, choose your date range and metrics, then tap **Export**.

Health.md sends one POST per export action. The body is a `healthmd.api_export` envelope with daily records, and any `2xx` response counts as success. Details: [API Endpoint](/docs/api-endpoint/), [API and CLI reference](/docs/reference/api-and-cli/) and [private health data webhooks](/blog/private-health-data-webhooks/). Other apps, such as Health Auto Export, also offer REST or webhook export.

<div class="cta-row">
<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Send one day of Apple Health data as JSON to your endpoint: Get Health.md for iPhone</a>
<a class="button secondary" href="/docs/reference/generated/automation/api-export-v1.json">Inspect the fictional JSON sample</a>
</div>

### What does a minimal receiver look like?

This Python receiver accepts `POST` with `application/json`, checks a bearer token, stores each record by `records[].date`, and returns `204`. Its fields come from the [fictional sample](/docs/reference/generated/automation/api-export-v1.json).

```python
import json, os
from http.server import BaseHTTPRequestHandler, HTTPServer

TOKEN = os.environ["TOKEN"]
os.makedirs("data", exist_ok=True)

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.headers.get("Authorization") != f"Bearer {TOKEN}":
            return self.send_response(401), self.end_headers()
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if body.get("schema") != "healthmd.api_export":
            return self.send_response(422), self.end_headers()
        for record in body["records"]:
            with open(f"data/{record['date']}.json", "w") as f:
                json.dump(record, f)  # same date overwrites: idempotent
        self.send_response(204); self.end_headers()

HTTPServer(("", 8080), Handler).serve_forever()
```

This is a sketch for local testing. For anything reachable beyond your machine, serve it over HTTPS, add size limits, and avoid logging payloads. The docs recommend making the endpoint idempotent by date and using `records[].date` as the per-day key, which this does by overwriting.

## Route 5: How do I query Apple Health from a Mac, terminal or AI tool?

- **CLI:** the standalone `healthmd` command pairs with an open Health.md app on your phone and never reads Apple Health from the computer. See the [CLI guide](/docs/cli/).
- **Loopback query API:** Health.md for Mac serves a versioned local API on loopback port `17645`. It stays on the Mac and must not be exposed to the network: it has no bearer token, and any local process can call it while Health.md is open. See [Loopback query API](/docs/agent-api/).
- **MCP server:** Codex, Claude and other MCP hosts can query Apple Health through Health.md's MCP helper. See [MCP](/docs/mcp/) and the [CLI and MCP overview](/blog/healthmd-cli-direct-iphone-mcp/).

## What about B2B aggregators such as Terra?

Aggregator products are SDKs that a company embeds in its own iOS app. They still read HealthKit on the phone, so they are not a way for an individual to get their own data; they serve developers building products for other people.

## Can ChatGPT or Claude read Apple Health data?

Not directly: neither reads HealthKit by itself. You can upload a file you exported ([Apple Health to ChatGPT](/blog/apple-health-to-chatgpt/), [Analyze Apple Health with Claude](/blog/analyze-apple-health-with-claude/)), or connect an MCP host to Health.md ([MCP](/docs/mcp/)).

## Is there an API on Android?

Android's Health Connect is also an on-device API rather than a web service. See [Health Connect export](/health-connect-export/) for the Android workflow.

## What does this mean for privacy?

The local folder workflow sends nothing to a Health.md server. The API Endpoint target deliberately sends the data you select to a URL you choose, so use HTTPS and an endpoint you control. The separate opt-in, single-owner Health.md Cloud pilot retains only API exports intentionally uploaded to it, has no public signup, and is not generally available. See the [privacy policy](/privacy-policy.html#retention).

## FAQ

### Does Apple Health have an API?

No web or REST API. HealthKit is on-device, and only an app on your device can read it after you authorize each data type.

### Can I pull Apple Health data from a server?

Not directly. A server can only receive data that an app on your phone sends it, for example through an API Endpoint export.

### Can I get Apple Health data as JSON?

Yes: use Health.md to write JSON files per day or POST JSON to your endpoint, or parse Apple's `export.xml` yourself.

### Is there an Apple Health MCP server?

Health.md ships an MCP helper for Mac and a portable preview; see [MCP](/docs/mcp/) for requirements. For the broader export landscape see [Apple Health export](/apple-health-export/).
