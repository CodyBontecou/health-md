# Connect Garmin to Apple Health claim verification

Verified: 2026-12-12 by Claude (agent), method: traced. No Garmin account, device or iPhone flow was run.

Garmin's FAQ https://support.garmin.com/en-US/?faq=lK5FPB9iPF5PXFkIpFlFPA returned HTTP 403 to direct fetch and headless browser. Its points were read through a web-search summary of that page, not the page itself, so only those points are stated; checked 2026-12-12.

## Claims

- [x] Foreground requirement, one-way sharing (no pull from Apple Health/Apple Watch), profile picture → Connect with Apple Health, sync after device sync, rings only from Apple Watch data: Garmin FAQ above (via search summary). Menu labels hedged as varying.
- [x] Source priority: Apple, https://support.apple.com/guide/iphone/iph5ede58c3d/ios; also in the Garmin FAQ summary. Garmin's step-count FAQ is named only by title, not linked; no claim beyond its title.
- [x] Heart rate (all-day shared; timed activities only high and low; "Chart Unavailable" in Activity app) per Garmin's FAQ text surfaced by search (en-IN version of the same FAQ id). Two-week history window per the brief and Garmin's FAQ as quoted in search results; the page itself was not opened. The data-type list was added after a second search. Body Battery/Training Readiness stay Garmin-only unless seen in Apple Health (hedged; secondary-source suggestion, not a fact claim).
- [x] Health app Show All Data source check and iPhone Settings → Health → Data Access & Devices path: reader verification steps; matches existing guide /blog/export-garmin-connect-data/.
- [x] Health.md steps and limits (read access, folder, one known day; exports all sources; no Garmin file/API): trace to the Garmin export guide ledger and /docs/iphone-first-export/.
- [x] Android 14+ Health Connect: https://support.garmin.com/en-US/?faq=JToBEy0jfe6pIygark2Ui5 per existing ledger.
- [x] Privacy follows site wording: local folder, no account/server copy by default; Cloud pilot separate, opt-in, single-owner, not generally available.
- [x] Rings claim stated as "per Garmin's FAQ".

- [x] 2026-12-12 second search of Garmin's FAQ text: data-type list (Active Energy … Workouts), GPS track not written, two-week history, one-way, foreground, source priority, rings, and menu path More → Settings → Connect Apps → Apple Health → Connect with Apple Health. Still read via search, not by opening the page (HTTP 403).
