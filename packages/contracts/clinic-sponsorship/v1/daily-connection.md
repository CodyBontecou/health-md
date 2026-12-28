# Daily connection (clinic sponsorship v1, revision 2)

Status: draft for owner review. Unpublished; nothing here is deployed. It extends
[the v1 contract](contract.md) without changing the grant format, the export policy or any
health-data wire format. The v1 contract still applies wherever this page is silent.

A clinic pays for its patients' Health.md access. Each patient's phone sends a fixed set of
data to the clinic's own server once a day, and the clinic can ask for fresh data. The
pilot clinic asked for three things: setup from a link or QR code, no payment by the
patient, and fresh data when their own app refreshes.

## What changes from v1

| v1 | Revision 2 |
| --- | --- |
| The patient types an invitation code. | The clinic shares a link or QR code; typing the code still works. |
| The app redeems before the patient sees anything. | The app shows a preview (clinic name and what is sent) first. Declining creates no membership. |
| The patient picks metrics and a schedule in an export profile. | The clinic's signed **policy** sets the data, the morning time and whether the patient may change them. |
| No clinic UI. | Clinic admins get a "Connected patients" page and a "Connection setup" page, served by the licensing service. |
| A clinic may invite before choosing anything. | A clinic must save a policy before it can create invitations (`409 policy_required`). |
| A clinic sync request sends only when the patient taps it (v1 "Clinic sync requests"). | **Android only:** with "Allow refresh requests" on, a request sends in the background without a tap (see [Fresh data on request](#fresh-data-on-request)). iPhone is unchanged. |

## Invitation links

```
https://healthmd.app/c/#<invitationCode>
healthmd://clinic/join?code=<invitationCode>
```

`invitationCode` is the unchanged v1 single-use code (`^[A-Za-z0-9_-]{32,128}$`, valid at most
one day). It goes in the **fragment** of the https link: browsers never send a fragment to a
server, so the code stays out of the website's request logs and analytics. The https form is an
iOS universal link (`/c/*` in `apple-app-site-association`) and an Android verified app link
(`assetlinks.json`, Play app signing key); apps read the code from the fragment. Both association
files are served without a redirect. Without the app, or when the link opens inside a browser,
`healthmd.app/c/` (no analytics, `no-referrer`, `no-store`) checks the code's shape in the browser
(a malformed or cut-off code shows "This link is incomplete or damaged") and offers "Open in
Health.md" and the stores:

- **Android:** `intent://clinic/join?code=<code>#Intent;scheme=healthmd;package=com.healthmd.android;end`.
  Pinned to the Health.md package, so no other app that claims the `healthmd` scheme receives the
  code; without the app, Chrome opens Google Play.
- **iPhone:** `healthmd://clinic/join?code=<code>`. A universal link to the same page would not
  leave the browser, so the custom scheme is the only hand-off.

**Remaining custom-scheme risk (iPhone, and typed codes shared outside the link):** iOS lets any
app register `healthmd://`; if a malicious app is installed and iOS picks it, it receives the
code. The code is single-use, expires within a day and grants nothing until redeemed with a
phone's own installation proof. A stolen code that is redeemed first shows the patient "Link
already used" and gives the clinic a connected handle that no patient of theirs joined; the clinic
removes it and sends a new link. The code never carries a name or health data.

Opening a link never redeems or shares by itself. A link only fills in the code and opens the
preview.

**Re-tapping a used link.** A phone that holds a stored enrollment for that same code (it agreed,
and the redeem reply may have been lost) skips the preview and goes straight to redeem with its
stored proof, which recovers the same membership for 24 hours (v1 recovery). It never shows "Link
already used" for its own code. Any other phone gets `invitation_used` from the preview.

## Preview

`POST /v2/invitations/preview` with exactly `{"invitationCode": "..."}`.

| Reply | Meaning | Phone shows |
| --- | --- | --- |
| `200 {"clinicName", "endpointHost", "expiresAtMilliseconds", "policy"}` | The invitation can be redeemed. | What the clinic gets |
| `403 {"error":"invitation_used"}` | Already redeemed. | Link already used |
| `403 {"error":"invitation_unavailable"}` | Unknown or expired. | Link expired |
| `403 {"error":"sponsorship_inactive"}` | The clinic is suspended or unpaid. | Link expired |

The preview creates no membership and records nothing about the caller. `endpointHost` is display-only (the endpoint that counts is the one in the signed grant). `policy` is the signed
policy below; in a preview it is display-only, because no grant exists yet to bind it to.

## Redeem

`POST /v2/invitations/redeem` is the v1 route with one optional field added:

```json
{"invitationCode": "...", "installationID": "...", "enrollmentSecret": "...", "expectedPolicyVersion": 3}
```

`expectedPolicyVersion` is the `policyVersion` of the signed policy the patient reviewed in the
preview. A revision-2 phone sends it whenever its preview carried a policy; phones built before
revision 2 omit it and redeem as before. It must be an integer ≥ 1, or the request is `400`.

| Reply | Meaning | Phone does |
| --- | --- | --- |
| `200 {"grant", "clinicName", "sponsorshipID", "policy"}` | v1 reply plus the signed policy. | Verifies grant and policy, compares the policy with the preview (below), then records consent. |
| `409 {"error":"policy_changed", "policy"}` | The clinic saved a different policy after the preview. Nothing was created; the invitation is still unused (or, for a recovery, the membership is unchanged). `policy` is the current signed policy, display-only like a preview's. | Shows the review again with the new policy. Agreeing retries with its version. |

The check applies to a first redemption and to a recovery with the same proof alike, and runs
after every other check, so a `409` never reveals a policy to a caller who could not redeem.

Even with a matching version, the phone compares the redeemed policy's content with the one it
previewed: `data`, `sendAt`, `patientMayChange`, `refreshRequests` and the endpoint host. On any
difference it records no consent and shows the review again. Stored consent binds the policy
version and a digest of this content (see `policy-digest-fixtures.json`):

```
SHA-256 hex of UTF-8 {"data":[ids sorted by code point],"patientMayChange":bool,"refreshRequests":bool,"sendAt":"HH:MM"}
```

Keys in this order (sorted), no whitespace. `locale` and `returnURL` are not part of the digest.

## Signed clinic policy

Redeem and refresh replies, and the preview, carry an optional `policy` field. Old clients
ignore unknown reply fields; the v1 grant is unchanged, so they keep working.

Envelope: `p1.<keyID>.<base64url(JSON)>.<base64url(P-256 raw signature)>`, signed by the same
build-pinned key as grants, over the first three components. Claims, all required except
`returnURL`, no others:

| Claim | Type | Rule |
| --- | --- | --- |
| `issuer` | string | Same issuer as grants. |
| `audience` | string | Exactly `healthmd-clinic-policy`. |
| `clinicID`, `destinationID` | string | Must equal the verified grant's values. |
| `policyVersion` | integer ≥ 1 | Must equal the verified grant's value. |
| `data` | array of strings | 1–6 unique items from the list below. |
| `sendAt` | `"HH:MM"` | 24-hour, the patient's local time. |
| `patientMayChange` | boolean | `true`: the patient may turn data types off and move the time. |
| `refreshRequests` | boolean | The clinic may ask for fresh data (the v1 doorbell). |
| `locale` | string | `en` or `pt-BR`: the language of the preview the clinic chose. The app UI follows the phone. |
| `returnURL` | string, optional | An `https` link back to the clinic (same rules as the endpoint: no user info, query or fragment; at most 512 characters). When present, the joined screen shows "Back to <clinic>" and opens it in the browser; when absent, "Done". An invalid value makes the whole policy invalid. |

The phone applies a policy only when its clinic, destination and version match the current
verified grant. A mismatch, a bad signature or an unknown claim means "no policy": the phone
keeps the last applied policy if it still matches, otherwise it pauses daily sending and says
the clinic must update its setup. It never falls back to a patient-built profile.

### Data types

| `data` item | Apple | Android |
| --- | --- | --- |
| `sleep` | Sleep analysis (stages, duration) | Sleep sessions |
| `heart_rate` | Heart rate, resting heart rate | Heart rate, resting heart rate |
| `heart_rate_variability` | HRV SDNN | HRV RMSSD (`android.hrv_rmssd`) |
| `steps` | Steps | Steps |
| `workouts` | Workouts | Exercise sessions |
| `body_mass` | Body mass | Weight |

HRV keeps distinct platform identities in exports (`platform_distinct`); the clinic receives
the field each platform has. Nothing else is read for the clinic, and the phone asks Health
permission only for these types.

### Policy changes

Saving a policy whose content differs in any way increments `policyVersion`; saving identical
content keeps it. The licensing database refuses any write that changes the stored policy
without a higher version, so no code path can change content under an old version. Because the
v1 sharing consent binds clinic, destination, policy version and endpoint (and, in revision 2,
the policy digest), every patient is asked to agree again before the next send. A change made
between a patient's preview and their redeem is caught by `expectedPolicyVersion`.

## What the phone does

1. A link or typed code opens the **preview**. The patient sees the clinic name, the data, the
   time, where it goes (the endpoint host), that the clinic pays, and what the clinic learns about
   them from Health.md: a random reference and whether their phone is connected or not checking
   in, never their name or when the phone checks in.
2. **Agree** redeems (v2, unchanged), then, once the grant and policy verify, records sharing
   consent, creates one managed clinic export profile (API endpoint = the grant endpoint, the
   policy's data, daily at `sendAt`) and asks Health permission for those types only.
3. The managed profile is read-only when `patientMayChange` is false. When it is true, the
   patient may turn types off (not add types) and change the time. The endpoint never changes.
4. Turning sharing off pauses the profile; turning it on asks for consent again.
5. If refresh is denied with `sponsorship_inactive` (the clinic removed the patient, stopped
   paying or was suspended), the phone stops sending at once and removes the managed profile.
   A sponsorship pays only for sending to the clinic: it never gives the patient paid access to
   their own exports, neither while it is active nor afterwards (owner decision 2026-12-27).
   For **14 days** counted from the moment the phone learned it ended, Clinic access shows a
   wording-only notice, "Your connection with <clinic> ends <date>". The notice unlocks
   nothing. The patient's own plan (free, or whatever they bought) applies throughout, their
   own purchases were never affected, and their local data always stays. The notice is
   phone-side only: no wire change, and nothing more is ever sent to the clinic during it.
6. When the patient disconnects, sending ends immediately and no notice period follows.

## Fresh data on request

When `refreshRequests` is true, the patient is offered one switch, "Allow refresh requests"
(off until they turn it on). On iPhone a ring shows a notification and sends only when tapped
(v1). On Android a ring sends in the background once the switch is on. Background sending
re-authorizes the grant and consent exactly like a tapped send, sends only the policy's data
for yesterday and today, and shows a "Sent to <clinic>" notification whose lock-screen version
says only "Health.md". With `refreshRequests` false the switch is hidden and the doorbell is
unregistered.

**This is an explicit revision-2 change to v1.** The v1 rule "a ring never uploads without that
tap; silent background execution is not part of v1" (contract.md, Clinic sync requests) no longer
holds on Android once revision 2 ships. The owner decided it on 2026-12-26 ("Android background
refresh"; "merge the two refresh switches into one", so the one switch both allows requests and
allows them to send in the background). It is recorded as capability
`account.clinic-background-refresh` (Android `planned`, Apple `unavailable`, because iOS does not
allow reading Health data while locked); iPhone keeps v1 tap-to-send.

## Clinic admin pages

Served by the licensing service on its own public host, `https://clinics.healthmd.app/`
(owner decision 2026-12-26), and for local use on the loopback admin listener. Clinics sign in
by typing the existing clinic-admin token (the "clinic key"). Like every licensing route the
admin routes are JSON `POST`s with that token as a bearer. A browser `Origin`, when present,
must equal the host the pages were served from (`https://clinics.healthmd.app`, or the
loopback admin listener's address); a request without `Origin` (a clinic's own app) is
accepted on the bearer alone. Admin routes:

| Route | Purpose |
| --- | --- |
| `POST /v1/admin/clinic` | Name, endpoint host, paid-through, places, current policy. |
| `POST /v1/admin/policy` | Replace the policy (increments `policyVersion`). |
| `POST /v1/admin/invitations` | v1 route; the reply now adds `handle` and `link`. `409 policy_required` until the clinic has saved a policy. |
| `POST /v1/admin/invitations/list` | Open and expired invitations from the last 7 days, by handle. |
| `POST /v1/admin/memberships` | v1 route; rows now add `handle`, `status` and `endedAtMilliseconds` (start of the UTC day). |
| `POST /v1/admin/revoke` | v1 route, unchanged. |

A **handle** is a random 8-character reference (for example `K7Q2-M4XP`) shown to the clinic
when it creates an invitation, so it can record which of its patients received it in its own
system. Licensing never stores a patient name or a clinic-chosen label.

**Clinics see no per-patient activity.** `status` is derived: `connected`, `not_checking_in` (no
refresh for more than three days), `left` or `removed`. Licensing stores only the start of the UTC
day of the last refresh, uses it for that status and never returns it; it is deleted with the
membership. `link` starts with the service's configured invitation base (default
`https://healthmd.app/c/`).

**Removal is idempotent.** Removing a patient who was already removed or already left keeps the
first end time, so the 30-day deletion of ended memberships is never pushed back.

**Clinic host.** The ingress routes by `Host`. The clinic host reaches only the pages, the
health checks and the six admin routes above; every other host reaches only the patient routes.
Operator routes are never public. Responses on the clinic host carry HSTS, `no-store` and
`frame-ancestors 'none'`.

Threat notes:

- The clinic key is a 256-bit random bearer, compared by hash; guessing is not practical.
  Repeated failures from one client network (an IPv4 address or an IPv6 /64; 10 in 15
  minutes) lock that network out with `429 sign_in_locked` for the rest of the window, on top
  of the per-minute request limits. A flood of new addresses cannot evict a lockout: when the
  bounded table is full of locked networks, new ones wait too. A lockout is audited without
  the key, clinic or address. Addresses behind one NAT share it.
- A suspended clinic's valid key gets `403 {"error":"clinic_suspended"}`; it is not counted as a
  failed sign-in, and the page says the access is suspended.
- The key stays in the tab's `sessionStorage` and is never put in a URL on the public host
  (a `#token=` link is honoured only on loopback, for local QA; elsewhere it is removed unread).
  The key field is masked text with `autocomplete="one-time-code"`, not a password field, so
  password managers don't save a key that staff share. Anyone holding the key can
  act as the clinic until the operator rotates it (`rotate-admin`).
- No cookies, so no CSRF; scripts come only from the host itself under a strict CSP, which
  limits what an injected script could reach.
- One shared key per clinic means no per-person accountability. Personal accounts with MFA
  are a follow-up, not part of this revision.
