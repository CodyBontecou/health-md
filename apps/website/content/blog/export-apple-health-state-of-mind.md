---
title: "How to export Apple Health State of Mind (mood and emotion logs)"
description: "Export Apple Health State of Mind logs with emotion labels and associations to Markdown, CSV or JSON. See what each entry contains and what to search for in Apple's own export."
lead: "State of Mind is the mood and emotion log in the Health app. Here is what an entry contains, how to check whether Apple's built-in export has it, and how to export it with labels and associations using Health.md."
date: "2026-11-30"
updated: "2026-11-30"
category: "Workflow guide"
platform: apple
related:
  - export-apple-health-data-to-obsidian
  - export-apple-health-sleep-data
  - apple-health-xml-export
draft: false
verified: "2026-11-30"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - state-of-mind
  - mood
  - export
---

**Short answer:** State of Mind lives in the Health app under Mental Wellbeing (and in the Mindfulness app on Apple Watch). Apple's *Export All Health Data* produces an `export.zip` containing `export.xml`; you can check it yourself by searching for `StateOfMind` (steps below), and some people report their mood logs missing from it. To get the log as a file with its emotion labels and associations, enable the Mindfulness metrics in Health.md on your iPhone and export to Markdown, CSV or JSON.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## Where to log and view State of Mind

