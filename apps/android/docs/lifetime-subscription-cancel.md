# Lifetime owners and renewing subscriptions (Android)

Google Play does not cancel a subscription when someone buys the one-time Lifetime product, so a person can own both and keep being charged. The app handles this on the device:

- A paywall dialog warns before Lifetime is bought while a subscription renews.
- After a Lifetime purchase or restore with a renewing subscription, `LifetimeCancelHost` opens Play's subscription page for the app.
- At launch, a one-time dismissible notice offers "Cancel subscription".
- Settings keeps showing the renewing subscription with Manage/Cancel; Lifetime owners are never offered a subscription.

Rules live in `LifetimeCancelPolicy` (`SubscriptionStatus.kt`). The debug/e2e preview value `yearly_lifetime` seeds the state for `.argent/e2e/android-lifetime-cancel-prompt.yaml`.

## Automatic server-side cancel (Android)

Owner decision: when a person who has a renewing Play subscription buys (or restores) Lifetime, the app asks the server to stop the subscription, and keeps the in-app prompt as the fallback. iOS and macOS cannot do this: Apple has no API to cancel a user's subscription, so they keep the prompt.

Flow (`BillingRepositoryImpl.cancelSubscriptionForLifetimeIfNeeded`, `PlaySubscriptionCancelApi`):

1. A Lifetime purchase or restore marks `LifetimeCancelPending`. A purchase callback only names the new product, so the repository requests a full snapshot, which shows Lifetime beside the still-renewing subscription.
2. With both owned and the subscription renewing, the app POSTs `https://myself.md/api/health-md/play-subscription/cancel` with `{"purchaseToken": <subscription>, "lifetimePurchaseToken": <lifetime>}`. Tokens are never logged. A plain launch, with no purchase or restore this session, never sends a token.
3. `{"cancelled":true}` with HTTP 200 is success: the subscription shows as no longer renewing (the paid period stays) and no prompt is shown. Anything else (network, non-200, redirect, other body) is a failure: `LifetimeAutoCancel.FAILED`, the existing prompt opens Play's subscription page, and the call is retried at most hourly.
4. While the call is in flight (`IN_PROGRESS`) no prompt is shown.

### Server contract (not in this repository)

The Play Developer API credentials live with the myself.md service, which already answers `api/health-md/play-subscription` for the renewal date. It needs a matching `.../cancel` endpoint:

- Verify the Lifetime token with `purchases.products.get` (purchased, not refunded, this package and the Lifetime product) before touching the subscription. This is what stops a bare subscription token from being cancelled by anyone who has it.
- Verify the subscription token with `purchases.subscriptionsv2.get` (active, auto-renewing, Health.md product), then call `purchases.subscriptionsv2.cancel`, not `revoke`: renewal stops and the paid period stays. Check the request body (`cancellationContext.cancellationType`) against the current API reference.
- Answer `{"cancelled":true}` only after the cancel call succeeded.

Until that endpoint is deployed, every call fails and the app behaves exactly as the prompt-only version. The endpoint has not been built or tested here.

### Trade-offs

- A purchase token now leaves the device on a Lifetime purchase or restore, which the app previously did only to read the renewal date while Settings was open. The token is sent over HTTPS to the service the app already uses for that, and only after the person bought Lifetime.
- The cancel is the owner's decision, not the person's click. Cancel (not revoke) limits it to stopping future charges, and the Lifetime proof makes sure the person really bought Lifetime.
- It can fail silently; the prompt is the fallback.
