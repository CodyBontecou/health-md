---
title: "Apple Health MCP servers compared: export file, live iPhone, or synced copy"
description: "Is there an MCP server for Apple Health? Yes, several. Compare them by where they get data: an export file, a live iPhone bridge, or a synced cloud copy."
lead: "Yes, several Apple Health MCP servers exist, and none comes from Apple. They differ most in where the data comes from, which decides freshness, setup and privacy."
date: "2026-12-10"
updated: "2026-12-17"
category: "Comparison"
platform: apple
related:
  - query-apple-health-with-claude-or-codex
  - best-apple-health-export-apps
  - healthmd-cli-direct-iphone-mcp
draft: false
verified: "2026-12-10"
verified_by: "Claude (agent)"
verified_method: mixed
tags:
  - apple-health
  - mcp
  - comparison
  - claude
  - codex
---

**Yes, there are several Apple Health MCP servers, and none of them comes from Apple.** HealthKit data is stored on the iPhone, so every server does one of three things: it reads a file exported from the phone, it talks to an app running on the phone, or it reads a copy synced to a vendor's cloud. The three kinds are [export-file servers](#section-which-servers-read-an-export-file), [live iPhone bridges](#section-which-servers-talk-to-a-live-iphone) and [synced-copy services](#section-which-options-read-a-synced-cloud-copy).

Disclosure: Health.md makes one of the options below. We read each project's own README or App Store listing on **December 10, 2026**, and describe other products only in their own words. This is a documentation comparison, not a hands-on test. MCP, per [modelcontextprotocol.io](https://modelcontextprotocol.io/introduction), is "an open-source standard for connecting AI applications to external systems." Apple documents that [HealthKit](https://developer.apple.com/documentation/healthkit) stores data on the device.

## Which Apple Health MCP servers exist, and where do they get data?

