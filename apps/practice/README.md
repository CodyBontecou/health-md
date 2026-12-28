# Health.md Practice clinician portal

> **Synthetic foundation only. No production or real-PHI environment exists.**

This independent component is the future Health.md Practice clinical origin. It does not reuse the static marketing website or any existing analytics, attribution, or OAuth Worker. The current milestones provide a partial, production-disabled synthetic clinician portal, reusable accessible clinical components, deterministic fictional fixtures, and a typed, resettable in-memory clinical service behind one static same-origin operation endpoint. Component-state coverage is tracked in `docs/component-state-coverage.md`; it is representative automated evidence, not a claim that every route, transition, browser, or assistive-technology state is complete. The service remains a UI-development test double, not an authoritative backend.

## Status and blocked decisions

The portal follows draft protocol `1.0-draft.4` and draft common instructions `practice-bp-common/1.0-draft.1`. Founder and pilot-practice approval, exact clinical templates/windows/cadence, identity provider and MFA configuration, hosting/BAA/subprocessors, storage/retention, audit, notification, packet contracts, security review, hostname, and deployment ownership are **blocked and unapproved**. A green build and substantial synthetic automation are partial evidence only: qualification manifests are indexes, not proof, and no child TODO, epic, or decomposed parent completion is attested while those named dependencies and external gates remain open.

The checked-in Worker has no deployment route, public `workers.dev` hostname, persistence binding, credential, analytics binding, or deployment workflow. Its parser rejects every runtime mode except `synthetic`.

## Commands

Requires Node 24 and npm.

```bash
npm ci                 # reproducible install
npm run typecheck      # TypeScript boundary
npm test               # unit, component, jsdom integration, and automated axe tests
npm run check:synthetic       # scan governed source, tests, docs, scripts, config, workflows, build, and reviewed binaries
npm run check:scanner-canary  # prove seeded prohibited data is rejected
npm run check:security        # verify exact route/34-operation traceability inventory
npm run build                 # browser production bundle
npx playwright install chrome
npm run test:e2e              # Chromium against local Wrangler
npm run check:qualification   # prove synthetic gates are configured and production is disabled
npm run build:provenance      # ignored metadata-only provenance receipt
npm run dry-run               # package only; never deploy
npm start                     # build and serve synthetic mode at http://127.0.0.1:8787
```

A local smoke check:

```bash
curl -i http://127.0.0.1:8787/api/v1/meta
```

The response must report `"mode":"synthetic"`, use `Cache-Control: no-store`, and include the restrictive component security headers.

## Sales demo

`demo/` is a separate walkthrough for showing Practice to clinics: ask a patient for any of the 237 types of health data Health.md exports, answer on their phone, skip ahead, read the report. It runs entirely in the browser with made-up patients. It has no server, account, storage or network calls. Every page has its own address (`demo/routes.js`), which says which made-up patient or report it shows and how it is filtered, so it can be shared and refreshed (owner decision, 2026-12-28). What someone did, like sending a request, is kept as a list of steps in the tab's history entry and played back after a refresh. It is not in the address, and a note someone typed is in neither. "Start the demo over" clears it. It shares no code with the portal in `src/`, and isn't evidence for any qualification gate.

```bash
npm run demo                                  # http://127.0.0.1:8797
PRACTICE_DEMO_HOST=0.0.0.0 npm run demo       # also reachable from other devices on the network
```

It is public at `practice-demo.healthmd.app` (owner decision, 2026-12-27), as static files on Cloudflare. Search engines are told not to list it. Publish from a clean, pushed checkout, after the checks pass:

```bash
npx wrangler deploy --config demo-site/wrangler.toml
npx wrangler delete --config demo-site/wrangler.toml   # takes it offline
```

This exception covers `demo/` only. The portal still has no deployment, and `check:synthetic` rejects any code, storage, variable or secret in `demo-site/`.

The [pilot protocol](../../docs/product/practice/v1-pilot-protocol.md) covers blood pressure only. The demo goes beyond that on purpose (owner decision, 2026-12-27) and changes nothing in the protocol or the portal. Its other rules still apply: every entry listed, no thresholds, alerts or adherence labels, and no average for types that already are one level a day. Values are shown in US units, converted in `catalog.js`. `demo/catalog.js` holds the types: names, groups and phones come from the clinic pages' `data-types.json` (built from the shared metric registry, version 3; hospital records left out), units from the registry, and the example values are made up. Update it by hand when the registry changes. Asking, turning types off and private groups follow the clinic pages' request contract. `node scripts/demo-share-image.mjs` redraws the picture shown when the link is shared. Every page says it is a demo, and the first page says the product is in development. It carries the Health.md mark, its own privacy and contact pages, and links to healthmd.app for the terms and the full privacy policy. The privacy page promises no analytics or cookies, and that nothing typed is saved or sent: change it first if that ever changes. `check:synthetic` allows only links to healthmd.app, the two Health.md store pages, the page for booking a call (`cal.com/healthmd/practice`), and the support address. A report's spreadsheet has every entry in that report, with a column for each type and a row for each moment; the example spreadsheet has a week of all 237 types. The data table ("See the data as a table") shows the same columns and rows on screen, by type or day, in any order. `check:synthetic` scans `demo/` too. Browser test: `argent e2e run practice-sales-demo --platform chromium` from the repository root.

