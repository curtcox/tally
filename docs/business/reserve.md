# Reserve, books and reconciliation

How tally keeps enough cash to survive a bad month, and how it shows that (PRINCIPLES §4.1.7,
§4.3.3–§4.3.5). The owner approved the model on 2026-12-15; the research behind the two buffers is
in [RESERVE_RECOMMENDATION.md](../RESERVE_RECOMMENDATION.md). Reviews are logged in
[reviews.md](reviews.md).

## Reserve target

`reserveTarget` in [`src/books.js`](../../src/books.js) computes it, and `GET /v1/books` publishes it.

| Part | Amount | Why |
|------|--------|-----|
| Twelve months of shared fixed costs | $60 | Cloudflare Workers Paid ([FIXED_COSTS.md](../FIXED_COSTS.md)). Each service's own bills are in its own reserve, so counting them here would double them |
| Outstanding service obligations | at most 78.2% of everything the services settled | Work users have paid for and not yet received, such as prepaid storage. 0.92 of revenue is kept and every price leaves at least a 15% margin, so the work behind it costs at most 0.92 × 0.85 of the price. The owner chose this bound on 2026-12-15 |
| Chargebacks | $1,100 | One largest allowed payment, its fees and a margin. tally takes every card payment, so the buffer belongs here; DBA's reserve counts $0 for that reason |
| Incidents and bill spikes | $500 | A starting floor until there are three months of invoices |
| **Before any obligations** | **$1,660** | The target stays null until the first month closes, because the bound counts closed months only |

Rules:

- Users' unspent balances and allowances are the users' money. They are never part of the reserve,
  and neither `stripe:clearing` nor `revenue:` balances prove what cash is held.
- **Held** is operator-owned cash, and only the owner can confirm it. The owner confirmed $0 on
  2026-12-15: nothing is set aside yet. `RESERVE_HELD` holds the amount and the date.
- The obligations bound leaves out prepaid work sold before tally opened on 2026-12-12. A service that
  publishes its own measured figure is more exact.
- An unknown input is null, never zero.
- The $500 loss cutoff (`LOSS_BUDGET_MICRODOLLARS`) is separate and unchanged: it stops new top-ups,
  but can't limit a chargeback on money already taken.

To raise the floors: chargebacks, when the private exposure report in
[RESERVE_RECOMMENDATION.md](../RESERVE_RECOMMENDATION.md) shows a larger stress case; incidents,
after three full billing periods, to three times the highest verified monthly usage cost if that is
more than $500. The owner approves either change.

## Books

[/books](https://tally.devicebasedauth.org/books) and `GET /v1/books` (`tally-books/1`) show up to
twelve closed months, as totals over all services. The ledger computes them
([`src/ledger/books.js`](../../src/ledger/books.js)) from its revenue and fee accounts only. A month
appears an hour after it ends, so nobody can watch single payments arrive. December 2026 is the
first, and it appears in January 2027.

With few users, a monthly total says a lot about each of them. That is a limit of publishing
totals, not something the format hides.

## Monthly reconciliation

Once Cloudflare's invoice for a month is out (around the 25th):

1. On the invoice, separate the $5.00 plan from usage charges. Enter the usage charge for the month
   in `USAGE_COSTS` in `src/books.js`; a real zero is entered as `0`.
2. Compare the meters with Cloudflare's usage figures for tally's Worker and Durable Object
   (requests, rows written, CPU) and with `OPERATIONS` in `src/costs.js`. A gap means the model
   underprices: fix it there.
3. Check that `FIXED_COSTS` still matches what renewed.
4. Add a row to the table in [reviews.md](reviews.md).

## Quarterly review

In January, April, July and October, add an entry to [reviews.md](reviews.md) even if nothing
changes: the books, the reserve held and its target, the reconciliations since the last review, the
top-up fee, and the outcome. If the reserve is at or above target, lower prices toward their floors,
starting with the highest margins. The owner decides funding and price changes.
