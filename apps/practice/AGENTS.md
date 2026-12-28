# Health.md Practice Agent Instructions

## Clinical boundary

Everything served after authentication, including identity and request metadata, is inside the clinical/PHI boundary. This component is independent from [the website](../website/), [Apple Workers](../apple/worker/), and every other existing Worker. Never import from, proxy through, or share stores with those components.

The checked-in runtime is **synthetic only**. Use fictional aliases and generated values. Never add real names, dates of birth, MRNs, readings, credentials, tenant URLs, access tokens, screenshots, or production configuration. `PRACTICE_RUNTIME_MODE` accepts only `synthetic`; do not add a production value without an approved architecture, compliance, security, BAA, and release-gate change.

The one public part is the fictional sales demo in `demo/`, hosted as static files through `demo-site/wrangler.toml`. It shows every type of health data Health.md exports, beyond the pilot's blood pressure (owner decision, 2026-12-27); that does not widen the portal's own scope. Never give it a backend, storage, analytics, forms that send, or anything from `src/`. Its one app screenshot (`demo/brand/clinician-report.webp`) is the Health.md clinician report settings on a simulator: no person, no readings. Replace it only with another simulator capture that shows none.

## Product invariants

Practice v1 exchanges immutable documents. It does not provide monitoring, alerts, diagnosis, recommendations, messaging, emergency response, a clinician-response SLA, inferred acknowledgment/review, or measurement-value editing. Keep `opened`, explicit `acknowledged`, and explicit `reviewed` distinct.

Do not add third-party analytics, session replay, remote fonts, public object URLs, remote clinical assets, unrestricted HTML/Markdown, PHI in URLs, wildcard CORS, or cacheable clinical responses. Client API calls are relative and same-origin. Resource selection must not add IDs to paths or query strings. The sales demo in `demo/` is the one exception: its addresses name made-up patients (owner decision, 2026-12-28). Never carry that into the portal.

The referenced product protocol `1.0-draft.4` and common instructions `practice-bp-common/1.0-draft.1` are unapproved drafts. Do not present them or any practice-specific clinical value as accepted.

## Component workflow

This is an independent Node 24/npm component with its own lockfile and generated output.

```bash
npm ci
npm run check
npx playwright install chromium
npm run test:e2e
npm run check:qualification
npm start
npm run dry-run
```

The default PR regression command is `bash scripts/ci/practice.sh` from the repository root. It installs this component's lockfile, type-checks, runs its unit/API security tests, builds production assets, and checks the synthetic/security boundaries. No real-browser or production-readiness qualification is claimed. `npm run check:ci` remains an explicit diagnostic command with Chromium and the full qualification/smoke pipeline.

`npm start` builds and starts the local synthetic Worker on `127.0.0.1:8787`. Generated build output (`dist`) and local Wrangler state (`.wrangler`) are never committed; these directories are created by component commands and are not navigation targets. CI builds once and passes the current assets through its `:built` steps. Run `npm run check:ci` as the complete pipeline; invoke standalone commands when a fresh build is needed. CI qualifies a build but never deploys it.

Before finishing, run type checking, unit tests, the source/build/fixture scanner and canary, security/qualification verifiers, production build, real local-Wrangler browser projects where available, smoke, Wrangler dry-run, `npm audit --audit-level=moderate`, and `git diff --check`. Preserve strict no-store/security headers and the fail-closed runtime guard. Generated browser failure artifacts and provenance under the component's `qualification/generated` directory are synthetic-only and ignored; these outputs need not exist in a fresh checkout.