- **iPhone:** open Health, then **Browse** (or Search) > **Mental Wellbeing** > **State of Mind**. Apple's steps are in [Log your state of mind in Health on iPhone](https://support.apple.com/guide/iphone/log-your-state-of-mind-iph6a6decb13/ios).
- **Apple Watch:** open the Mindfulness app and tap **State of Mind**. See [Log your state of mind on Apple Watch](https://support.apple.com/guide/watch/log-your-state-of-mind-apd7de0f5610/watchos).

Apple describes the feature as iOS 18 and watchOS 11 and later; Health.md reads State of Mind only on iOS 18 or later.

## What a State of Mind entry contains

An entry maps to Apple's [HKStateOfMind](https://developer.apple.com/documentation/healthkit/hkstateofmind) type in HealthKit. The parts that matter for an export:

- **Kind:** a *daily mood* ("how you've felt overall today") or a *momentary emotion* ("how you feel right now").
- **Valence:** a number from -1 (very unpleasant) to 1 (very pleasant), set with the slider or Digital Crown.
- **Labels:** the words you tap, such as Anxious, Calm or Grateful.
- **Associations:** what had the biggest impact, such as Work or Family.
- **Time:** when the entry starts and ends.

A score alone loses most of the context, which is why the labels and associations are worth exporting.

## Does Apple's "Export All Health Data" include it?

I could not run Apple's export on a device with State of Mind entries for this guide, so this page does not claim a result for any iOS version. Apple Community members [report that logged emotions and moods are missing from the export](https://discussions.apple.com/thread/255896268); treat that as a user report, not a tested fact.

Check your own export in a minute:

1. In Health, tap your profile picture, then **Export All Health Data**. Apple's steps: [Share your health data](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios).
2. Unzip a copy and open `export.xml` (see [how to open export.zip](/blog/apple-health-xml-export/)).
3. Search for `StateOfMind`, then for `HKStateOfMind`. Both missing means that export, on your iOS version, did not include the entries.

Whatever you find, a fresh export from the iPhone is the simpler route to a mood file.

## Export State of Mind with Health.md

1. **Grant permissions.** When Health.md asks for Health access, allow the Mindfulness data, including State of Mind. You can review it later in Apple's [Health permissions guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios).
2. **Select the metrics.** Go to **Export > Health Metrics > Mindfulness**. The State of Mind metrics are **Mood Entries**, **Daily Mood**, **Average Mood Valence** and **Momentary Emotions**; all are on by default, and each can be switched off. **Mindful Minutes** and **Mindful Sessions** sit in the same category and export alongside.
3. **Pick a format and a folder**, preview one day with entries, then export. For setup, see [your first iPhone export](/docs/iphone-first-export/).

The excerpts below come from Health.md's synthetic reference fixture (March 15, 2026), not from a personal log.

### Markdown

```markdown
## Mindfulness

- **Mindful Minutes:** 18 min
- **Sessions:** 3

- **Average Mood:** 56% (Neutral)
- **Daily Mood Entries:** 1 (82% average)
- **Momentary Emotions:** 1
- **State of Mind Entries:** 3
- **Emotions/Moods:** Calm, Content, Neutral, Worried
- **Associated With:** Family, Work

### Mood Entries

- **08:00** (Daily Mood): 82% — Content, Calm
- **14:00** (Momentary Emotion): 37% — Worried
- **19:00** (Unknown): 50% — Neutral
```

The **Mood Entries** list appears when the day has five or fewer entries and the summary is on. Busy days keep the counts, labels and associations without the list. An entry whose kind Health.md doesn't recognise is labelled `Unknown`.

### CSV

```csv
2026-03-15,Mindfulness,Average Mood Valence,0.13,scale(-1 to 1)
2026-03-15,Mindfulness,Average Mood Percent,56,percent
2026-03-15,Mindfulness,Daily Mood Count,1,count
2026-03-15,Mindfulness,Daily Mood Percent,82,percent
2026-03-15,Mindfulness,Momentary Emotion Count,1,count
2026-03-15,Mindfulness,State of Mind Entries,3,count
2026-03-15,State of Mind,Daily Mood at 08:00,0.65,valence,
2026-03-15,State of Mind,Daily Mood Labels at 08:00,"Content, Calm",labels,
2026-03-15,State of Mind,Daily Mood Associations at 08:00,Family,associations,
2026-03-15,State of Mind,Momentary Emotion at 14:00,-0.25,valence,
2026-03-15,State of Mind,Momentary Emotion Labels at 14:00,Worried,labels,
2026-03-15,State of Mind,Momentary Emotion Associations at 14:00,Work,associations,
```

Filter `Category = State of Mind` for per-entry rows, or `Category = Mindfulness` for the daily summary rows.

### JSON

Each day has a `mindfulness` object with `averageValence`, `averageValencePercent`, `dailyMoodCount`, `momentaryEmotionCount`, `stateOfMindCount`, `emotionLabels` and `associations`, plus a `stateOfMindEntries` array:

```json
{
  "kind" : "Momentary Emotion",
  "displayTime" : "14:00",
  "timestamp" : "2026-03-15T14:00:00.000000000Z",
  "endDate" : "2026-03-15T14:00:30.000000000Z",
  "valence" : -0.25,
  "valencePercent" : 37,
  "valenceDescription" : "Unpleasant",
  "labels" : ["Worried"],
  "associations" : ["Work"]
}
```

Entries may also carry source and device details when HealthKit provides them.

## Use it as a mood journal in Obsidian

With the Markdown or Bases-ready frontmatter format, the day's file gets properties in the YAML header. In the reference fixture they look like this, next to sleep and HRV:

```yaml
average_mood_percent: 56
average_mood_valence: 0.13
daily_mood_percent: 82
hrv_ms: 42.0
mood_associations: [family, work]
mood_entries: 3
mood_labels: [calm, content, neutral, worried]
sleep_total_hours: 7.75
```

Obsidian can list these as properties, so you can sort a table of daily notes by `average_mood_percent` and read it beside `sleep_total_hours` and `hrv_ms`. A day with no entries has no mood properties; a missing value is not a zero. For the vault setup, see [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/). Related exports: [sleep](/blog/export-apple-health-sleep-data/) and [HRV](/blog/export-apple-health-hrv/). To ask questions about the files with an AI assistant, see [analyze Apple Health with Claude](/blog/analyze-apple-health-with-claude/).

## Where the files go

Health.md writes exports to the folder you choose on your device, using the local folder export workflow; this workflow does not create a Health.md server copy. A separate, opt-in, single-owner Health.md Cloud pilot exists for intentionally uploaded API exports. It has no public signup, is not generally available, and is not part of the folder export. If you sync that folder with iCloud or another provider, that provider holds those copies.

## FAQ

### Can I export only moods?

Yes. Metric selection is per metric, so in **Mindfulness** keep the State of Mind metrics on and turn off Mindful Minutes and Mindful Sessions, and leave other categories unselected.

### Does Apple Watch logging show up?

Entries you log in the Mindfulness app on Apple Watch are saved to Health, and Health.md reads State of Mind from Health. Once they've synced to your iPhone they are available to export. JSON includes device details when HealthKit provides them.

### Are past entries included?

Health.md reads the dates you select, so choose a date range that covers the days you logged. Each day is read separately.

### What does mood % mean?

It is valence mapped onto 0-100: `(valence + 1) / 2 × 100`, with the decimal dropped. A valence of -1 is 0%, 0 is 50% and 1 is 100%. The daily average is the mean valence of that day's entries, converted the same way. The words follow valence bands: Very Unpleasant below -0.6, Unpleasant to -0.2, Neutral to 0.2, Pleasant to 0.6, then Very Pleasant.

### Why is my Mood Entries list missing?

In Markdown it appears only for days with five or fewer entries and with the summary on. If you switched off the **Mood Entries** metric, the entry count, labels and associations are dropped too, while Daily Mood, Momentary Emotions and Average Mood Valence keep their own rows.

## Export your State of Mind log

[Download Health.md on the App Store](https://apps.apple.com/us/app/health-md/id6757763969) to export your State of Mind log, with emotion labels and associations, to Markdown, CSV or JSON in a folder you control.
