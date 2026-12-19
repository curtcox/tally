# Decisions

Each decision has a stable id (`T…`) that commits and `TASKS.md` refer to. The background is in
[PLAN.md](PLAN.md). On 2026-12-09 the owner approved the storage engine and said to go with the
plan's recommendations for everything else.

| ID | Question (PLAN §9) | Decision |
|----|--------------------|----------|
| T1 | Ledger engine (Q1) | Append-only SQL tables in one SQLite-backed Durable Object. See below. |
| T2 | Domain (Q2) | `tally.devicebasedauth.org`. Set by `APP_ORIGIN` and `TALLY_AUDIENCE`, so moving it is a configuration change. |
| T3 | Top-up fee model (Q3) | Card cost added on top as a separate, non-refundable line: `card cost = ceilDiv((credit¢ + 30) × 1000, 971) − credit¢`. That is the siblings' `grossUp` in integer arithmetic. SubEtha's withheld 4.5% + $0.35 fee goes away. |
| T4 | Breakeven (Q4) | Each service keeps its existing price floor. Each action's worst-case cost gains the ledger term `ceil(price × S / settle_amount)`, and the settlement cost per active (user, service, `settle_max_age`) is reported as a fixed overhead (PLAN §7). |
| T5 | Other users (Q5) | The brief says the owner is the only user. Migration posts an opening entry for every DBA-linked account it finds anyway, and lists unlinked accounts for the owner. |
| T6 | Refunds (Q6) | Operator-initiated only: `POST /v1/admin/refunds`, plus refunds made in the Stripe dashboard, which arrive as `charge.refunded`. A refund goes to the original payment, can be no more than that payment's unrefunded credit, and is taken from the user's free balance. |
| T7 | Transfers (Q7) | User to user, from the free balance only. Minimum $1. At most $500 per sender per UTC day. Credit topped up in the last 7 days cannot be transferred. The recipient must already have a tally account. All limits are variables. |
| T8 | Lease defaults (Q8) | Lease TTL 24 h. Settlement after 1,000 actions, 10,000 µ$ (1¢), or 24 h, whichever comes first. Pending withdrawals run 10 minutes after the lease expires if the service never acknowledges them. All are set per service. |
| T9 | Service credentials (Q9) | A secret key per service (`tly_<service>_<random>`). tally stores only its SHA-256 hash. Services call over a Cloudflare service binding. |
| T10 | DBA identity required (Q10) | Paying on any service needs a DBA identity. SubEtha's Clerk organisation accounts cannot hold ledger accounts, so an individual DBA identity pays for them. |
| T11 | Hashbin donations (Q11) | The donor must be a DBA user who funds a Hashbin hold. There are no anonymous card payments. |
| T12 | Auto-recharge from a saved card (Q12) | Not in Phase 1. Auto-*allowance* rules (balance → hold) are built. Built later as B1 (2026-12-09): a card saved at a top-up, a rule (below X, add Y), and off-session charges from a cron run. At most 3 a day; the deposit limits and the first-week cap apply. A refusal pauses the rule. Never for a frozen account. Not set up by agent browsers (PLAN §4.5). |
| T13 | SubEtha tiers; DBA D5 and D19 (Q13) | tally exposes `topups_12mo_microdollars` to services, so SubEtha can keep its tiers. Owner refined sharing on 2026-12-14: only while that service's allowance holds money; omit at zero, and recipients clear cached totals to the base tier on a successful refresh. A pending withdrawal shares until the held money leaves. tally supersedes DBA D5 (separate balances) and D19 (transfers). |
| T14 | DBA paid sign-up (Q14) | DBA reserves the `acct_` id and sends the payer to tally's checkout. The account activates when its DBA hold is funded. Built 2026-12-09: `POST /v1/service/signups` (a service key; only for an account tally has never seen, first-week cap) opens the Checkout, and the webhook books the top-up and allocates the credit to the service's hold in one transaction. |
| T15 | Stripe (Q15) | One tally webhook endpoint and two products (credit, card cost) in the existing shared Stripe account. The per-site products are archived after migration. |
| T16 | Opening balances (Q16) | Non-refundable. They have no linked payment. |
| T18 | Chargebacks (Q18) | The disputed amount comes out of the free balance, as far as it covers. The shortfall and the dispute fee are booked to `stripe:fees` as a loss. The account is frozen for transfers until the operator unfreezes it. |
| T19 | Client distribution (Q19) | The client is vendored unmodified into each service, the same way DBA's verifier is. |
| T20 | Retention (Q20) | Every entry is kept in the Durable Object. Archiving to R2 is backlog item B2, and it only becomes worth doing at large volume. Built 2026-12-09 as a **copy only** (owner's choice): each closed month goes to R2 as one file chained by SHA-256 to the month before, and nothing is deleted, so the append-only rules stay absolute. Pruning the Durable Object would need an exception to the append-only triggers; it waits until the volume needs it (the 10 GB limit is roughly 20 million settlements away). |
| T21 | Stripe client | Raw `fetch` to Stripe's REST API, with `env.STRIPE_FETCH` replaceable in tests, as SubEtha does. tally doesn't depend on the `stripe` SDK. Webhooks are verified with WebCrypto HMAC-SHA256 and a 300-second tolerance. |
| T22 | Property-test library | `fast-check`, as a dev dependency only. No sibling has a property-test library. |
| T23 | Durable Object test storage | Tests run the real SQL schema, including its triggers, on Node 22's built-in `node:sqlite` through an adapter that copies `ctx.storage.sql` and `transactionSync`. |
| T24 | Service credit into an allowance | `service_credit` may pay `hold:<acct>:<service>` of the crediting service (`into: "allowance"`), as well as the user's balance. SubEtha's funded-invite credit must be spendable there at once. The money still only leaves `revenue:S` for the user, and only into S's own hold, so the closed loop holds. It is one posting, so it doesn't count against auto-allowance limits the way a `system:auto` allocation would. The owner chose this on 2026-12-09. |
| T25 | Stripe may reverse a refund it failed | A refund can fail after Stripe accepted it (`refund.failed`, or `refund.updated` to `failed` or `canceled`). The verified webhook then reverses the refund's booking, once. That puts the money back in the user's balance, and for a dashboard refund it also takes back the loss booked to `stripe:fees`. Reversals are otherwise the operator's alone; this exception covers only `refund`, which can only return money to a user, so the closed loop holds. Built for task B3, 2026-12-09. |
| T26 | Payment provider interface | Owner approved 2026-12-14: isolate provider calls and callback normalization, use neutral logical payment accounts/actor, and map them to existing stored identifiers without changing history or balances. Stripe remains the production adapter. Bind each book to its provider and refuse configuration-only switches; existing unmarked payment state is Stripe. Contract: [PAYMENT_PROVIDERS.md](PAYMENT_PROVIDERS.md). |
| T27 | Top-up fee for fixed costs | Owner approved 2026-12-15: 5% of the credit, rounded up to a cent, at most $5.00, on top of the credit and card cost (PRINCIPLES §4.2.2a). It is its own Checkout line and is booked to `revenue:tally`, an account no service may register, so it neither hides payment losses from the loss budget nor mixes with service revenue. Like the card cost it is not refundable. It applies to top-ups, paid sign-ups and auto-recharge, and is charged only where `STRIPE_TOPUP_FEE_PRODUCT_ID` is set. |
| T28 | Cards issued abroad | Stripe takes 1.5% more for a card issued outside the US. Owner decided 2026-12-16: tally keeps one card cost, 2.9% + 30¢, and absorbs the rest, which `stripe:fees` records and the loss budget counts. Charging everyone 4.4% would cost US payers more than their cards do, and card networks limit surcharges to the cost of acceptance. Review it if foreign cards become common. Whether an itemized card cost is itself a surcharge is still a question for a lawyer. |
| T29 | Whether an account holds any money | Owner approved 2026-12-16: `GET /v1/service/accounts/{account}` tells DBA, and no other service, `holds_money`: true when the balance or any allowance is above zero. DBA issues the identity, and an account made by paying can be reached only with its DBA devices, so DBA must not close one for being dormant while it holds money. It is a yes or no, with no amount and no service named. |
| T30 | Spend-only credit | Owner approved 2026-12-19: `service_credit` into the allowance may carry `spend_only: true`. The user can spend that credit at the service and can never withdraw it, move it, transfer it or have it refunded. SubEtha pays topic-name sales this way, as its terms promise. Before this, a seller could withdraw the credit and have it refunded against top-ups already spent. A settlement spends it first. Ordinary credit a service returns to the allowance gives back what was spent last first, and what was spend-only is spend-only again, so reserving and cancelling cannot launder it. `Book.post` refuses any other debit that would reach it (`409 spend_only`). The mark is state beside the book, like a lease; no posting rule changed. |

## T1 — why a SQLite Durable Object

The requirements, from the brief:

1. Double-entry and append-only.
2. Integer micro-units.
3. An idempotency key on every write.
4. Account rules that enforce the closed loop.
5. Holds with leases.
6. Batched settlement.
7. It matches the services' stack: Cloudflare Workers, JavaScript, Durable Objects, Vitest.

| Option | Fit | Why not |
|--------|-----|---------|
| **TigerBeetle** | Strong on 1–3: it has two-phase transfers and balance-limit flags. | It needs its own cluster of replicas on VMs, and its client is a native Node add-on that can't run in Workers. A Worker → VM hop adds a network round trip and a second platform to operate. Rules 4–5 would still be custom code in a service in front of it. |
| **Formance** (ledger + Numscript) | Good on 1–4. | A Go service on Postgres, hosted outside Cloudflare. Its rules are Numscript, a second language beside the services' JavaScript. Leases are still custom. |
| **Blnk** | Good on 1–3, with inflight transactions and balance monitors. | A Go service on Postgres and Redis, hosted outside Cloudflare. Leases and closed-loop rules are still custom. |
| **Plain Postgres, append-only tables** | Meets 1–6 with a little code. | It needs a hosted Postgres (Neon or Supabase) plus Hyperdrive: a new provider, a network hop on every settlement, and a connection pool to run. |
| **SQLite in a Durable Object** (chosen) | Meets 1–7. It is plain SQL with triggers and the same design as the Postgres option. A Durable Object runs one request at a time, so postings are serialisable without locks. `transactionSync` makes each posting atomic. Every service already runs on Durable Objects. | One object's throughput is the limit: hundreds of small transactions per second. Batching makes that years of headroom, and sharding by user is the path beyond it (PLAN §4.1). |

The deciding facts are that every option except the last needs infrastructure outside Cloudflare,
and the engines still leave leases and closed-loop rules as custom code. The simplest option that
meets the requirements is the last row.
