# Export Apple Health data to JSON claim verification

Verified: 2026-12-12 by isobot (agent), method: mixed. No device run; app steps traced through docs and generated references.

## Claims

- [x] Apple's export is `export.zip` containing `export.xml`, no JSON option: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios; consistent with the existing ledger for apple-health-xml-export.
- [x] HealthKit is the on-device store; quantity vs category sample types: https://developer.apple.com/documentation/healthkit. No other Apple API claims.
- [x] One JSON file per day; Data Detail levels Summary / Detailed Time-Series / Lossless Health Records: `docs-src/src/content/docs/format.md` and `export.md`. Setup steps (Connect Apple Health, Files folder, Formats, Export now > Yesterday, Preview, widen range): `docs-src/src/content/docs/iphone-first-export.md`. First export free; later need trial/subscription/Lifetime: same doc and paywall.md.
- [x] JSON excerpts are copied line for line from `docs-src/public/reference/generated/core/summary-day.json` (schema, schema_version 8, date, time_context, unit_system, activity.steps 12500, heart.restingHeartRate 58, first heartRateSamples entry) and `lossless-day.json` (object_type_identifier, original_uuid, payload type/unit/value, record_kind). `units` mapping steps->steps, resting_heart_rate->bpm checked in summary-day.json. No invented fields.
- [x] UTC machine timestamps, calendar_timezone, missing metric not exported as zero, summary vs canonical archive: `docs-src/src/content/docs/reference/daily-records.md` (Time context, Omission and null rules).
- [x] Python sketch executed with `python3 -I` on a fictional export.xml (internal DTD, a Record with MetadataEntry, a heart-rate Record, a sleep category Record, a Workout): emitted 3 valid JSON lines with metadata preserved; also run by `test/blog-xml-json-recipe.test.mjs` against the exact published fence. iterparse: https://docs.python.org/3/library/xml.etree.elementtree.html#xml.etree.ElementTree.iterparse. XML date format with offset taken from Apple's export format as shown in the fictional file; duplicate sources, size and offset warnings are cautions, not measured claims.
- [x] Scheduling limits (iOS target not guarantee, locked phone) follow the existing automatically-export-apple-health-data post.
- [x] Android: Health.md Android writes JSON/CSV/Markdown from Health Connect, no Lossless archive, fields differ, 30-day default window: `health-connect-export/index.html` and https://developer.android.com/health-and-fitness/health-connect/read-data. "No built-in JSON export" is stated for Health Connect generally from absence in the read-data docs; kept as plain wording about the platform export. Google Play URL matches that page.
- [x] API Endpoint POSTs a JSON envelope to a user URL: `docs-src/src/content/docs/export.md` and the apple-health-api post. Not duplicated here.
- [x] Privacy wording: folder export on own devices; Health.md Cloud pilot separate, opt-in, single-owner, not generally available. No competitor features are described.
- [x] Inbound links added to apple-health-api, apple-health-xml-export, apple-health-to-python, best-apple-health-export-apps and the build-blog.mjs Apple Health export cluster. No protected page edited.
