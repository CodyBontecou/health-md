# Noise and headphone audio levels export claim verification

Verified: 2026-11-29 by Claude (agent), method: traced.

No device run or visual QA. Apple pages were fetched in this run; Health.md claims are traced to the repo.

## Claims

- [x] Hearing category, Environmental Sound Levels / Headphone Audio Levels / Noise Notifications, periodic measurement, 3-minute average notification, 80 dB wording, Loud label, Environmental Sound Measurements toggle in Watch app → Noise, Water Lock / mic-or-speaker suspension: https://support.apple.com/en-us/102315. The page gives no "Browse → Hearing" path; that path comes from the issue brief and is the standard Health navigation (unverified against Apple text). The page does not mention Low Power Mode, so none is claimed.
- [x] Headphone: "most accurate when using Apple or Beats headphones", other headphones estimated from iPhone volume, decibels, notifications on Summary screen: https://support.apple.com/guide/iphone/check-your-headphone-audio-levels-iph0596a9152/ios. The page has no 80 dB / 7-day or speaker wording, so none is claimed; speakers answer says only that the page doesn't say they are included.
- [x] Audiograms and PDF export of an audiogram: https://support.apple.com/guide/iphone/use-hearing-health-features-iph64ac7296f/ios.
- [x] HealthKit identifiers: Apple Developer docs linked; names match `metric-catalog.md` rows (headphone_audio, environmental_audio, environmental_sound_reduction, *_exposure_event, audiograms).
- [x] `environmental_sound_db` and `headphone_audio_db`, dB, daily average, roll-up average, baseline default: `docs-src/public/reference/generated/core/metric-catalog.md` lines 147-148.
- [x] Events, sound reduction and audiograms "Source archive only": same file, lines 149-152. Lossless Health Records is the Apple-only Data Detail level: `docs-src/src/content/docs/export.md`.
- [x] export.zip steps and record attributes (value, startDate, endDate, sourceName) follow Apple's export format as covered in `apple-health-xml-export`; Apple guide https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios.
- Dropped: AFRL accuracy study (PDF returned 403, findings not verifiable) and AirPods Pro hearing-protection claims (not found on fetched Apple pages).
- [x] Privacy wording follows the existing ledger-backed guides.
