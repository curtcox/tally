# Reserve buffer recommendation — 2026-12-14

> The owner approved the two floors and the review rules on 2026-12-15. The model in force is
> [business/reserve.md](business/reserve.md); the rest of this page is the research as written.

Prepared for `reserve-buffer-research`, at the owner's request. These are proposed planning
targets, not approved limits or a statement that this cash is held. Production top-ups remain
open. The owner-confirmed $500 payment-loss cutoff is unchanged.

I recommend an initial **$1,100 chargeback buffer** and **$500 incident buffer**, as separate
components of the reserve. Together they add $1,600 to the required twelve months of fixed
costs and outstanding service obligations. All user balances and allowances stay outside the
operator reserve. The full reserve target still needs verified fixed-cost and obligation inputs;
the initial floors alone do not cover every possible loss.

## Chargebacks: a floor based on one maximum-size payment

The checked-in defaults permit $20 of credit per payment for a new account and $1,000 after
its first week (`src/config.js`). The card-cost rule in `src/ledger/money.js` grosses up credit
for the published US domestic-card rate of 2.9% plus 30 cents. Stripe's current
[Payments pricing](https://stripe.com/payments/pricing) is the public reference; the account's
actual contract and payment method still control its fees.

Integer calculations using the existing `cardCostCents` and `ceilDiv` helpers:

| Credit limit | Card cost added | Gross card payment | Gross plus configured $15 received-dispute fee | With another $15 manual-counter allowance |
|-------------|-----------------|--------------------|-----------------------------------------------|------------------------------------------|
| New account: $20 | $0.91 | $20.91 | $35.91 | $50.91 |
| Mature account: $1,000 | $30.18 | $1,030.18 | $1,045.18 | $1,060.18 |

Rounding $1,060.18 up to the next $100 gives the proposed $1,100 floor. The received-fee
calculation uses tally's current `DISPUTE_FEE_MICRODOLLARS=15000000`; the extra $15 is an explicit
planning allowance, to confirm against the Stripe account before adopting the full model.
Stripe [distinguishes the received fee from the countered fee](https://support.stripe.com/questions/understanding-dispute-fees);
responding manually can add a fee. This proposal does not enable paid responses, appeals or
Smart Disputes.

Assume no disputed credit can be recovered from the payer: it may already have been spent.
The $500 cutoff stops accepting new money after recorded payment losses cross it. It cannot
limit a chargeback on money already accepted to $500. One allowed mature-account payment can
therefore exceed that cutoff before it takes effect.

This is a **single-payment floor**, not a portfolio guarantee. Multiple payments can be disputed,
and a disputed amount can differ from the original charge. Stripe's
[dispute lifecycle](https://docs.stripe.com/disputes/how-disputes-work) describes a usual filing
window of 120 days, with longer windows in some cases, and issuer review taking months.

Before adopting the final portfolio target, prepare a private exposure report containing:

- Gross receipts in the applicable dispute window and any older still-eligible payments.
- Open disputes and fees already owed, without counting that same liability twice.
- The largest payments and a stress case involving several concurrent disputes.
- Available operator cash after setting aside every user's money and other obligations.

Increase the $1,100 floor to cover the chosen portfolio stress case and committed dispute fees.
Do not use a percentage of three days of launch acceptance as an empirical fraud estimate.
The owner must select that stress coverage after seeing the exposure report.

## Incidents: an initial floor pending invoice evidence

I recommend a separate $500 startup floor, reviewed against actual bill spikes. This is a
planning judgment using the owner's existing loss tolerance, not a measured worst-case invoice.
It does not reuse the same $500 as chargeback coverage.

After three complete billing periods, use the larger of $500 and three times the highest
verified monthly variable infrastructure cost allocated to tally; add known incident costs
that are not covered elsewhere. Three months is a proposed response/runway assumption for the
owner to approve. Fixed subscriptions belong in the twelve-month fixed-cost component instead.
Keep genuinely shared bills with tally, as the owner decided; attribute service-specific bills
to their service and avoid charging a shared subscription more than once.

Cloudflare [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
states a $5 monthly account minimum for Workers Paid. That is one shared baseline, not proof
that every service owes a separate $5. The existing service cost files contain other planned
costs whose current invoices and active subscriptions still need checking. This report does
not treat those assumptions as actual bills or claim a complete fixed-cost total.

The existing account budget email is a notification, not a spending ceiling. Cloudflare now
documents product-wide Workers and Durable Objects
[spending limits](https://developers.cloudflare.com/billing/manage/spend-management/), with
separate coverage, reporting delay and exclusions. Such limits can interrupt every application
using the product on the account; they still do not guarantee a maximum invoice. No provider
limit or account setting was changed during this research. A larger reserve is not a substitute
for reviewing the actual exposure and the response plan.

## Adoption and review

The owner still needs to approve the two buffer floors and their review assumptions. Record
actual operator-owned reserve cash separately from the target, with an as-of date; do not infer
cash from `stripe:clearing` or service revenue accounts. Neither those ledger balances nor
unspent user funds prove the amount held in a bank or processor account.

The owner has approved publishing monthly aggregate costs, revenue kept after refunds and
disputes, and confirmed reserve held versus target. Keep transaction identifiers, user accounts
and individual balances private. Mark missing evidence as unavailable rather than publishing a
zero. Review reserve adequacy monthly and record a price review each quarter; the owner decides
funding and any price changes after reviewing the actual books.

This research completes the recommendation task, not `reserve-model`, `published-books`,
`review-log` or the external invoice reconciliation. No payment limit, price, posting rule,
financial balance or launch setting changes with this document.
