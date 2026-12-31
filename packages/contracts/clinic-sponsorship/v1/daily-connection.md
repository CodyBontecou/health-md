# Daily connection (clinic sponsorship v1, revision 3)

Status: the licensing service and clinic pages are live since 2026-12-29. The phone side is merged but
switched off in store builds (`CLINIC_ACCESS_ENABLED`), so only test builds can join a clinic yet. It extends
[the v1 contract](contract.md) without changing the grant format, the export policy or any
health-data wire format. The v1 contract still applies wherever this page is silent.

A clinic pays for its patients' Health.md access. The clinic **asks** each patient for some health
data; the patient **decides** what their phone sends, once a day, to the clinic's own server. The
clinic can ask for fresh data. Setup is a link or QR code, and the patient pays nothing.

Revision 3 (owner decisions, 2026-12-27) replaces revision 2's one fixed list of six data types per
clinic, before anything was released. Phones and services built for revision 2 are not compatible with
it: the policy envelope changed from `p1` to `p2`, so an older phone build fails closed.

## What changes from v1

| v1 | Now |
| --- | --- |
| The patient types an invitation code. | The clinic shares a link or QR code; typing the code still works. |
| The app redeems before the patient sees anything. | The app shows a preview (clinic name, what the clinic asks for) first. Declining creates no membership. |
| The patient picks metrics and a schedule in an export profile. | The clinic asks each patient for data types and a time ([request](#requests)). The patient approves or edits it, can send any other health data the app reads, and can change it at any time. |
| No clinic UI. | Clinic pages, served by the licensing service. Names and record IDs come from [the clinic's own server](#the-clinics-own-server), never through Health.md. |
| A clinic may invite before choosing anything. | A clinic must save its setup before it can create invitations (`409 policy_required`). |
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
| `200 {"clinicName", "endpointHost", "expiresAtMilliseconds", "policy", "request"?}` | The invitation can be redeemed. | What the clinic asks for |
| `403 {"error":"invitation_used"}` | Already redeemed. | Link already used |
| `403 {"error":"invitation_unavailable"}` | Unknown or expired. | Link expired |
| `403 {"error":"sponsorship_inactive"}` | The clinic is suspended or unpaid. | Link expired |

The preview creates no membership and records nothing about the caller. `endpointHost` is display-only (the endpoint that counts is the one in the signed grant). `policy` is the signed
policy below; in a preview it is display-only, because no grant exists yet to bind it to. `request` is
present when licensing holds this patient's [request](#requests); without it the phone reads the request
from the clinic's own server.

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
| `200 {"grant", "clinicName", "sponsorshipID", "policy", "request"?}` | v1 reply plus the signed policy, and the request when licensing holds it. | Verifies grant and policy, compares the policy with the preview (below), then records consent. |
| `409 {"error":"policy_changed", "policy"}` | The clinic saved a different policy after the preview. Nothing was created; the invitation is still unused (or, for a recovery, the membership is unchanged). `policy` is the current signed policy, display-only like a preview's. | Shows the review again with the new policy. Agreeing retries with its version. |

The check applies to a first redemption and to a recovery with the same proof alike, and runs
after every other check, so a `409` never reveals a policy to a caller who could not redeem.

Even with a matching version, the phone compares the redeemed policy's content with the one it
previewed: `api`, `refreshRequests` and the endpoint host. On any
difference it records no consent and shows the review again. Stored consent binds the policy
version and a digest of this content (see `policy-digest-fixtures.json`):

```
SHA-256 hex of UTF-8 {"api":"<base URL, or empty>","refreshRequests":bool}
```

Keys in this order (sorted), no whitespace, `/` not escaped. `returnURL` is not part of the digest.
What the patient chose to send is recorded next to that consent, not inside it: a changed request never
invalidates consent, and consent alone never sends a type the patient did not choose.

## Signed clinic policy

Redeem and refresh replies, and the preview, carry an optional `policy` field. Old clients
ignore unknown reply fields; the v1 grant is unchanged, so they keep working.

Envelope: `p2.<keyID>.<base64url(JSON)>.<base64url(P-256 raw signature)>`, signed by the same
build-pinned key as grants, over the first three components. Claims, all required except
`api` and `returnURL`, no others:

| Claim | Type | Rule |
| --- | --- | --- |
| `issuer` | string | Same issuer as grants. |
| `audience` | string | Exactly `healthmd-clinic-policy`. |
| `clinicID`, `destinationID` | string | Must equal the verified grant's values. |
| `policyVersion` | integer ≥ 1 | Must equal the verified grant's value. |
| `refreshRequests` | boolean | The clinic may ask for fresh data (the v1 doorbell). |
| `api` | string, optional | Base URL of [the clinic's own server](#the-clinics-own-server): an `https` URL under the endpoint rules, ending in `/`, at most 512 characters. An invalid value makes the whole policy invalid. |
| `returnURL` | string, optional | An `https` link back to the clinic (same rules as the endpoint: no user info, query or fragment; at most 512 characters). When present, the joined screen shows "Back to <clinic>" and opens it in the browser; when absent, "Done". An invalid value makes the whole policy invalid. |

The phone applies a policy only when its clinic, destination and version match the current
verified grant. A mismatch, a bad signature or an unknown claim means "no policy": the phone
keeps the last applied policy if it still matches, otherwise it pauses daily sending and says
the clinic must update its setup. It never falls back to a patient-built profile.

### Policy changes

The policy holds only what every patient of the clinic agrees to: the clinic's server and whether it may
ask for fresh data. Saving different content increments `policyVersion`; identical content keeps it. The
licensing database refuses any write that changes the stored policy without a higher version. Because
sharing consent binds clinic, destination, policy version, endpoint and the policy digest, every patient
is asked to agree again before the next send, and the clinic page says so before it saves. A change
between a patient's preview and their redeem is caught by `expectedPolicyVersion`.

What the clinic asks for is **not** in the policy. Changing the usual request affects new invitations
only; changing one patient's request affects that patient only. Neither pauses anyone.

## Requests

A request is what a clinic asks one patient for:

```json
{"revision": 2, "types": ["sleep_total", "heart_rate_avg", "steps"], "sendAt": "07:00"}
```

- `types`: 1 or more unique ids from [`data-types.json`](data-types.json), which
  `generate-data-types.mjs` builds from the shared metric registry: every type either app can export,
  except hospital records. Lab results are the one exception, sent [without identity](#lab-results). Each entry names its iPhone and Android metric, or `null` where that platform has none. Heart rate
  variability keeps its two platform identities (`hrv` is SDNN, `android.hrv_rmssd` is RMSSD), so a
  clinic that wants it from both kinds of phone asks for both.
- `sendAt`: suggested 24-hour time in the patient's local time.
- `revision`: starts at 1 and rises when the content changes. Whoever stores the request assigns it. A phone
  treats a request as new when its revision or content **differs** from the last one the patient answered.

**A request is not authority.** It is not signed, and it never makes a phone send, read or ask permission
for anything. Only the patient's choice does:

1. The patient sees the requested types, can turn any off, and can add any other type the app reads on
   that phone. Private groups (`"private": true`: mood, reproductive health, symptoms, lab results, medications, other)
   are shown apart, and nothing is added for the patient. A type the phone does not have, or does not
   know, is shown as not available and left out.
2. When a new request arrives, everything already approved keeps sending. The phone shows what is new; those
   types start only when the patient approves them. A type the clinic stops asking for stops sending, unless
   the patient added it themselves. A changed time applies only when the patient accepts it.
3. The patient can change types and time at any point, and can turn everything off.
4. At send time the phone sends exactly the types the patient has chosen, checked again below the UI, with the
   grant, consent and endpoint checks of v1. The choice binds the clinic and endpoint; another clinic starts
   from nothing.

After any answer or change the phone reports the **selection**, so the clinic knows what to expect:

```json
{"requestRevision": 2, "types": ["sleep_total", "steps", "weight"], "declined": ["heart_rate_avg"], "sendAt": "07:30", "platform": "ios"}
```

`types` is everything the patient sends and may be empty. `declined` is what the patient turned off among the
requested types; the two never overlap. `requestRevision` is the request the patient answered; while it is
below the current revision, requested types in neither list are waiting for approval. `platform` is `ios`
or `android`, so types that phone cannot have do not read as turned off. The clinic therefore sees which
requested types a patient turned off; the preview says so before the patient agrees. The report carries no
health data. If it fails, sending is unaffected and the phone reports again with the next send.

### Where a request is kept

| | The clinic runs its own server (`api` in the policy) | It does not |
| --- | --- | --- |
| Request and selection | On the clinic's server. Licensing never receives them. | In licensing, under the random reference, deleted when the connection ends. |
| Phone reads it | `GET <api>request` | `request` in preview, redeem and refresh replies |
| Phone reports the selection | `PUT <api>selection` | `POST /v1/sponsorship/selection` with exactly `{"refreshToken", "installationID", "selection"}`; `409 request_not_held` when licensing holds no request |
| Names, dates of birth, record IDs | On the clinic's server | Not shown anywhere |

If licensing holds a request for a patient (they joined before the clinic had a server), it stays there:
a `request` in a licensing reply always wins over `api`. If the request cannot be read, joining waits and
says so; a connected phone keeps sending what was approved.

## The clinic's own server

Optional. A small JSON API the clinic runs next to its upload endpoint, so names and requests never pass
through Health.md. [`example-clinic-server.mjs`](example-clinic-server.mjs) is a complete, tested example.
Routes are appended to `api`; bodies are JSON; replies are `200` with JSON, `401` for a wrong key.

| Route | Who, with which key | Purpose |
| --- | --- | --- |
| `GET patients` | The clinic page in staff's browser, clinic's own key | `{"patients": [{"reference", "name", "birthDate", "recordID", "request", "selection", "lastReceivedAt"}]}`; unknown values are `null` |
| `PUT patients/<reference>` | Same | Any of `name`, `birthDate` (`YYYY-MM-DD`), `recordID`, `request` (`{"types", "sendAt"}`; the server assigns `revision`), `requestKeyHash`, `uploadKeyHash`. Creates or updates the row; missing fields are kept. |
| `GET request` | The phone, request key | `{"request": {"revision", "types", "sendAt"}}` |
| `PUT selection` | The phone, request key | Stores the selection. |

- `reference` is the invitation's handle (`K7Q2-M4XP`). `lastReceivedAt` (ISO 8601) is when health data last
  arrived, which only the clinic's server knows.
- **Request key.** `base64url(SHA-256("healthmd-clinic-request-v1\n" + invitationCode))`, no padding. The page
  that creates the invitation sends only the key's SHA-256 (hex, over the ASCII key) as `requestKeyHash`; the phone derives the same key
  from its code and keeps it in secure storage with the grant. It reads one request and reports one
  selection, nothing else, and is not the upload credential. The server sets a `requestKeyHash` once per
  reference. Vectors: `request_keys` in `policy-digest-fixtures.json`.
- **Upload key.** [Which patient an upload is from](#which-patient-an-upload-is-from); its hash arrives here as `uploadKeyHash`, also set once.
- **Staff key.** The clinic's own bearer (32–128 of `A-Za-z0-9_-`), chosen and rotated by the clinic. The page sends it only to `api`, never to
  Health.md, and keeps it in the tab's `sessionStorage`.
- **CORS.** Allow the origin `https://clinics.healthmd.app`, the headers `Authorization` and `Content-Type`, and
  `GET` and `PUT`. Never `*`.
- Phones and browsers refuse redirects. No health data moves over this API.

## Which patient an upload is from

The health data itself names nobody. A phone that joined a clinic with a signed policy sends
`Authorization: Bearer <upload key>` on every request to the grant endpoint (daily sends, refreshes and
control messages):

```
uploadKey     = base64url(SHA-256("healthmd-clinic-upload-v1\n" + invitationCode))   no padding, 43 characters
uploadKeyHash = hex(SHA-256(uploadKey))                                              over the ASCII key
```

- The clinic stores only `uploadKeyHash`, next to the patient's reference. On an upload it hashes the bearer,
  finds the patient, and answers `401` for a key it does not know. Vectors: `upload_keys` in
  `policy-digest-fixtures.json`; `patientForUpload` in the example server.
- With `api`, the clinic page saves `uploadKeyHash` with the patient before it shows the link. Without it, the page
  shows the value once, next to the reference, for the clinic to store itself. A clinic's own app
  that creates invitations derives it from `invitationCode`.
- Health.md's licensing service never receives the key or its hash. It does create the invitation code, so it
  could derive the key at that moment; it stores only the code's hash and never logs the code.
- The key can only add data for one patient at one clinic. It reads nothing, and differs from the request key,
  so neither can stand in for the other. The clinic revokes it by deleting the hash; a new phone or a new invitation
  brings a new key, and the clinic sets it on that invitation's own reference.
- A token the clinic gave the patient, typed in Clinic access, is sent instead when there is one. A clinic without
  a signed policy (v1) gets only such a token, as before.
- The key is kept in the phone's secure record, sent only to the grant endpoint with consent on, never after a
  redirect, and deleted when the connection ends.

## The same day more than once

A clinic's server will receive some days more than once, and must treat that as normal. It happens when:

- the phone's connection is cut off after the server stored the data but before the phone saw the answer, so the
  phone sends that day again;
- a [refresh](#fresh-data-on-request) sends yesterday and today, and the next daily send covers the same day;
- a daily send [catches up on missed days](#what-the-phone-does), some of which had already arrived.

Each upload has one `exported_at`, and each entry in `records` has a `date` (the patient's calendar day). For each
patient (found by the [upload key](#which-patient-an-upload-is-from)) keep one record per `date`:

- Replace the whole stored record when the new upload's `exported_at` is later. Do not add its values to the old ones:
  daily totals such as steps would count twice.
- Ignore the record when its `exported_at` is earlier than the stored one. A held-up upload can arrive after its retry.
  Compare them as times, not as text. If they are equal, either copy will do.
- Keep the stored record when a later upload has no record for that day, or lists the day in `failed_date_details`.
- Answer `2xx` in all of these cases. Any other answer tells the phone that sending failed.

## Lab results

`clinical_lab_result_records` is a private type: off until the patient turns it on, and read only after the phone's
own medical-records permission (Apple's Health Records prompt; Health Connect's laboratory permission, no other
medical category). Lab records hold the patient's name, record numbers and clinicians, and an upload must
[name nobody](#which-patient-an-upload-is-from). So the raw record is **never** sent. The phone sends what it can read
out of it, as a message of its own on the upload endpoint, with the same key and checks as an upload:

```
X-HealthMd-Message: clinic-lab-results.v1

{"type":"healthmd.clinic_lab_results","version":1,"exported_at":"2026-12-30T12:00:00Z","source":"ios",
 "window":{"start":"2026-10-02","end":"2026-12-30"},"truncated":false,
 "results":[{"id":"XPCv7lto7pUPE8vmPS8SOt","status":"final","collected":"2026-12-20T08:30:00-05:00",
   "name":"LDL Cholesterol","loinc":"13457-7","value":131,"unit":"mg/dL","reference_range":{"low":0,"high":99},"flag":"H"}]}
```

- **Window.** Every daily send and refresh carries all results collected in the last 90 days, because a result often
  reaches the phone days after the test. One that arrives more than 90 days late is not sent.
- **Storing.** Keep one result per patient and `id`, the one with the latest `exported_at`. A result missing from a later
  message is not deleted: the phone can't tell "gone" from "no longer allowed to read". `entered-in-error` means the lab
  withdrew it: it has no value, so remove yours.
- **Values.** `value` (a number, with `comparator` such as `<` and `unit` when known) or `text` (a coded answer or a known
  word such as `negative`). `value_omitted` means the record holds something else, usually free text, which could name
  someone; look it up at the lab. `collected` is as the lab wrote it and may be only a date. `flag` is the lab's own.
- **Never sent:** names, record numbers, clinicians, the lab's name, notes, specimen details, or any text beyond the above.
  The `id` is a hash. A result is still health data and the clinic knows whose it is.
- Nothing is sent when there are no results. A failed message is not retried by itself: the next send carries the
  same window. Lab records never appear in the daily upload (`records`).

[`lab-results.mjs`](lab-results.mjs) is the reference, and both phones must match
[`lab-results-fixtures.json`](lab-results-fixtures.json) exactly. The phone neither interprets results nor compares them.

## What the phone does

1. A link or typed code opens the **preview**: the clinic name, what it asks for, the time, where data
   goes (the endpoint host, and the `api` host when it differs), that the clinic pays, and what the clinic
   learns: a random reference, whether the phone is connected or not checking in, and which types the
   patient sends or turned off. Health.md never learns their name.
2. The patient edits the choice, then **agrees**. Agreeing redeems (v2, unchanged) and, once grant and policy
   verify, records sharing consent and the choice, creates one managed clinic export profile (API endpoint = the
   grant endpoint, the chosen types, daily at the chosen time) and asks Health permission for those types only.
   At least one type is needed to join.
3. The patient changes types and time in the app at any time. The endpoint never changes.
4. Turning sharing off pauses the profile; turning it on asks for consent again.
   When the phone was off or offline at the daily time, its next daily send also carries the days missed since
   the last successful one, at most 30. It never reaches back before the day sharing was last turned on. If the
   grant ran out meanwhile (seven days), the schedule stays, the phone renews the grant in the background before
   that send, and nothing is sent until the renewal succeeds. Clinic servers should therefore expect up to 30
   days in the `records` of one upload.
5. A phone set up from a clinic link opens in a **focused** version of the same app: what is sent, when, and
   the clinic, without exports to other places. Someone who already used Health.md, or has their own access,
   keeps the full app with the clinic added.
6. If refresh is denied with `sponsorship_inactive` (the clinic removed the patient, stopped
   paying or was suspended), the phone stops sending at once and removes the managed profile.
   A sponsorship pays only for sending to the clinic: it never gives the patient paid access to
   their own exports, neither while it is active nor afterwards (owner decision 2026-12-27).
   For **14 days** counted from the moment the phone learned it ended, Clinic access shows a
   wording-only notice, "Your connection with <clinic> ends <date>". The notice unlocks
   nothing. The patient's own plan (free, or whatever they bought) applies throughout, their
   own purchases were never affected, and their local data always stays. The notice is
   phone-side only: no wire change, and nothing more is ever sent to the clinic during it.
7. When the patient disconnects, sending ends immediately and no notice period follows.

## Fresh data on request

When `refreshRequests` is true, the patient is offered one switch, "Allow refresh requests"
(off until they turn it on). On iPhone a ring shows a notification and sends only when tapped
(v1). On Android a ring sends in the background once the switch is on. Background sending
re-authorizes the grant and consent exactly like a tapped send, sends only the types the patient chose
for yesterday and today, and shows a "Sent to <clinic>" notification whose lock-screen version
says only "Health.md". With `refreshRequests` false the switch is hidden and the doorbell is
unregistered.

For the clinic's server, the switch arrives as a message on the upload endpoint, not as health data: tell it
apart by the header `X-HealthMd-Message: clinic-sync-doorbell.v1`, keep the key it carries as a secret, and
delete it on `revoke` ([message and ring format](contract.md#clinic-sync-requests-delegated-doorbell)). The example
server does this and rings with `askForFreshData`. A successful ring means the phone was asked, not that data was
sent. The data arrives as a normal upload: usually within seconds on Android, though the phone's push
connection can delay it by minutes, and on iPhone only after the patient taps. Do not ring again just
because nothing has arrived yet; each phone accepts at most 6 rings an hour.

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
| `POST /v1/admin/clinic` | Clinic id, name, endpoint, paid-through, policy, usual request, record link. |
| `POST /v1/admin/setup` | `{"policy", "usualRequest", "recordURL"?}`. Only a changed policy increments `policyVersion`. `recordURL` is an `https` link with `{recordID}` once, filled in by the browser. |
| `POST /v1/admin/request` | `{"reference", "request"}`: change what one invited or connected patient is asked for. `409 request_on_clinic_server` when the clinic's server holds it. |
| `POST /v1/admin/invitations` | v1 route with an optional `request` (default: the usual request; refused when the clinic has its own server); the reply adds `handle` and `link`. `409 policy_required` until the clinic has saved a policy. |
| `POST /v1/admin/invitations/list` | Open and expired invitations from the last 7 days, by handle. |
| `POST /v1/admin/memberships` | v1 route; rows add `handle`, `status`, `endedAtMilliseconds` (start of the UTC day), and `request` and `selection` when licensing holds them. |
| `POST /v1/admin/revoke` | v1 route, unchanged. |

A **handle** is a random 8-character reference (for example `K7Q2-M4XP`) shown to the clinic
when it creates an invitation. The clinic's own server stores it with the patient; without one, staff note
it in the patient's record. Licensing never stores a patient name or a clinic-chosen label.

**Clinics see no per-patient activity.** `status` is derived: `connected`, `not_checking_in` (no
refresh for more than three days), `left` or `removed`. Licensing stores only the start of the UTC
day of the last refresh, uses it for that status and never returns it; it is deleted with the
membership. `link` starts with the service's configured invitation base (default
`https://healthmd.app/c/`).

**Removal is idempotent.** Removing a patient who was already removed or already left keeps the
first end time, so the 30-day deletion of ended memberships is never pushed back.

**Clinic host.** The ingress routes by `Host`. The clinic host reaches only the pages, the
health checks and the admin routes above; every other host reaches only the patient routes.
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
- No cookies, so no CSRF; scripts come only from the host itself under a strict CSP. A signed-in clinic
  with its own server uses the page at `/clinic/c/<clinicID>/`, whose CSP adds that one server's origin to
  `connect-src` and nothing else. The address reveals only that origin, to someone who knows the random id.
- Health.md serves the page, so a compromised clinic host could read names in staff's browsers. Health.md's
  database, logs and backups never hold them.
- Someone with the clinic key can point `api` at another server. That raises the policy version, so phones stop
  until each patient agrees to the new host, and health data still goes only to the operator-set endpoint.
- One shared key per clinic means no per-person accountability. Personal accounts with MFA
  are a follow-up, not part of this revision.
