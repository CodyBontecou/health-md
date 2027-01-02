# Clinic access: store privacy answers

**The owner approved declaring health data in both stores on 2026-12-29. Nothing here has been entered in App Store
Connect or Play Console; do that with the release that turns clinic access on.**

Enter these answers, and publish the matching privacy policy, before the first store build with
`CLINIC_ACCESS_ENABLED` on. `scripts/ci/check_clinic_privacy_notes.py` checks only the policy's notes, not these answers.

## What leaves the phone

| Data | Goes to | Kept by us |
| --- | --- | --- |
| Health data types the patient chose | The clinic's own server, directly | Never received |
| Lab results from the last 90 days, only if the patient turns them on: test, date, status, result, unit, reference range, flag. No name, record number, clinician or lab name | The clinic's own server, directly | Never received |
| Random installation ID and membership reference; clinic, join and end dates; last check-in day | Clinic service (Fly.io, US) | Until 30 days after the membership ends, or 90 days after the clinic stops paying; backups 7 days |
| Data types and send time the clinic asked for and the patient chose, only when the clinic doesn't keep them itself | Clinic service | Removed when the membership ends; backups 7 days |
| Push token, only if the patient allows requests for fresh data | Wake service (Cloudflare), then Apple or Google | Until turned off or disconnected |

## App Store privacy label

All entries: linked to the user, not used for tracking, purpose **App Functionality**.

| Type | Today's label | Answer |
| --- | --- | --- |
| Health & Fitness › Health (includes lab results) | Not listed | Add |
| Health & Fitness › Fitness | Not listed | Add |
| Identifiers › User ID, Device ID | Listed for App Functionality | No change |
| Usage Data › Other Usage Data (join and check-in dates) | Listed as not linked, Analytics | Add, linked |

Apple defines collection as data that the developer or its third-party partners can access. It doesn't say whether
a clinic counts as a partner. Declaring is the cautious reading: the clinic is our customer, and our service can hold the
health data types a patient chose. Apple's optional-disclosure exception doesn't fit, because sends repeat daily.

`apps/apple/HealthMd/PrivacyInfo.xcprivacy` lists the same types.

## Google Play Data safety

All entries: purpose **App functionality**, optional (joining a clinic is the user's choice), not processed ephemerally.

| Type | Today's listing | Collected | Shared |
| --- | --- | --- | --- |
| Health and fitness › Health info (includes lab results) | Not listed | Yes | Yes, with the clinic |
| Health and fitness › Fitness info | Not listed | Yes | Yes, with the clinic |
| Device or other IDs (installation ID, push token) | Analytics, Advertising or marketing | Yes, add App functionality | No |
| Personal info › User IDs (membership reference) | Not listed | Yes | Yes, the clinic sees the reference |
| App activity › Other actions (join and check-in dates, choices) | Not listed | Yes | Yes, with the clinic |

- Google counts data the app sends off the device as collected, whoever receives it.
- Google exempts a transfer from "shared" when the app disclosed it prominently and the user consented. The clinic review
  screen may qualify, but that hasn't been checked against Google's User Data policy, so this draft declares it as shared.
- Encrypted in transit: yes, unchanged.
- Deletion: today's answer is that data can't be deleted. Before changing it, confirm that it holds for everything the app
  collects, not only clinic memberships.
- Re-check the Health apps declaration, which covers why the app reads Health Connect data. It must name both uses of
  lab results: the Clinician Report, which ships before clinic access, and clinic sends.

Sources: [Apple App Privacy Details](https://developer.apple.com/app-store/app-privacy-details/),
[Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469), and both public
listings, read 2026-12-29.
