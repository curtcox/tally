# Loss monitoring — 2026-12-13

The owner confirmed the existing $500 ledger-loss cutoff. `LOSS_BUDGET_MICRODOLLARS` remains
`500000000`; the deployed default did not increase. Existing tests cover refusal of top-ups,
paid sign-ups and recharge when the budget is exhausted. Production top-ups remain open while
the loss budget is clear. Tasks `B11`, `loss-budget-figure` and `loss-alerts` are complete.

## Stripe

The live account's personal Communication preferences were inspected under Transactions and
Balances. These email notifications are enabled:

- Payment disputes or resolutions (already enabled).
- Radar fraud detection (already enabled).
- Unexpected refunds outside of Stripe (already enabled).
- Payments with elevated risk, as identified by Stripe or custom rules (enabled during this check).

All four settings remained enabled after reloading the page. Stripe documents these preferences
as user-specific account notifications: [account email notifications](https://support.stripe.com/questions/set-up-account-email-notifications).

## Cloudflare

The account already has an enabled “Default budget alert (auto-created)” with a $10 threshold
and an existing email destination. The configuration and destination panels were inspected
and closed without changes. Three additional enabled email notifications cover R2 Class A
operations above 1 million, Class B operations above 10 million, and storage above 10 GB.

The $10 alert measures account-wide usage-based billing for the current billing period. It is
separate from tally's cumulative ledger-loss cutoff and sends a notification rather than
stopping usage. [Cloudflare budget alerts](https://developers.cloudflare.com/billing/manage/budget-alerts/)
describe the scope, reset and notification behavior.

This check verifies enabled provider settings and the persisted Stripe change. Inbox delivery
was not tested; no test emails, payments or disputes were generated. Recipient addresses and
provider account identifiers are omitted from this public record.
