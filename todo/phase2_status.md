# Phase 2 progress logs

Moved verbatim from `STATUS.md` (Phase 2) when it became [`TASKS.md`](../TASKS.md) on 2026-12-12.

## cronly

Status: 🟨

Code done on cronly main (282c137, owner chose main over a PR; no real balances, so no freeze, drain or openings). Charges run through `localMeter` inside cronly's storage transactions; `meter.ensure` renews outside them. Stripe, deposits and the transactions API are gone. New prices are in PLAN §7. cronly's local acceptance (`npm run test:local`) passed against `wrangler dev` of tally: trial balance zero, `revenue:cronly` settled. Registered, key stored and production redeployed 2026-12-12. The owner chose a zero starting allowance; a live settlement awaits funding.

## devicebasedauth.org

Status: 🟨

Code done on DBA main (1d47082, owner chose main). Charges run through `localMeter` in the account's storage transaction; a short lease leaves it, renews and runs it again; the alarm settles. Stripe Checkout, the webhook and the `stripe` dependency are gone. Paid sign-up uses T14 (`POST /v1/service/signups`). Only the owner's account held a balance: it shows as `pre_tally_balance_microdollars` for an opening entry. New prices are in PLAN §7. Registered with weekly settlement and 30-day leases; `DBA_TALLY_KEY` stored and production redeployed. Return origin configured. Opening credit and its allowance restored 2026-12-12. Owner-approved tally-only joined consent and live summary acceptance passed

## hashbin.org

Status: 🟨

Code done on hashbin main (5611b97, 34397ad, 874f87a; owner chose main). Prices checked against tally's overhead (3f3d0f6, was B8): at most 0.23% of a charge, inside hashbin's 8% `revenueKept` margin; none changed. The UserProfile meters every charge (debits, the download float, personal aliases, site events) against the user's hashbin allowance, keyed by the linked DBA account (T10); `meter.refund` (new in the client) returns unsettled use, and settled money comes back by `service_credit`. Alias purchases settle at once so sale proceeds come from `revenue:hashbin`. The webhook and its double-credit gap are gone with Stripe; deposits and donations answer 410 with the top-up URL (T11). Prices unchanged (PLAN §7). Only the owner's balance is real: it shows as `pre_tally_balance_cents` for an opening entry. Registered with weekly settlement and 30-day leases; `HASHBIN_TALLY_KEY` stored. Production repair 40762be passed all deployment gates and the live build check. Verified opening credit and its allowance restored 2026-12-12; journal and scoped service account checks match the source exactly, with no duplicate postings. Follow-up 6f9c14d refreshes explicit balance reads; the live dashboard shows the restored allowance. Legacy Stripe retirement remains (hashbin L24).

## subetha.us

Status: 🟨

Code done on subetha main (9901e97, owner chose main). Each AccountDO meters against the payer's subetha allowance. The payer is the linked DBA account (T10; a Clerk organisation account is paid by the identity linked to it). The AccountDO funds a small local pool before each action, so caps, reservations, topic leases and history are unchanged. What is left goes back by `meter.refund`, or by `service_credit` into the allowance (T24, new here; also funded-invite gifts and unclaimed credit). A credit keeps its idempotency key until tally answers. The alarm settles. Removed: Stripe Checkout, the webhook, auto-recharge (tally auto-allowance rules), reconciliation and the top-up fee. The checkout route answers 410 `money_moved`. Tiers come from `topups_12mo_microdollars` (T13). Only the owner's balance is real: each account's old balance shows once as `pre_tally_balance_usd_micros` for an opening entry. Prices: PLAN §7. Tests: 609 API tests against a fake tally, and 49 browser e2e tests against `e2e/mock-tally.mjs`. Registered with weekly settlement and 30-day leases; production `TALLY_KEY` stored and redeployed. Verified opening credit and its allowance restored 2026-12-12. Legacy Stripe retirement remains (subetha `infra/secrets.md`).
