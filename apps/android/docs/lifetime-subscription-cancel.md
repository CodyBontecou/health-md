# Lifetime owners and renewing subscriptions (Android)

Google Play does not cancel a subscription when someone buys the one-time Lifetime product, so a person can own both and keep being charged. The app handles this on the device:

- A paywall dialog warns before Lifetime is bought while a subscription renews.
- After a Lifetime purchase or restore with a renewing subscription, `LifetimeCancelHost` opens Play's subscription page for the app.
- At launch, a one-time dismissible notice offers "Cancel subscription".
- Settings keeps showing the renewing subscription with Manage/Cancel; Lifetime owners are never offered a subscription.

Rules live in `LifetimeCancelPolicy` (`SubscriptionStatus.kt`). The debug/e2e preview value `yearly_lifetime` seeds the state for `.argent/e2e/android-lifetime-cancel-prompt.yaml`.

## Server-side cancel (not built)

An option is to cancel the subscription from a server through the Play Developer API (`purchases.subscriptionsv2.cancel`, or `revoke` with a refund) once the server sees a Lifetime purchase.

For:
- No action needed from the person; they cannot forget to cancel.

Against:
- Health.md has no accounts or backend that knows the purchase token; the app would have to send tokens to a new service, which conflicts with the privacy position of keeping purchase and health data on the device.
- It needs a service account with Play Developer API access to the production app and secrets management, plus Real-time Developer Notifications or polling to detect Lifetime purchases.
- Cancelling a paid subscription without the person's consent is a billing change they did not ask for (they may want to keep it until the period ends; `cancel` stops renewal at period end, `revoke` ends access at once and needs a refund decision).
- Failures are silent: if the call fails the person is still charged and has no prompt.

Recommendation: keep the in-app prompt; revisit server-side cancel only if the owner's counts show many people still paying after the prompts, and only with the owner's decision.
