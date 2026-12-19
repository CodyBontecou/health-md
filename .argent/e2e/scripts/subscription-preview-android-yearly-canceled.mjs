// Starts the QA app on a clean data state in UI test mode with the debug Subscription status
// preview "yearly_canceled_dated" (SubscriptionStatusPreview; changes only what the Subscription screen shows).
import { launchChangelog } from "./healthmd-android-changelog-launch.mjs";

launchChangelog(
  {
    UITEST_HEALTH_AUTHORIZED: "true",
    UITEST_PURCHASE_UNLOCKED: "false",
    UITEST_STATIC_PURCHASE_PRICES: "true",
    previewSubscriptionStatus: "yearly_canceled_dated",
  },
  { clearData: true },
);
