---
title: "Give ChatGPT or Claude your Apple Health data: every way, compared"
description: "ChatGPT Health and Claude's iPhone app can read Apple Health in the US. Compare them with MCP and file uploads by region, plan, freshness and control."
lead: "In the US with an iPhone, use the native connection in ChatGPT or Claude. Outside the US, on Claude's free plan, on desktop, or to keep a file you can check, use MCP or files."
date: "2026-12-14"
updated: "2026-12-14"
category: "App comparison"
platform: both
related:
  - apple-health-to-chatgpt
  - analyze-apple-health-with-claude
  - apple-health-mcp-servers
draft: false
verified: "2026-12-14"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - chatgpt
  - claude
  - ai
  - health-connect
  - comparison
---

**If you are in the US and have an iPhone, use the native connection: in ChatGPT open Health, then Accounts, then Add account, then Apple Health; in the Claude iPhone app, ask a health question and allow the categories on the iOS Health screen.** OpenAI lists Health for eligible, logged-in ChatGPT Free, Go, Plus and Pro users in the US. Anthropic says Claude's Health features are in beta, need a Pro, Max or Ultra plan and are US only. Neither can write to Apple Health. Outside the US, on Claude's free plan, on desktop only, or if you want a file you can check, use an MCP server or export files with Health.md and upload them. Sources checked **December 14, 2026**: OpenAI's [Health in ChatGPT](https://help.openai.com/en/articles/20001036-health-in-chatgpt) and Anthropic's [Use Claude with iOS apps](https://support.claude.com/en/articles/11869619-use-claude-with-ios-apps).

## Which route should you pick?

- **US, iPhone, ChatGPT:** the native Health connection is the easiest route. See [Connect Apple Health to ChatGPT](/blog/apple-health-to-chatgpt/).
- **US, iPhone, Claude Pro, Max or Ultra:** the native iPhone connection is the easiest route. See [Apple Health and Claude](/blog/analyze-apple-health-with-claude/).
- **Outside the US, or Claude's free plan:** both native connections are US-only, and Anthropic's requires a paid plan. Upload files instead ([details below](#section-what-if-i-m-outside-the-us-or-on-a-free-plan)).
- **You want desktop or agent queries:** use an MCP server. See [Apple Health MCP servers compared](/blog/apple-health-mcp-servers/).
- **You want a file you keep and can check:** export CSV, JSON or Markdown with Health.md and upload it to either assistant. To compare export apps by job, see the [best apps to export Apple Health data](/blog/best-apple-health-export-apps/).
- **Android:** see [the Android section](#section-what-about-android-and-health-connect).

## Who published this, and how did we check?

Health.md is our app, and it appears in this comparison. On December 14, 2026 we read the OpenAI and Anthropic help articles linked above and Apple's [Health sharing guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios), and traced Health.md's behavior through its own docs. This is a documentation comparison; we did not run every route. Where a source is silent, we write "not stated".

## How do the routes compare?

<div class="article-table-scroll" role="region" aria-label="Ways to give ChatGPT or Claude Apple Health data" tabindex="0">

| Route | Works with | Where you set it up | Region and plan limits | Data freshness | What you keep | Can you check exact values? |
|---|---|---|---|---|---|---|
| ChatGPT Health (native) | ChatGPT | ChatGPT: Health → Accounts → Add account → Apple Health; needs an iPhone | Eligible, logged-in Free, Go, Plus and Pro users in the US | Synced to ChatGPT; OpenAI says some proprietary scores may not transfer | Nothing locally; disconnect from Health → Accounts | Not stated |
| Claude iPhone app (native, beta) | Claude on iPhone | Ask a health question; allow categories on the iOS Health screen | Beta; Pro, Max or Ultra; US only | Not stated | Nothing locally; manage in iPhone Settings | Not stated |
| Apple Health MCP servers | MCP clients such as Claude Desktop or Claude Code | The server's own setup; see [our MCP comparison](/blog/apple-health-mcp-servers/) | Varies by server | Export file, live iPhone or synced copy, depending on the server | Depends on the server | Depends on the server |
| Apple's export (`export.zip` / XML) uploaded manually | Any assistant that accepts the file | iPhone: Health → Summary → profile → Export All Health Data | Not stated by Apple as limited by region | Snapshot | The archive, in XML format | Yes, but the file is large XML that usually needs converting |
| Health.md files (CSV, JSON, Markdown) uploaded | Either assistant, if your plan accepts file uploads | Health.md on iPhone, saved to a folder you choose | Not region-limited by Health.md; the assistant's own upload rules apply | Snapshot; new exports need a new upload | The files | Yes: compare answers with the rows |
| Health.md local MCP (Mac helper) and CLI preview | MCP-capable agents | [MCP reference](/docs/mcp/) | Preview CLI is not qualified for stable 1.0 | Mac helper: last refresh; CLI preview: read from the iPhone per request | Local context on your computer | Yes: ask for the returned scope and rows |

</div>

Last checked December 14, 2026.

## Can I give ChatGPT access to Apple Health?

Yes, if you're an eligible user in the US. Open **Health**, choose **Accounts**, select **Add account**, then **Apple Health**; connecting needs an iPhone. To disconnect, open **Health → Accounts**, use the ••• menu, choose **Manage**, then **Disconnect**. OpenAI says synced data is deleted within 30 days, but information already in conversations stays until you delete those chats. OpenAI also says synced Health data is not used to train its foundation models or target ads, while your model improvement settings still govern conversations that reference it. ChatGPT cannot write to Apple Health. Full steps: [Connect Apple Health to ChatGPT](/blog/apple-health-to-chatgpt/).

## Can Claude read Apple Health?

Yes, in the Claude iPhone app, on a Pro, Max or Ultra plan in the US (beta). Ask a health or fitness question and choose the data types on the iOS Health permissions screen. To change access later, go to iPhone **Settings → Health → Data Access & Devices → Claude**. Claude can read but not write or modify entries in Apple Health. Full steps: [Apple Health and Claude](/blog/analyze-apple-health-with-claude/).

## What if I'm outside the US or on a free plan?

Use files. With Health.md on iPhone, export CSV, JSON or Markdown for the days and metrics you choose; you get **one file per day**. Export one day first, check it against Apple Health, then upload it to your assistant and ask it to show the rows behind every number. Try the [synthetic daily CSV sample](/docs/reference/generated/core/summary-day.csv) and [your first iPhone export](/docs/iphone-first-export/). Whether your plan accepts uploads, and the limits, are set by the assistant.

The other file route is Apple's own export: **Health → Summary →** your picture or initials **→ Export All Health Data** produces an XML file per Apple's guide. It is large and usually needs converting before an assistant can use it; see [Apple Health XML export](/blog/apple-health-xml-export/). Health.md does not import or convert that archive.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

Health.md exports CSV, JSON or Markdown files that you keep and can upload to either assistant. If you're eligible in the US, the native connection is the easier route; files are for when it doesn't fit or you want to check the values. See [Apple Health to CSV](/apple-health-to-csv/).

## Is there an MCP server for Apple Health?

Yes, several exist, and none comes from Apple; they read an export, a live iPhone app or a synced copy. We compare them by data source in [Apple Health MCP servers compared](/blog/apple-health-mcp-servers/) and don't rank them here. Health.md's CLI/MCP route is a preview; see [Query Apple Health with Claude or Codex](/blog/query-apple-health-with-claude-or-codex/).

## What about Android and Health Connect?

OpenAI's article says Health Connect is the Android option in ChatGPT and that connecting it requires an Android device. Anthropic's iOS article does not mention Health Connect; that is not a claim that Claude has no Android option. For Android files, see [Health Connect export](/health-connect-export/) or [get Health.md on Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android).

## What changes between a native connection and a file?

- **Live vs snapshot.** A native connection syncs; an uploaded file is as fresh as your last export.
- **Scores may differ.** OpenAI says information varies by app and metric, and some proprietary scores may not transfer.
- **Missing is not zero.** An absent row means no recorded value, not a zero.
- **Check the rows.** Ask for the file rows and arithmetic behind any number. These tools describe recorded data; they are not medical advice.

## What should I know before sharing health data?

Each provider's policies apply once you connect or upload; see OpenAI's [Health privacy notice](https://openai.com/policies/health-privacy-policy/) and Anthropic's help article. Health.md's local folder export workflow reads authorized Apple Health data on your device and writes files to a folder you choose, with no Health.md server copy by default; if that folder syncs through another provider, that provider's rules apply. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it. See the [privacy policy](/privacy-policy.html#retention).

## FAQ

### Is it US-only?

OpenAI lists ChatGPT Health for eligible users in the US, and Anthropic says Claude's Health features are US only. File uploads aren't tied to that.

### Does Claude need a paid plan?

For the native Health features, yes: Anthropic says Pro, Max or Ultra.

### Can either assistant change my Apple Health data?

No. Both help articles say they cannot write to Apple Health.

### Which route lets me check exact values?

Files: Health.md CSV keeps one row per metric, so you can compare an answer to the source. Native connections don't state a way to see the rows.