| Option | Data source | Freshness | What runs where | Platforms | Cost model | Open source? |
| --- | --- | --- | --- | --- | --- | --- |
| [the-momentum/apple-health-mcp-server](https://github.com/the-momentum/apple-health-mcp-server) | Apple Health XML export, queried with DuckDB | As of your last export | Python project with Docker files | Not stated in README | Not stated | Yes, MIT |
| [neiltron/apple-health-mcp](https://github.com/neiltron/apple-health-mcp) | CSV from the Simple Health Export CSV iPhone app | As of your last export | `npx`, Node.js 22+, stdio | Not stated | Not stated | Yes, MIT |
| [davidmosiah/apple-health-mcp](https://github.com/davidmosiah/apple-health-mcp) | `export.zip`, unzipped folder or `export.xml` | As of your last export | Node.js 20+ via `npx` | Not stated | Not stated | Yes, MIT |
| [PhilipAD/health-export-mcp](https://github.com/PhilipAD/health-export-mcp) | `.health-cache.json` written by the MetricBridge iOS app | As of the app's last write | Node.js 18+ | Not stated | See listing | Yes, MIT |
| [HealthyApps/health-auto-export-mcp-server](https://github.com/HealthyApps/health-auto-export-mcp-server) | The Health Auto Export iOS app | Read through the app on your phone | Node.js 18+ on the computer; app on the phone | Not stated | README: app needs Premium | Yes, MIT |
| Health.md for Mac (bundled `healthmd-mcp`) | A local encrypted context on the Mac, refreshed from the connected iPhone on request | As of the last refresh; an explicit refresh reads the foreground iPhone | Signed helper in the Mac app; Health.md on iPhone | iPhone and Mac | See [App Store listing](https://apps.apple.com/us/app/health-md/id6757763969) | See [docs](/docs/mcp/) |
| Health.md portable `healthmd mcp serve` (**unqualified preview**) | Direct, paired iPhone | Read from the iPhone on every request | Standalone binary | macOS, Linux, Windows | See [docs](/docs/cli-direct/) | See [docs](/docs/release-status/) |
| Vaultbeat (App Store) | Encrypted copy synced from the phone, per its listing | Per listing | iPhone app plus a computer-side connector | iPhone; see listing | Listing shows in-app purchases | See listing |
| [Health MCP: Private Sync](https://healthmcp.cc) (App Store) | Encrypted copy synced to the cloud, per its listing | Per listing | iPhone app; remote MCP address, or a local stdio connector (Node.js 22+) that decrypts on your computer | iPhone, iOS 18+ | Listing shows Free | Yes, MIT ([repo](https://github.com/iddogino/HealthMCP)) |

Last checked December 10, 2026. "Not stated" means the README we read did not say; check the project before relying on it.

## Which servers read an export file?

These read a file that you create on the phone and move to the computer, so they are only as fresh as your last export. Setup is simple and they can work offline.

- **the-momentum/apple-health-mcp-server** "Import[s], parse[s], and analyze[s] Apple Health XML exports" and queries them with DuckDB; its README also lists Elasticsearch and ClickHouse options. It states: "This project has evolved into Open Wearables." MIT licensed.
- **neiltron/apple-health-mcp** needs "an Apple Health CSV export created with Simple Health Export CSV", and its README says "The native Apple Health export.xml format is not currently supported." It runs locally over stdio, needs Node.js 22 or newer, and is MIT licensed.
- **davidmosiah/apple-health-mcp** calls itself a "Local-first MCP server" and accepts `export.zip`, an unzipped `apple_health_export/` folder or a raw `export.xml`. Its README says "No live HealthKit access." Needs Node.js 20 or newer; MIT.
- **PhilipAD/health-export-mcp** reads a compact `.health-cache.json` that the companion iOS app **MetricBridge** (its README says "formerly Health Export AI") writes to iCloud Drive, a local folder or your LAN. Node.js 18 or newer; MIT.

## Which servers talk to a live iPhone?

These get data from an app on the phone without a manual export, so you can have today's numbers without re-exporting. Some ask the phone on every request; others query a local copy that they refresh from the phone on request. The phone has to be reachable.

- **HealthyApps/health-auto-export-mcp-server** provides "Apple Health data via the Health Auto Export app for iOS." Its README says the app must be installed "with Premium access" and that "Your computer and mobile device must be on the same Wi-Fi network." Node.js 18 or newer; MIT.
- **Health.md for Mac** ships a signed `healthmd-mcp` helper. It queries an encrypted local context on the Mac; an explicit refresh reads the connected, foreground iPhone and replaces that scope. It has 21 fixed tools per the [MCP reference](/docs/mcp/).
- **Health.md portable MCP.** `healthmd mcp serve` runs on macOS, Linux and Windows and pairs directly to an iPhone, which it reads on every typed request. It is an **unqualified preview**: no CLI and mobile pair is qualified for stable 1.0, as the [MCP reference](/docs/mcp/) and [release status](/docs/release-status/) say. The Mac helper and the preview are separate and do not share credentials or data.

## Which options read a synced cloud copy?

- **Vaultbeat.** Its App Store listing says data is "end-to-end encrypted on your iPhone, decrypted only on hardware you control," that "We store ciphertext, nothing else," and that you can "Plug your health into any MCP-capable agent." The listing mentions in-app purchases and says pairing your first AI server starts a three-day trial. See the [listing](https://apps.apple.com/us/app/vaultbeat-apple-health-mcp/id6759241985).
- **Health MCP: Private Sync.** Its listing says it "syncs an encrypted copy of your Apple Health data to the cloud" and that values are "encrypted on your iPhone before upload." You add its remote MCP address to a compatible agent and approve a pairing code in the iPhone app. The listing shows it as Free and requiring iOS 18.0 or later. See the [listing](https://apps.apple.com/us/app/health-mcp-private-sync/id6809625249). The project is open source under MIT: the iPhone app, the relay and the desktop connector are in one [public repo](https://github.com/iddogino/HealthMCP). Besides the remote address, there is a local stdio connector (Node.js 22+) that downloads the encrypted files and decrypts them on your own computer with a key you hold; setup is at [healthmcp.cc/connect](https://healthmcp.cc/connect), and what the relay stores is at [healthmcp.cc/privacy](https://healthmcp.cc/privacy).

These are the listings' claims, plus what the Health MCP repo shows (checked 2026-12-17); we did not test either app.

## Do you need MCP at all?

Not always. ChatGPT and Claude have native Apple Health connections on iPhone, with plan and region limits:

- ChatGPT: OpenAI's [Health in ChatGPT](https://help.openai.com/en/articles/20001036-health-in-chatgpt) article lists eligible users in the US. See [Connect Apple Health to ChatGPT](/blog/apple-health-to-chatgpt/).
- Claude: Anthropic's [Use Claude with iOS apps](https://support.claude.com/en/articles/11869619-use-claude-with-ios-apps) describes Health features as beta on Pro, Max or Ultra plans in the US. See [Apple Health and Claude](/blog/analyze-apple-health-with-claude/).

If one of those covers you and you only want to chat on your phone, you can stop here.

## How do you choose?

- You already have an `export.zip` and want SQL over years of history: an export-file server.
- You want today's numbers without re-exporting: a phone-backed server, such as Health.md for Mac (refresh on request) or Health Auto Export's bridge.
- You only want to chat on your phone: the native ChatGPT or Claude connection; no MCP needed.
- You use Android and Health Connect: Health.md's typed MCP tools need an iPhone. Health Connect is a separate path; see [Health Connect export](/health-connect-export/).

<div class="cta-row">
<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone and Mac</a>
<a class="button secondary" href="/docs/guides/connect-agent/">Connect an agent walkthrough</a>
</div>

## What should you check with export-file servers?

- **Export freshness.** Apple's [export from the Health app](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) is a manual snapshot. Re-export before asking about this week.
- **Parse cost.** A multi-year `export.xml` is large; see [Apple Health XML export](/blog/apple-health-xml-export/).
- **Shape changes.** The XML structure can differ by record type; for example, [workout distance moved to WorkoutStatistics](/blog/apple-health-export-xml-workout-distance/).
- **Duplicates.** iPhone and Apple Watch can both record the same activity, so check how a server handles overlapping records before trusting totals.

## What should you check with live-bridge servers?

- **The phone app must be open.** Health.md must be in the foreground on the iPhone when a refresh (Mac helper) or a request (portable preview) reads it.
- **Network.** Same Wi-Fi, or Manual IP or Tailscale for the portable preview.
- **Tools exposed.** List the tools your build exposes; counts differ between releases.
- **Approval prompts.** Keep export tools on prompt. The [Codex config](/docs/mcp/) uses `approval_mode = "prompt"` for export tools.

## How do you set up Health.md's MCP helper?

The full walkthrough is [Connect an agent in 10 minutes](/docs/guides/connect-agent/); the reference is [Apple Health MCP server for Claude and Codex](/docs/mcp/). In short:

1. Install Health.md on your Mac and iPhone from the App Store and open both.
2. In Health.md for Mac, open **CLI** and copy the signed helper path.
3. Add that path to your MCP host's config (Codex, Claude Desktop or Claude Code).
4. Call `healthmd_doctor` before any query to confirm readiness.

For a bounded first question, see [Query Apple Health with Claude or Codex](/blog/query-apple-health-with-claude-or-codex/) and the [standalone CLI guide](/blog/healthmd-cli-direct-iphone-mcp/).

<div class="cta-row">
<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone and Mac</a>
<a class="button secondary" href="/docs/guides/connect-agent/">Connect an agent walkthrough</a>
</div>

## Does a local MCP server keep your data private?

A local transport does not make a remote model local. Results you pass to a hosted model follow that provider's rules, so review it before returning health values. Health.md's local folder export workflow writes files to a folder you choose. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it. See the [privacy policy](/privacy-policy.html#cloud). For other options, read each project's own statements linked above.

Want the native ChatGPT and Claude connections too? See [every way to give ChatGPT or Claude your Apple Health data](/blog/connect-apple-health-to-chatgpt-or-claude/).

## FAQ

### Does Apple make an official Apple Health MCP server?

Not that we found. We know of no first-party server, and HealthKit data is stored on the device, so third-party servers read an export, an app on the phone or a synced copy.

### Can Claude Code read Apple Health directly?

Not by itself. Claude Code can use an MCP server such as the ones above; the native Health access Anthropic documents is in the Claude iPhone app.

### Does any MCP server work with Health Connect?

None in this comparison reads Health Connect. Health.md's typed MCP tools need an iPhone; Android exports are a separate path.

### Do I need a Mac?

Not for every option: the export-file servers and the standalone preview run on a computer you choose, and Health.md's bundled helper needs Health.md for Mac. See also [Apple Health data for AI](/health-data-for-ai/) and [best Apple Health export apps](/blog/best-apple-health-export-apps/).
