# Paid access, trials, and restore

## Scope

This guide describes the subscription-enabled source for the planned 3.5.0 phone release. Store preparation is not a public release; see the [rollout status](../experiments/subscription-pricing-rollout.md).

## Your first export

Setup is free, including saving the past week's notes once, and so is your first export after it. After that, manual and scheduled exports and automations need an active trial, subscription, Lifetime purchase, or preserved permanent access. `PurchaseAccessGate` no longer blocks setup; each export entry point enforces paid access once the free export is used. Start an eligible store-backed trial, subscribe, buy Lifetime, or restore an existing purchase. There is no dismissible first/third-export offer. An unavailable catalog, canceled purchase, or pending purchase does not grant access.

Individual and Apple Family Sharing each offer weekly, yearly, and Lifetime access. Family shares access with up to five other eligible family members through Apple; it does not share health records, folders, or exports. The Mac companion remains free. Google Play offers Individual weekly/yearly/Lifetime; the F-Droid build includes access without billing. Apple purchases do not transfer to Google Play.

On iPhone and iPad, setup's save has its own allowance, recorded in the Keychain when setup saves or finishes (`PurchaseManager.recordSetupExportUse`, `closeSetupExport`). It is available once per device: replaying setup, or saving again after closing the app midway, uses the free export instead of adding one.

## Trials and billing

Eligible subscriptions include a 7-day free trial, then automatically renew at the localized price and interval displayed by the store. Apple or Google determines eligibility; installing the app, completing setup, switching plans, or reinstalling does not guarantee a trial. Lifetime is charged once immediately, without a trial or recurring renewal.

Manage subscriptions with the purchasing Apple or Google account. For Apple subscriptions, cancel at least 24 hours before the trial or current period ends; follow the applicable store confirmation for your offer. Deleting Health.md or buying Lifetime does not cancel an existing subscription.

## Existing purchases and restore

Existing lifetime purchases, eligible Family Sharing transactions, and previously granted legacy access remain valid. Use Restore Purchase with the purchasing account. If Family restore fails, check Apple's purchase/subscription sharing settings and purchase visibility. Store restoration recovers access, not deleted local files.

The discounted Family Lifetime upgrade is for eligible Individual Lifetime or legacy owners. A subscription alone does not qualify. Existing product IDs remain unchanged; see the rollout document for the four subscription IDs. Prices come from StoreKit/Play, not source-code fallback amounts. Higher lifetime targets remain on hold and are not current offers.

## When access ends

Expired or revoked subscriptions block new exports; setup stays available. Exported files already saved to your destinations remain yours. Pending/manual/scheduled/Shortcut/direct admission checks use the same access requirement; exports already recorded in the usage ledger count toward the one free export. After restoring access, inspect pending work and use the normal recovery path.

## Troubleshooting

| Problem | Action |
|---|---|
| No trial appears | The store may consider the account ineligible. Review the paid terms before confirming. |
| Prices are missing | Retry loading the catalog after checking the store/network. Do not infer access from a loading failure. |
| Export or scheduling is blocked | Restore or obtain active access, then inspect the pending attempt. |
| Family access is missing | Check the purchasing account's Family Sharing settings, then restore. |
| Old files are missing | Purchases restore access only; check your chosen folder or backups. |

Implementation owners: `PurchaseAccessGate`, `PurchaseManager`, `PaywallView`, and `OnboardingPurchaseDisclosure`. `freeExportLimit` is 1 (Android: `FreemiumPolicy.FREE_EXPORT_LIMIT`) and `upgradePromptMilestones` is empty. Historical post-preview state is not the unpaid entry point.
