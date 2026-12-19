# Give ChatGPT or Claude Apple Health data: claim verification

Verified: 2026-12-14 by Claude (agent), method: traced. Documentation comparison; no route was run, no authenticated ChatGPT/Claude session, no device. Gemini is left out: no Google primary source was checked.

## Claims

- [x] ChatGPT Health: eligible, logged-in Free, Go, Plus, Pro users in the US; Health > Accounts > Add account > Apple Health; iPhone required. Source (fetched 2026-12-14): https://help.openai.com/en/articles/20001036-health-in-chatgpt
- [x] Disconnect via Health > Accounts > ••• > Manage > Disconnect; synced data deleted within 30 days; conversation history stays until chats are deleted. Same source.
- [x] Not used to train foundation models or target ads; model improvement settings govern conversations; cannot write to Apple Health/Health Connect; some proprietary scores may not transfer; Health Connect requires an Android device. Same source.
- [x] Claude: beta, Pro/Max/Ultra, US only; ask a health question, iOS Health permissions screen; Settings > Health > Data Access & Devices > Claude; read but not write. Source (fetched 2026-12-14): https://support.claude.com/en/articles/11869619-use-claude-with-ios-apps. The article doesn't mention Health Connect (stated as such, no claim about Claude on Android).
- [x] Apple export: Health > Summary > profile photo/initials > Export All Health Data, XML format. Source (fetched 2026-12-14): https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios. Apple's regional limits: not stated in the section read, table says "not stated". The `export.zip` name and "large, needs converting" are traced to our existing apple-health-xml-export post, not Apple's page.
- [x] Health.md: CSV/JSON/Markdown, one file per day, synthetic sample, folder export, no Health.md server copy by default; Cloud pilot opt-in, single-owner, not generally available. Evidence: existing posts apple-health-to-chatgpt and analyze-apple-health-with-claude, docs-src docs iphone-first-export/format, privacy-policy.html#retention. Health.md does not import Apple's XML: apple-health-xml-export.
- [x] MCP: several servers, none from Apple (phrased "none comes from Apple" as in apple-health-mcp-servers, checked 2026-12-10); Mac helper and CLI preview (unqualified for stable 1.0) per /docs/mcp/ and release-status. Third-party servers are not ranked.
- [x] OpenAI Health privacy notice is linked only as a pointer; no claim rests on it. Health.md is disclosed as the publisher's app.
- [x] Google Play link com.healthmd.android reused from best-health-connect-export-apps; App Store URL reused from existing posts.