## Architecture

- TypeScript and React SPA compiled by a component-owned esbuild script.
- Fixed, identifier-free browser paths from `src/web/routes.ts`.
- Typed same-origin API contracts in `src/contracts/`; browser calls use relative paths only.
- Cloudflare Worker fetch boundary in `src/worker.ts`, with static assets routed through the Worker so headers apply consistently.
- Deterministic fictional development data in `src/synthetic/catalog.ts` and injected-factory domain behavior in `src/synthetic/service.ts`; tests inject deterministic values while the HTTP runtime uses Web Crypto randomness.
- Stable blocking validation codes for unresolved relative date, DST, cadence-anchor, and overnight/touching-window semantics; no browser date-library defaults.
- Draft synthetic retention receipts explicitly report `legalApproval: false`; only explicit acknowledgment changes the synthetic schedule, and fake audit records are health-value/token free.
- Invitation claim and acceptance use separate expiring one-time hashes with bounded, self-pruning per-secret abuse buckets. Claim canonicalizes the device IANA timezone, materializes fixed-date local midnights to half-open UTC bounds, and returns the exact acceptance instructions and review SHA-256; acceptance persists those immutable reviewed facts. The browser keeps the artifacts only in invitation-route memory and destroys them on navigation/pagehide/action/logout. QR and mobile deep-link rendering remain blocked pending an approved mobile contract.
- Canonical request representations record the common instruction version and either `none` or a clearly unapproved synthetic-draft practice variant reference. A synthetic-draft variant version includes the immutable template revision and a SHA-256 digest of the exact optional paragraphs plus common-instruction version, so distinct wording cannot reuse one identity; this is content binding, not clinical approval. Immutable Practice packet schema `practice.synthetic.packet/1.0-draft.2` excludes mutable workflow, availability, and reverse-supersession state; authorized render or download may establish `opened` but never acknowledgment or review.
- A cookie-authenticated `session_bootstrap` operation rotates CSRF after refresh without browser storage and supplies authoritative role/capabilities after MFA. Protected terminal-session handling clears client state fail-closed. Issue/renew commits and coalesced replays reauthorize after hashing, each preview intent owns a unique memory-only retry key, and renewal requires a newly entered non-overlapping period and remains pending until successor acceptance.
- No inline scripts, eval, raw HTML rendering API, remote asset, service worker, browser persistence, or runtime third-party request.

See `docs/architecture.md`, `docs/threat-model.md`, and the proposed repository ADR at `docs/architecture/adr-0003-practice-clinical-boundary.md`.

## Browser and qualification evidence

The default PR gate runs `scripts/ci/practice.sh`: unit/API security regressions, type checks, a production asset build, and synthetic/security checks. The browser/qualification pipeline is an explicit diagnostic, not a default PR gate.

Playwright runs installed Google Chrome with Chromium sandboxing enabled against the real local same-origin Wrangler runtime. Keep Chrome updated; its security updates are independent of the pinned Playwright package. CI must install Chrome and run as a non-root user with sandbox support. `npm run check:ci` builds once, then shares those assets across browser, qualification, runtime-smoke, and packaging checks. Standalone commands continue to build their own assets. The `:built` scripts are internal pipeline steps and require a successful build of the current source tree first. The suite observes workflow DOM, generic JSON download bytes, print media, rendered axe including color contrast, keyboard/focus behavior, reduced motion, forced colors where supported, narrow 400%-equivalent reflow, request paths/referrers, cookie flags, browser persistence surfaces, and console/page errors. Success creates no screenshot, video, or trace; ignored synthetic-only artifacts are retained only on failure.

The versioned evidence index is `qualification/v1/`. It classifies every fixed route and all 34 operations, maps the 13 portal child TODOs and parent requirements to direct commands/tests, records supported synthetic states, and explicitly keeps production disabled. `qualification/generated/provenance.json` is ignored because SHA/dirty/tool/build metadata changes per run.

Qualification targets the latest two stable releases of Chrome/Edge, Firefox, and Safari, but bundled-engine automation is not that manual claim. Actual screen-reader/manual AT, latest-two manual browser review, touch/physical mobile devices, native print/PDF review, external penetration testing, authoritative backend/recovery/purge, compliance/BAA, and pilot approvals remain pending. QR/deep-link remains blocked pending an approved mobile contract.

## Ownership

Practice application, security, privacy, and operations owners must jointly approve later production boundaries. Until named owners and external gates exist, this component is maintained as synthetic development infrastructure only under AGPL-3.0-only.
