# Apple Health MCP servers comparison claim verification

Verified: 2026-12-10 by Claude (agent), method: mixed (third-party pages fetched; Health.md claims traced to docs source). No server was installed or run, and no app was tested.

## Claims

- [x] the-momentum: XML exports, DuckDB, MIT, "has evolved into Open Wearables". Evidence: GitHub README fetched 2026-12-10. README states no platform or cost, so the table says "Not stated".
- [x] neiltron: needs Simple Health Export CSV output; export.xml "not currently supported"; Node.js 22+; MIT; stdio. Evidence: README fetched 2026-12-10.
- [x] davidmosiah: "Local-first", export.zip / folder / export.xml, "No live HealthKit access", Node.js 20+, MIT. Evidence: README fetched 2026-12-10.
- [x] PhilipAD: MetricBridge ("formerly Health Export AI"), `.health-cache.json` to iCloud Drive/folder/LAN, Node.js 18+, MIT. Evidence: README fetched 2026-12-10.
- [x] HealthyApps: via Health Auto Export app, Premium access, same Wi-Fi, Node 18+, MIT. Evidence: README fetched 2026-12-10.
- [x] Vaultbeat and Health MCP: Private Sync statements are the App Store listing's own words (fetched 2026-12-10); presented as listing claims, untested. Prices other than "in-app purchases"/"Free" are omitted deliberately.
- [x] Health.md bundled helper: 21 fixed tools, typed tools query encrypted local context and only an explicit refresh reads the foreground iPhone (mcp.md, 'released Mac typed tools'); portable `healthmd mcp serve` reads the paired iPhone per typed request and is an unqualified preview, macOS/Linux/Windows. Evidence: `docs-src/src/content/docs/mcp.md`, `release-status.md`, `guides/connect-agent.md`. Setup steps match connect-agent guide.
- [x] Native connections: ChatGPT (US eligible users) and Claude (beta, Pro/Max/Ultra, US) restate existing dated posts apple-health-to-chatgpt and analyze-apple-health-with-claude, checked 2026-12-08 against OpenAI and Anthropic help pages.
- [x] MCP definition quote from modelcontextprotocol.io/introduction, fetched 2026-12-10. HealthKit stores data on device: Apple HealthKit documentation (linked); "no first-party server" is phrased as "not that we found".
- [x] Privacy wording follows site rules: local folder workflow, Cloud pilot opt-in, single-owner, not generally available, MCP helper does not use it.
