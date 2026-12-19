# Your data: the account export

`GET /v1/export` gives a user everything tally holds for their account, with no operator involved.
The statement page's **Download my data** button saves it as one JSON file. It needs the DBA action
`tally:statement:read`, and it costs nothing.

It comes in pages. Pass each page's `next_cursor` back as `?cursor=` until it is `null`; `limit` sets
how many transactions a page holds (500; at most 2,000). All pages cover the same transactions, up
to `as_of_seq`, even if more are posted meanwhile. Joining every page's `history` onto the first page
gives the downloaded file.

Amounts are integer micro-dollars (1,000,000 = $1). Times are ISO 8601, UTC.

## Every page

| Field | Meaning |
|-------|---------|
| `format`, `version` | `"tally-user-export"`, `1`. The version changes if a field is removed or changes meaning; new fields may appear without it |
| `account` | Your devicebasedauth.org account id |
| `as_of_seq` | The last ledger transaction covered |
| `history` | Transactions on your balance and allowances, oldest first |
| `next_cursor` | The next page, or `null`. Not in the downloaded file |

Each transaction in `history`:

| Field | Meaning |
|-------|---------|
| `seq`, `txn_id`, `created_at` | Its place in the ledger, its id and its time |
| `kind` | `topup`, `allocate`, `withdraw`, `hold_move`, `settle`, `service_credit`, `transfer`, `refund`, `dispute`, `opening` or `reversal` |
| `posted_by` | `you`, `another user`, `operator`, `service:<name>` or `system:<part>` |
| `to` | On a transfer you sent: the recipient |
| `reverses` | On a reversal: the transaction it undoes |
| `memo`, `meta` | Its note, and the payment, refund, dispute or withdrawal it belongs to |
| `entries` | `{ account, amount_microdollars, balance_after_microdollars }` for your own accounts: `user:<you>` is your balance, `hold:<you>:<service>` an allowance |

Adding up the entries of one account gives each `balance_after_microdollars`, so you can check the
export yourself. The other side of a transaction (a service's revenue, say) isn't listed.

## First page only

`exported_at`, and `state`, the account at that time:

| Field | Meaning |
|-------|---------|
| `opened_at`, `balance_microdollars`, `refundable_microdollars` | When the account opened, its free balance, and what can go back to your cards |
| `frozen` | Why transfers are paused, or `null` |
| `holds` | Each allowance: held, leased, waiting to be withdrawn and (if any) spend-only, with its auto-refill `rule` |
| `payments` | Each card payment: credit, card cost, tally's top-up fee, what is unrefunded, and Stripe's ids |
| `refunds` | Each refund; `reversed` means it failed or was undone, and the money came back |
| `withdrawals` | Each withdrawal or move asked for, and what is still waiting |
| `saved_card` | The Stripe customer holding your saved card. tally never sees the card number |
| `recharge_rule`, `recharge_attempts` | Auto-recharge: the rule and each charge tried |
| `agent_topups` | Top-ups an agent browser started |
| `checkout_requests` | Retained Checkout preparations and successful replies, including unpaid attempts: idempotency key, account, credit, card cost and top-up fee, return URL, saved-card choice and selected customer, agent attribution, processor key, preparation time and `response` (null while unresolved). `requested_by` is `you` or `service:<name>`; a service-started signup also names its destination `allocate_service` |

New Checkout requests identify their `provider_id`. Existing `stripe_customer`,
`stripe_refund_id` and `payment_intent` field names remain for export-format compatibility;
see [payment provider compatibility](PAYMENT_PROVIDERS.md#binding-and-append-only-compatibility).

Service-started signups belong to the recipient's export, including attempts not yet paid. They
are not in the service owner's personal export. Checkout records are available for requests
prepared after durable request retention was introduced; older replies cannot be reconstructed.

## What isn't in it

- **Other people.** An incoming transfer doesn't say who sent it, and the operator isn't named.
- **Other stored request replies.** Checkout preparations and results are included above. tally keeps its answer to each write so a retry is safe. What each one
  posted is in `history`. The reply to turning auto-recharge off also keeps the Stripe customer id
  of the card it forgot.
- **The services' own records** of what you did there: export those from each service.
