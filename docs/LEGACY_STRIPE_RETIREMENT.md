# Legacy Stripe retirement — 2026-12-13

The owner authorized retiring the four services' unused Stripe integrations after moving
payments to tally. Retirement disables event delivery and removes unused configuration copies.
The destinations remain in Stripe, with their delivery history, and can be enabled again.

## Live destinations

Observed in Stripe's live Workbench after the changes:

| Service | Destination | State | Events |
|---------|-------------|-------|--------|
| hashbin | `https://hashbin.org/api/payments/webhook` | Disabled | 3 |
| subetha | `https://subetha.us/v1/hooks/stripe` | Disabled | 5 |
| DBA | `https://devicebasedauth.org/webhooks/stripe` | Disabled | 2 |
| cronly | `https://cronly.org/webhooks/stripe` | Disabled | 2 |
| tally | `https://tally.devicebasedauth.org/webhooks/stripe` | Active | 9 |

## Removed configuration

Only names were inventoried; no credential values are recorded here. The services' runtime
source and deployment workflows had no consumers of the removed Stripe configuration.

| Store | Removed names |
|-------|---------------|
| Worker `hashbin-worker-prod` | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` |
| Worker `subetha-api-production` | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` |
| Worker `dba-worker-prod` | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CARD_COST_PRODUCT_ID`, `STRIPE_CREDIT_PRODUCT_ID` |
| Worker `cronly` | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` |
| `curtcox/hashbin.org` repository secrets | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` |
| `curtcox/device-based-auth` repository secrets | `STRIPE_SECRET_KEY`, `DBA_STRIPE_WEBHOOK_SECRET` |
| `curtcox/cronly` production environment secrets | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` |
| `curtcox/device-based-auth` repository variables | `DBA_STRIPE_CARD_COST_PRODUCT_ID`, `DBA_STRIPE_CREDIT_PRODUCT_ID` |
| `curtcox/cronly` repository variables | `CRONLY_STRIPE_CARD_COST_PRODUCT_ID`, `CRONLY_STRIPE_CREDIT_PRODUCT_ID` |

Post-change inventories confirm no Stripe-named bindings on those four Workers, or on
`subetha-api-staging` (which already had none). All other Worker secret bindings match the
inventories taken before deletion. No Stripe-named secrets or variables remain in the four
GitHub repositories or their production environments, or subetha's staging environment.

The account-wide Stripe keys and catalog products were not revoked or deleted. Tally's
Stripe settings were not changed. Restoring deleted configuration copies would require
re-entering their values.

## Live verification

After the cleanup, each service's health endpoint returned HTTP 200: `/health` for hashbin,
DBA and cronly; `/v1/health` for subetha. POSTing an empty JSON object to each retired webhook
route returned HTTP 404. Tally's public health remained healthy, production mode remained
enabled, and `/v1/config` reported `topups_open: true`. These checks started no payment and
moved no credit.

The retirement tasks in [TASKS.md](../TASKS.md) retain their owner assignment and `#external`
status for owner sign-off, as required by AGENTS.md. Broader service acceptance remains
separate: hashbin still names a live paid settlement check, and cronly's live settlement
awaits funding after the owner's choice of a zero starting allowance.
