---
title: "Apple Health and Claude: connect it on iPhone, or use files and MCP"
description: "Claude's iPhone app can read Apple Health on Pro, Max or Ultra in the US (beta). On the free plan, outside the US, or on desktop, use Health.md files or local MCP."
lead: "In the Claude iPhone app, ask a health question and allow the data types on the iOS Health screen. If that isn't available to you, export files with Health.md or connect a local MCP helper."
date: "2026-09-26T12:00:00.000Z"
updated: "2026-12-08"
category: "Workflow guide"
related:
  - apple-health-to-chatgpt
  - query-apple-health-with-claude-or-codex
  - apple-health-to-excel
draft: false
verified: "2026-12-08"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - healthmd
  - apple-health
  - claude
  - ai
---

**To connect Apple Health to Claude, open the Claude iPhone app and ask a question that needs your health data. Claude shows the standard iOS Health permissions screen; choose the data types you want to share and allow them.** Anthropic says Health features are in beta, need a Pro, Max or Ultra plan, and are available in the US only. You can change access later in iPhone **Settings → Health → Data Access & Devices → Claude**. Source: Anthropic's [Use Claude with iOS apps](https://support.claude.com/en/articles/11869619-use-claude-with-ios-apps), checked December 8, 2026.

If you qualify, that native connection is the easiest route. If you don't (free plan, outside the US, Claude on a computer, or you want a file you keep and can check), see [when the native connection doesn't fit](#section-when-the-native-connection-doesn-t-fit-you) for the Health.md file and MCP routes. For ChatGPT, see [Connect Apple Health to ChatGPT](/blog/apple-health-to-chatgpt/). Comparing both? See [every way to give ChatGPT or Claude your Apple Health data](/blog/connect-apple-health-to-chatgpt-or-claude/).

## What can Claude read from Apple Health?

Anthropic's article lists these categories. Some data types require an Apple Watch or compatible device.

| Category | Data types listed |
| --- | --- |
| Activity | Steps, distance, flights climbed, calories, exercise minutes, move and stand hours |
| Workouts | Type, duration, distance, heart rate, calories burned |
| Vitals | Heart rate, resting heart rate, HRV, blood pressure, respiratory rate, blood oxygen |
| Body measurements | Weight, height, BMI, body fat percentage |
| Sleep | Total sleep, sleep stages, time in bed, sleep efficiency |
| Nutrition | Calories, macronutrients, water, and micronutrients if tracked |

Per the same article, Claude can read health data but cannot write or modify entries in Apple Health. Claude doesn't save health information to memory by default; if you turn on **Include sensitive topics in memory**, it may remember health-related context from your conversations. The article doesn't state a minimum iOS version for Health; it only says some features vary by iOS version.

## When the native connection doesn't fit you

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

Get Health.md for iPhone to export the days and metrics you choose as CSV, JSON or Markdown. Health.md offers weekly or yearly subscriptions, with a **7-day free trial** for eligible subscribers, or a one-time Lifetime purchase. Manual iPhone export does not require a Mac.

| Your situation | What Anthropic's article says | Route |
| --- | --- | --- |
| You're on the free plan | Health features require Pro, Max or Ultra | [Route A: upload files](#section-route-a-upload-health-md-files-to-claude) |
| You're outside the US | Health features are US only | Route A, or [Route B](#section-route-b-local-mcp-for-claude-desktop-and-claude-code) |
| You use Claude on a Mac, the web, the desktop app or Claude Code | The article covers only the iOS app; it doesn't document Health access on desktop. That isn't a claim that it's impossible. | Route A, or Route B for Claude Desktop and Claude Code |
| You're on Android | The article doesn't mention Health Connect. For Android files, see [Health Connect export](/health-connect-export/). | Route A with Health Connect files |
| You want a file you keep, can re-check, or can use in other tools | Not covered | Route A: [CSV](/apple-health-to-csv/) or JSON files |
| You want exact dates, units and coverage you can verify | Not covered | Route A: compare Claude's answer with the source rows |

If you'd rather upload Apple's own archive, see [Apple Health XML export](/blog/apple-health-xml-export/).

## Route A: upload Health.md files to Claude

Export selected Apple Health data with Health.md on your iPhone, attach the CSV or JSON to a Claude conversation, and check the source rows before asking for trends. No terminal is needed. Start with a synthetic sample, then a small range of selected metrics if you choose to share your own records. This is a manual snapshot; later phone exports require another upload.

## Route B: local MCP for Claude Desktop and Claude Code

Instead of uploading snapshots, you can connect Claude Desktop or Claude Code to a local MCP server that queries your iPhone's Health data.

- **Mac helper:** the signed `healthmd-mcp` helper bundled with Health.md for Mac. Follow [Connect an agent](/docs/guides/connect-agent/).
- **Standalone CLI and MCP preview:** runs on macOS, Linux or Windows with an open, compatible iPhone. It is a preview (alpha); no CLI/mobile pair is yet qualified for stable 1.0. See [Query Apple Health with Claude or Codex](/blog/query-apple-health-with-claude-or-codex/) and the [MCP reference](/docs/mcp/).

Returned values still follow the agent's storage and model-provider settings; local transport does not make a cloud model's handling local.

## What about third-party cloud bridges?

Some apps sync Apple Health to their own server and offer a Claude connector. That route uploads your health data to that vendor, so review its policies before using it.

## Before uploading: decide what to share

For the **local folder export** used in this file-upload workflow, Health.md builds the files on your device, with no Health.md server copy by default. A synced folder follows its provider's rules. The AI provider receives the files you upload and handles them under its own policies and terms.

Review Anthropic's current [consumer model-training policy](https://privacy.claude.com/en/articles/10023580-is-my-data-used-for-model-training) and [data-retention information](https://privacy.claude.com/en/articles/10023548-how-long-do-you-store-my-data) before uploading. Consumer settings, safety review, feedback, and commercial account terms can affect how conversations are used or retained. A dedicated Project organizes files; it does not make an upload local or guarantee immediate deletion from every system.

This guide does not use the separate opt-in, single-owner Health.md Cloud pilot. That pilot retains only API exports intentionally uploaded to it, has no public signup and no automatic device sync, and is not generally available. See the [Health.md privacy policy](/privacy-policy.html#retention) for that destination's boundaries.


## Step 1: Export only the data you want to explore

1. Install Health.md on the iPhone with your Apple Health data and authorize the categories you want to read.
2. Choose **CSV** or **JSON**, **Summary**, and a known one-day range. Select Steps or Sleep for the first check. Preview the output before saving it to a writable folder in Files.
3. Keep the original file so you can compare Claude's result with it. For setup, follow [your first iPhone export](/docs/iphone-first-export/). Once one day checks out, try a short range such as a week.

You get one file per day. CSV uses the header `Date,Category,Metric,Value,Unit,Timestamp`. The `Value` column is mixed-type: metadata, capture status, times, booleans, identifiers, and quoted JSON can appear alongside measurements. Ask Claude to filter `Category`, `Metric`, and `Unit` before converting numbers. Some daily summary rows omit the final Timestamp field; a CSV reader should leave that cell empty and preserve quoted commas and newlines.

JSON is a nested daily object with top-level `date`, `schema`, and `schema_version` fields and sections such as `activity`, `heart`, and `sleep` when those have data. It has fields and arrays, not CSV columns. Ask Claude to inspect the fields actually present, including `units` and `time_context`, and keep missing values separate from zero.

For this daily-summary exercise, do not mix daily totals with weekly/monthly rollups or detailed samples. Check overlapping re-exports before uploading two files for the same date. Lossless Health Records adds an Apple-only canonical archive; it is not needed for this first summary workflow. See the [format reference](/docs/format/) for the differences.

## Step 2: Attach a sample to a Claude chat

Use the [synthetic daily CSV](/docs/reference/generated/core/summary-day.csv) or [synthetic daily JSON](/docs/reference/generated/core/summary-day.json) first. Both contain fictional values generated by the exporter, not someone's health records. Save one file to the device where you use Claude.

1. Open a new Claude conversation.
2. Use the **+** button beside the chat box, choose **Add files or photos**, and select the file. You can also drag a file into the chat window.
3. Confirm the intended filename is attached before sending the inspection prompt below.

Anthropic lists CSV and JSON as supported document types in its [file-upload guide](https://support.claude.com/en/articles/8241126-upload-files-to-claude). File, context, and plan limits can change; use a small batch and check that guide if an upload is rejected. A month of daily exports is many files, so do not assume an entire date range fits in one chat upload.

If you prefer to keep a reusable file collection, create a Project and add the exports to its knowledge/files area. Review its visibility and sharing settings before adding personal records. Anthropic documents [Projects](https://support.claude.com/en/articles/9517075-what-are-projects) and [project file management](https://support.claude.com/en/articles/9519177-how-can-i-create-and-manage-projects); interfaces can differ during its current Projects rollout. Uploading to one chat and adding project knowledge are distinct ways to provide files.

For ChatGPT in this file-upload workflow, start a conversation and attach the export. That shares a snapshot; it does not configure the local CLI/MCP connection linked below.

## Step 3: Check the source before asking for trends

Start with this prompt for CSV:

```text
Inspect only the files I attached for this analysis. First list the filenames,
export dates, schema metadata, and units you can actually read. Tell me if any
file could not be read completely. Do not guess missing fields or dates.

Use a CSV-aware parser. Preserve quoted commas/newlines and allow a missing
final Timestamp field. Value is mixed-type: do not convert every row to a number.

For steps, select exactly Category=Activity, Metric=Steps, Unit=count.
For sleep, select exactly Category=Sleep, Metric=Total Duration, Unit=seconds.
Keep metadata, stage rows, samples, and rollups out of these daily totals.

Show a table of Date, Metric, original Value, Unit, and source filename.
Flag duplicate date/metric totals and conversion errors before aggregating.
Do not treat an absent row as zero. Show your calculation for sleep hours.
```

For JSON, replace the CSV-parsing instructions with: “Inspect the nested daily schema and use the actual fields present, with their units and time context. Show each value's JSON field path and source filename. Keep missing fields separate from zero.” Keep the duplicate, coverage, and calculation checks.

The synthetic CSV's **2026-03-15** summary has **12500 steps** and **27900.0 seconds** of sleep, or **7.75 hours**. Check those values against the file. These are expected source values, not a promise that Claude will calculate or extract them correctly. One sample day cannot establish a weekly trend.

If the output disagrees, stop at that row: ask which file and field produced the answer, inspect the original, and resolve the discrepancy before using any aggregate.

## Step 4: Ask a bounded question with evidence

Once the source check passes, upload the intended daily files and ask a question with explicit dates, units, and coverage requirements. For example:

```text
For the calendar range I specify, group the daily step totals by weeks starting
Monday. Show the sum, average over recorded numeric days, count of recorded days,
and which dates have no step row. Identify partial weeks. List each source file
and the daily values used. Do not fill missing days with zero or add duplicates.
If you cannot read every file, say what is missing before calculating.
```

Replace “the calendar range I specify” with your actual start and end dates. You can ask the same question for daily sleep duration, converting seconds to hours. Daily sleep summaries use a local noon-to-noon journal window, so a Monday night belongs to Monday even if bedtime is after midnight. The [sleep-date guide](/docs/sleep-date-attribution/#sleep-journal-window) explains the boundary. See the [sleep export guide](/blog/export-apple-health-sleep-data/) for date selection and stage details.

A useful answer separates the exported facts, the arithmetic, and uncertainty. Check totals against the daily source rows; ask for the calculation steps or generated code when available. A chart alone is not verification. For an independent spreadsheet check, use [Apple Health to Excel](/blog/apple-health-to-excel/) or [Apple Health to Google Sheets](/blog/apple-health-to-google-sheets/).

Keep this descriptive: recorded duration, counts, dates, and gaps. AI output can be wrong and does not establish a diagnosis, cause, or treatment recommendation. A small or incomplete dataset should remain visibly incomplete.

## Add new dates without counting them twice

New exports do not update a previously uploaded file. Add the intended new files, identify the full date range again, and ask Claude to list the files used. If you re-exported a day, remove or explicitly exclude the superseded copy before recomputing. Never add the old and new daily totals together.

When finished, review files, project access, conversations, and derived reports under the provider's current controls. Removing a project file does not guarantee that text already quoted in a conversation or a downloaded report disappears with it. Consult the retention policy linked above for deletion rules and exceptions.

## Troubleshooting and local-query alternative

- **Upload rejected:** check the current file/context limits and try one small CSV or JSON sample first.
- **A metric is missing:** inspect the exported date, selected metrics, source records, and authorization before asking Claude to infer a value. See [export troubleshooting](/docs/troubleshooting/).
- **Numbers or coverage look wrong:** request source rows, units, filenames, duplicate checks, and an explicit recorded-day count. Do not accept a missing row as a measured zero.
- **You want to query the phone instead of uploading snapshots:** the separate [local CLI/MCP workflow](/blog/query-apple-health-with-claude-or-codex/) supports scoped queries against a paired iPhone. Returned values still follow the agent's storage and model-provider settings; local transport does not make a cloud model's handling local.

For the broader choice between files and agent access, see [Use Apple Health with Claude, ChatGPT and Codex](/health-data-for-ai/). For the exported columns and examples, see [Apple Health to CSV](/apple-health-to-csv/).

## Claude and Apple Health FAQ

### Can Claude access Apple Health?

Yes, in the Claude iPhone app. Anthropic says the Health features are in beta, need a Pro, Max or Ultra plan, and are US only. Claude requests access to specific data categories when needed, and you choose the data types on the iOS Health permissions screen.

### Why don't I see the Apple Health option in Claude?

Anthropic's article ties Health features to the plan (Pro, Max or Ultra), the region (US only) and beta status, and notes that some features vary by iOS version. It doesn't list other causes or a minimum iOS version. Claude requests access when you ask a question that needs health data, so ask one in the iPhone app rather than looking for a settings toggle. If you don't qualify, use Route A or Route B above.

### Does Claude Health work on the free plan or outside the US?

Anthropic's article says the Health features require a Pro, Max or Ultra plan and are available in the US only. For the free plan or other regions, use [Health.md files](#section-route-a-upload-health-md-files-to-claude); Anthropic documents file uploads in its [upload guide](https://support.claude.com/en/articles/8241126-upload-files-to-claude).

### Can Claude on Mac or the web read Apple Health?

Anthropic's article covers only the iOS app and doesn't document Apple Health access on desktop or web. That isn't a statement that it can't. What is documented here: upload exported files (Route A), or connect Claude Desktop or Claude Code to a local MCP helper (Route B).

### How do I stop Claude reading my health data?

Open iPhone **Settings → Health → Data Access & Devices → Claude** and turn off the data types. Anthropic's article gives this path. Conversations that already include health information stay under Anthropic's [retention rules](https://privacy.claude.com/en/articles/10023548-how-long-do-you-store-my-data) until you delete them.
