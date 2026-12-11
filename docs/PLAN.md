# tally — one ledger for the pay-as-you-go services: plan

**Status:** Phase 0 is done and reviewed (2026-12-09). The owner approved the SQLite Durable Object
and accepted the recommendations for every other question; [DECISIONS.md](DECISIONS.md) records
them as T1–T23. **Phases 1 and 2 are built and tested;** owner and DBA work is left
([STATUS.md](../STATUS.md) L1–L5).

**Contents**

1. Repos
2. Findings, per service
3. What the findings change
4. Ledger design
5. API
6. Client library
7. Breakeven and overhead
8. Migration plan
9. Open questions
10. Phase 1 work order

All amounts are integer micro-dollars (µ$; $1 = 1,000,000 µ$) unless they say otherwise.

## 1. Repos

I read shallow clones of each repo's `main` on 2026-12-09.

| Service | Repo | Production |
|---------|------|-----------|
| DBA, the device-based authentication service and identity provider | [curtcox/device-based-auth](https://github.com/curtcox/device-based-auth) | devicebasedauth.org |
| Hashbin | [curtcox/hashbin.org](https://github.com/curtcox/hashbin.org) | hashbin.org (also the 256t.us content Worker) |
| Cronly | [curtcox/cronly](https://github.com/curtcox/cronly) | cronly.org |
| SubEtha, messaging | [curtcox/subetha](https://github.com/curtcox/subetha) | subetha.us |
| Related: DBA's GitHub Actions | [curtcox/dba-actions](https://github.com/curtcox/dba-actions) | — |

DBA's `todo/joined_accounts.md` is the existing cross-site design. It covers a joined balance view,
a planned two-phase transfer protocol (J4) and shared conventions. Its open decisions D5 ("separate
balances per site") and D19 ("transfers") are what tally replaces (§9 Q13).

## 2. Findings

### 2.1 Stack and deploy

All four services follow one stack. Three of them use the same conventions word for word in their
`AGENTS.md` files.

| | DBA | Hashbin | Cronly | SubEtha |
|-|-----|---------|--------|---------|
| Language | JS (ES modules), Node ≥ 22 | JS (ES modules) | JS (ES modules) | TypeScript, pnpm monorepo (+ Rust SDK) |
| Router | hand-written `API_ROUTES` table with per-route `access` | same | same | Hono |
| Runtime | Cloudflare Workers, SQLite-backed Durable Objects (key-value API), R2 | Workers, 18 SQLite DOs, R2 | Workers, SQLite DOs, Queues | Workers, SQLite DOs (SQL API), D1, KV, R2, Queues |
| Tests | Vitest (DOs built over an in-memory storage stub), Playwright | Vitest, Playwright, shell checks | Vitest, Playwright | Vitest 4 + `@cloudflare/vitest-plugin` (workerd) |
| Property tests | none | none | none (parameterised loops) | one seeded random-sequence test (`test/ledger.test.ts:72`) |
| Lint | ESLint 8 | ESLint 8 | ESLint 8 | `tsc` only |
| Deploy | push to `main` → `deploy.yml` (gated by `DBA_DEPLOY_ENABLED`) | push to `main` → `deploy.yml` | push to `main` (gated by `CRONLY_DEPLOY_ENABLED`) or manual | push to `main` → staging → production |
| Stripe | `stripe` 14.25.0 SDK | `stripe` ^14 SDK | `stripe` 14.25.0 SDK | raw `fetch` to the REST API |

These shared conventions also bind tally:

- **Money:** integer µ$. Rates live only in `cost-policy.js` and prices only in `pricing.js`. Round
  up. Reserve the maximum before doing billable work.
- **Price floor:** every price must pass the price-floor test.
- **Routes:** every route declares its access, and a test fails on any undeclared route.
- **Errors:** JSON `{ error, code }`, with `402` for balance refusals.
- **File sizes:** per-type limits (source 32 KiB, prose 48 KiB, …) with a ratchet baseline that may
  not grow, enforced by a pre-push hook.
- **Status:** a `STATUS.md` with stable row IDs that commits reference.
- **Frontend:** no framework and no bundler.
- **Discovery:** cross-site conventions are in DBA `spec/conventions.md`: `*_microdollars` fields,
  `Idempotency-Key` on billable POSTs, `?dry_run=1`, cursors, and `/.well-known/dba-site.json`.

The four sites run on one Cloudflare account and one legal entity (DBA D8 says so for DBA, Hashbin
and Cronly). Hashbin, Cronly and SubEtha already share one Stripe merchant account: each filters
webhook events by `metadata.product` or `account_id` (cronly `src/api/payments.js:47`, subetha
`app.ts:467-475`).

### 2.2 Identity

| | Primary account key | DBA's role |
|-|---------------------|------------|
| DBA | Clerk `user_…`, or `acct_` + 26 Crockford characters for accounts made by paying | It *is* the identity. The account id is the credential's `acct` and the OIDC `sub` (`src/api/oidc.js:178`), and it is the same at every site. |
| Hashbin | Clerk user id (`src/auth/middleware.js:112`) | Optional 1:1 link after Clerk sign-in. It can be re-linked or removed (`user-profile-dba.js:237-291`). |
| Cronly | Clerk `sub` (`src/auth/middleware.js:44-50`) | Optional 1:1 link through `DbaLinkDO`. It can be re-linked or removed (`dba-account.js:51-66`). |
| SubEtha | `acct_<ulid>` in D1 | DBA sign-in creates and links an account (`dba-signin.ts`). Clerk-only accounts also exist, including **Clerk organisation (shared) accounts** (`app.ts:275-283`). |

Sites verify DBA credentials offline with the vendored `@devicebasedauth/verify`, using
`Authorization: DBA` + DPoP, or a ≤ 10-minute bearer access token for one audience. DBA lists
first-party sites in `FIRST_PARTY` (`src/services/first-party.js:42-104`). An `OPERATOR_ACCOUNT`
(a Clerk user id) owns their audiences and pays their DBA decisions and logins.

**Consequence:** "owners are DBA identities" means the DBA account id (`acct`) is the ledger's owner
key everywhere. Hashbin and Cronly users must link DBA before they can pay (§9 Q10).

### 2.3 Money today

| | DBA | Hashbin | Cronly | SubEtha |
|-|-----|---------|--------|---------|
| Where | `AccountDO` key `balance` (+ `ledger:`, `receipt:`, `deposit:` keys) | `UserProfile` DO `profile.balance_cents`; history in a `PaymentRecord` DO | `AccountDO` key `balance`, a packed object of up to 128 KiB that includes holds and recent entries | `AccountDO` SQL tables `kv`, `entries`, `reservations`, `refs`, `spend`; journal copied to D1 |
| Unit | µ$ | **cents** (downloads in micro-cents) | µ$ | µ$ (rent accrues in **nano-dollars**) |
| Entry model | single-entry, balance stored | single-entry | single-entry | single-entry, mutable `kv` balances |
| Revenue account | none | none (counters in `PlatformStats`) | none | none (Analytics Engine metric) |
| Per-action ledger write | yes, except small charges, which are summed into the balance row and flushed as one row per kind per day (`ledger.js:27-30`) | yes: each 1¢ debit plus a history row; downloads are batched through leases | yes: hold → settle → one entry per run, read or change (`ledger.js:43-105`) | yes for publishers (`chargeCaller`, ref `pub:`) and deliveries; owner side batched through 1¢ credit leases (`topic.ts:441-475`) |
| Holds | broker holds (15 min, then charged in full) | alias-offer escrow; download float | reserve the maximum, settle `min(hold, actual)`; expired holds charged in full | reserve/settle; leases; stale reservations settled in full after a day |
| Idempotency | by charge id / `receipt:` | **gap:** the Stripe webhook can credit twice if it crashes between deposit and record (`payments.js:310-374`); upload debits have no request id | by hold/charge id; receipts | `refs` table; HTTP `Idempotency-Key` kept 24 h in D1 |
| Spend caps | per-credential grant `spend_usd_per_month`; app budgets | per-credential monthly caps (`credential-spend.js`) | per-job, per-key and per-credential day/month budgets | per-token, per-account and per-topic caps; DBA-credential monthly caps |
| Transfers | none (J4 waits on D19) | alias sales (buyer → seller, 10% fee, `alias-record.js:169-181`) | none | funded chat invites (inviter → joiners; not atomic) |
| Refunds | none in code; Terms: "refundable on request, less the card cost" | **Terms: no refunds**; Stripe refunds only for unusable donations | none in code (done by hand in Stripe) | webhook `charge.refunded` deducts from the balance; no refund API |
| Disputes | not handled | alert only | not handled | deducts the amount + $15, clamped at 0, loss audited |
| Auto top-up | none | none | none | yes: saved card, off-session PaymentIntent, at most 3 a day |
| Other money flows | sites pay DBA for event tokens and receipts (10 µ$); audiences pay for online decisions (D3) | anonymous **donations** paid by card straight to a content id's retention | pays DBA for decisions and events | volume **tiers** from 12-month top-up totals; pays DBA for events |

**Prices** (each service's `pricing.js` or `pricing/generated/report.md`):

- **DBA:** read 9, token 9, decision 15, login 15, issue 89, renew 25, notice 200 … (about 40
  prices, all in µ$).
- **Hashbin:** retention `ceil(GB × months × 3¢)` with a 1¢ minimum; most other actions 1¢ (10,000
  µ$); global alias $1 a year.
- **Cronly:** HTTP run 79, change 100, read 21 + 2 per job, JS run 79 + CPU + subrequests, prose
  `ceil(1.64 × tokens) + 500`. (Before tally: §7 lists the new prices.)
- **SubEtha:** publish 6, live delivery 2, push 6, webhook 10, email 443, US SMS 16,600 per segment,
  device-day 2, API request 3, …

### 2.4 Payments today

All four use **Stripe Checkout Sessions** (`mode: payment`, card).

| | Fee model | Webhook events credited |
|-|-----------|------------------------|
| DBA, Cronly, Hashbin | Card cost **added on top** as a separate non-refundable line item: `grossUp = ceil((credit¢ + 30) / 0.971)` | `checkout.session.completed` (+ `async_payment_succeeded` for DBA and Cronly) |
| SubEtha | **Withheld** from the top-up: 4.5% + $0.35, which it books as its own revenue | `checkout.session.completed`, `payment_intent.*` (auto-recharge), `charge.refunded`, `charge.dispute.created` |

Each uses its own fake transport in tests: `env.STRIPE_FETCH` in DBA, a stubbed `fetch` in SubEtha,
and local-only `dev-deposit` routes elsewhere.

Other payment details:

- **Deposit limits:** a minimum of $5 ($1 on Hashbin) and a maximum of $1,000. New accounts may pay
  at most $20 per payment in their first week (30 days on Hashbin).
- **Floats:** `grossUp` uses floating-point division today. tally will not (§4.8).

### 2.5 Pricing rules today

- **DBA, Cronly, Hashbin:** `price × 0.92 ≥ 1.5 × ceil(worst-case marginal cost)`. Here 0.92 is the
  revenue kept after refunds and disputes, and 1.5 is the minimum margin. Fixed costs are named
  separately: Hashbin $7.01 a month, DBA about $0.92 a month, Cronly not quantified.
- **SubEtha:** `price = cost × (1 + markup × tier) + floor`, with at least a 15% margin at every
  tier. Fixed costs are $55.65 a month, and its break-even counts top-up fee income.
- **Cloudflare rates** used by every cost model (µ$): Worker request 0.30, DO request 0.15, row
  written 1, row read 0.001, CPU-ms 0.02, KB-month 0.2.
- **What a ledger row costs:** SubEtha's own comment says "a ledger charge writes ~14 rows (~14
  µ$)", which is more than its 6 µ$ publish price (`rent-period.ts:1-2`). DBA's pricing doc says a
  ledger row per read "would cost 1 µ$ each — as much as the operation". Your no-per-action-write
  rule matches what the repos have already found.

## 3. What the findings change in the brief

1. **Storage:** "plain Postgres" becomes **plain SQL tables in a SQLite-backed Durable Object**.
   Every service runs on Cloudflare with no external database. Postgres would add a hosted provider
   and a network hop to every settlement. The append-only, double-entry SQL design is the same
   (§4.1, §9 Q1).
2. **Revenue already arrives in batches in places.** SubEtha's owner-side leases, Hashbin's download
   leases and DBA's daily aggregates all prove the allowance model. The client library generalises
   them: reserve and commit locally against a lease, and settle in batches.
3. **Allowances need lease semantics.** "A service can never spend beyond what is held" fails if
   the user can pull funds out of a hold that the service has already spent locally and not yet
   settled. Holds therefore carry a **lease** (§4.4).
4. **The operator is also a payer.** First-party sites pay DBA for event tokens and decisions. On
   tally the operator is an ordinary DBA user, funded from revenue by an internal `service_credit`
   posting. Revenue is never cashed out (§4.3).
5. **Account balances are private, and all these repos are public.** Recorded opening balances go
   into tally's own ledger as `opening` transactions with an operator-only export. They are never
   committed to git (§8).

## 4. Ledger design

### 4.1 Storage

- One Worker, `tally`, and one **`LedgerDO`** (SQLite-backed, SQL API) holding the whole book.
- A Durable Object runs one request at a time, so every posting is serialisable with no locks.
  `ctx.storage.transactionSync` makes each posting atomic.
- **Capacity:** a single object handles hundreds of small transactions per second. With batched
  settlement that is years of headroom.
- **Sharding later** (not built now): shard by user, with cross-shard transfers through a clearing
  account per shard.

Tables:

```
accounts(id TEXT PK, type TEXT, owner TEXT NULL, service TEXT NULL, created_at INT)
txns(id TEXT PK, seq INT UNIQUE, kind TEXT, principal TEXT, idempotency_key TEXT,
     reverses TEXT NULL UNIQUE, memo TEXT, meta TEXT, created_at INT)
entries(txn_id TEXT, account_id TEXT, amount INT, balance_after INT, seq INT,
        PRIMARY KEY (account_id, seq))               -- seq is global and monotonic
idempotency(principal TEXT, key TEXT, request_hash TEXT, txn_id TEXT, response TEXT,
            created_at INT, PRIMARY KEY (principal, key))
payments(id TEXT PK, owner TEXT, processor_ref TEXT UNIQUE, gross INT, credit INT, created_at INT)
leases / withdrawals / allowance_rules / services     -- operational state (see below)
```

- **Append-only:** `BEFORE UPDATE` and `BEFORE DELETE` triggers on `txns`, `entries`, `idempotency`
  and `payments` raise an error, so no code path can edit history.
- **Fast balances:** each entry stores the account's running `balance_after`, so a balance is one
  indexed read of the latest row. There is no mutable balance table to drift. An invariant check
  recomputes the `SUM`s (tests, and `GET /health?deep=1`).
- **Mutable state:** leases, withdrawal requests, allowance rules and service records are
  configuration and state, not money. They are ordinary tables, and changing one never changes a
  balance.

### 4.2 Accounts

| Type | Id | Owner | May go negative? |
|------|----|-------|------------------|
| User balance | `user:<acct>` | DBA identity | no |
| User allowance hold, one per service | `hold:<acct>:<service>` | DBA identity | no |
| Service revenue, one per service | `revenue:<service>` | first-party service | no |
| Processor clearing | `stripe:clearing` | system | yes (negative = money collected) |
| Processor fees | `stripe:fees` | system | yes |
| Opening balance, one per service (**added**) | `opening:<service>` | system | yes |

- **Every transaction sums to zero.** A user's spendable credit is positive. The clearing account
  shows what came in from cards as a negative number. Revenue grows as holds settle.
- **Why the extra account:** `opening:<service>` is the contra account that migration needs
  (§9 Q16).
- **Disputes:** a dispute's unrecoverable shortfall and Stripe's dispute fee are booked to
  `stripe:fees` with their own entry kinds, so no further account is needed.
- **Who has a revenue account:** only the services in the `services` table. Third-party developers
  building on the services are ordinary `user:` accounts. Only the operator's
  `POST /v1/admin/services` creates a revenue account ([`ADDING_A_SERVICE.md`](ADDING_A_SERVICE.md)).

### 4.3 Posting rules

Every write is one of these kinds, checked in one function (`post()`) before anything is written.
Unknown kinds, other account pairings and other principals are refused. **The closed loop is
enforced here:**

- Only `refund` and `dispute` move value from a user to `stripe:clearing`, and only against that
  user's own recorded payment.
- No kind moves value from `revenue:` to clearing.

| Kind | Moves | Who may post |
|------|-------|--------------|
| `topup` | `stripe:clearing` → `user:A` (credit) + `stripe:fees` (card cost charged on top) | tally's verified Stripe webhook only |
| `processor_fee` | `stripe:fees` → `stripe:clearing` (Stripe's actual fee) | webhook only |
| `allocate` | `user:A` → `hold:A:S` | A, or A's auto-allowance rule when S asks for a lease |
| `withdraw` | `hold:A:S` → `user:A` | A (lease-gated, §4.4) or S |
| `hold_move` | `hold:A:S1` → `hold:A:S2` | A (lease-gated on S1) |
| `settle` | `hold:A:S` → `revenue:S` | S only, ≤ the hold's balance |
| `service_credit` | `revenue:S` → `user:B` (goodwill, corrections, alias-sale proceeds, funding the operator's own payer balance), or with `into: allowance` → `hold:B:S` (SubEtha's funded-invite credit, spendable there at once; never another service's hold) | S or the operator, ≤ `revenue:S` |
| `transfer` | `user:A` → `user:B`, A ≠ B | A only; limits in §9 Q7 |
| `refund` | `user:A` → `stripe:clearing` | operator, or a `charge.refunded` webhook; ≤ A's balance and ≤ the payment's unrefunded credit |
| `dispute` | `user:A` → `stripe:clearing`, plus the shortfall and dispute fee via `stripe:fees` | webhook only |
| `opening` | `opening:S` → `user:A` | operator, during migration only |
| `reversal` | exact negation of one earlier transaction | operator only (and the Stripe webhook, for a `refund` Stripe failed later: T25), once per transaction, and only if no balance would go negative |

Every posting checks the following in the same SQLite transaction:

- non-negative balances;
- integer and safe amounts (`Number.isSafeInteger`, > 0);
- that every account exists and has the right type and owner;
- that the transaction sums to zero.

### 4.4 Allowances and leases

```
user tops up ─► user:A ──allocate──► hold:A:S ──settle (batched)──► revenue:S
                                  ▲          │
                  auto-allowance rule        └── lease: (amount L, expires_at) granted to S
```

1. **Hold.** A user, or the user's **auto-allowance rule** for S (`refill_to`, `when_below`,
   `max_per_month`), moves funds into `hold:A:S`. A service can never pull funds itself. It can
   only *ask* for a lease, and the ledger applies the user's rule.
2. **Lease.** The service's client asks for a lease of up to L µ$ (default: a few settlement
   thresholds). The ledger records `leased = min(L, hold)` and `expires_at` (default 24 h; §9 Q8).
   The client then meters locally against `leased`. It never meters past `leased` or after
   `expires_at`.
3. **Settle.** The client settles what it has consumed in batches. A settlement triggers when any
   one of these is reached:
   - `settle_count` actions (default 1,000);
   - `settle_amount` µ$ (default 10,000 = 1¢);
   - `settle_max_age` (default 24 h).

   A settlement is also triggered at once by a pending withdrawal or by lease expiry. One call
   settles and renews the lease, and posts `settle` with the client-generated settlement id as its
   idempotency key. A settlement can never exceed the hold, so the service is never owed money.
4. **Withdrawals and moves out of a hold.** The unleased part (`hold − leased`) moves at once. The
   leased part waits until the service settles and acknowledges, which the client does at its next
   settle or sync when it sees `withdrawal_pending`, or until the lease expires, whichever comes
   first. Then the ledger moves `min(requested, hold)`.
5. **A settlement that arrives after expiry and after a withdrawal** finds a smaller hold, and only
   `min(amount, hold)` is accepted. The service absorbs the difference. It is bounded by the
   service's own outage, and the service is still never owed.
6. **Only a settlement can spend leased funds.** Any other posting that debits a hold (a withdrawal,
   a move, an operator reversal of an allocation) is refused with `409 hold_leased` if it would
   leave the hold below the lease. The property tests found that a reversal could otherwise do
   it.

### 4.5 Payments

- **Only tally talks to Stripe.** It uses its own restricted key, one webhook endpoint, one "credit"
  product and one "card payment cost" product.
- **Top-up:** `POST /v1/topups` creates a Checkout Session with credit plus card cost. The
  `checkout.session.completed` and `async_payment_succeeded` events post `topup`, keyed by
  session id, and record a `payments` row. The fee from the charge's balance transaction posts
  `processor_fee`.
- **Refund:** tally posts the refund first (balance → clearing). It then calls Stripe's refund API
  with the tally refund id as Stripe's idempotency key. A definitive Stripe failure posts a
  `reversal`. Refunds made in the Stripe dashboard arrive as `charge.refunded` and are booked the
  same way. A refund that fails *after* Stripe accepted it (`refund.failed`, or `refund.updated` to
  `failed` or `canceled`) is reversed by the webhook, once (T25), whichever way it was booked.
- **Disputes:** `charge.dispute.created` posts `dispute`.
- **Auto-recharge (T12):** `save_card` on a top-up keeps the card. With a rule (`PUT
  /v1/recharge`), a cron run each minute charges accounts below their threshold off-session and
  posts `topup` (memo `auto-recharge`). 3 a day, deposit caps, never frozen accounts or agent
  browsers; a refusal pauses the rule (`src/ledger/recharge.js`).
- **Keep from the siblings:** the existing limits ($5–$1,000; $20 per payment in an account's first
  week) and the `LAUNCH_APPROVED` gate.
- **Tests:** a fake Stripe transport (`env.STRIPE_FETCH`, as DBA does) and signed webhook payloads.
  A live-mode check uses Stripe test mode keys.

### 4.6 Idempotency

- **Every write requires an `Idempotency-Key` header**; without it the request gets `400
  idempotency_key_required`.
- The key is scoped to the principal (the user, the service or the operator), and the stored
  request hash travels with it.
- **Replay** of the same key with the same body returns the stored response and posts nothing. The
  same key with a different body gets `409 idempotency_key_reused`, matching DBA
  `spec/conventions.md`.
- **Webhooks** use Stripe's object ids (session, refund, dispute) as keys.
- **Settlement keys** come from the client and are persisted locally before the first attempt, so
  retries reuse them.

### 4.7 Security

- **Users** authenticate with DBA credentials only (`Authorization: DBA` + DPoP, or a DBA bearer
  access token for tally's audience), using the vendored `@devicebasedauth/verify` as the siblings
  do. The ledger owner is the credential's `acct`. tally becomes a DBA first-party audience with
  actions `tally:statement:read`, `tally:account:read` (the joined-view summary), `tally:topup`,
  `tally:allowance:write`, `tally:transfer:write` and `tally:admin` (§8.0). Each route decides its one action offline; a grant that needs an online
  decision (gates, step-up, use counts) is refused, because tally does not call DBA per request.
- **Services** each get their own key, `tly_<service>_<random>`. Only its hash is stored, and it is
  rotatable. A key can only post `settle`, `withdraw` and `service_credit` on its own `hold:*:S`
  and `revenue:S`, and read lease state for its own holds. Services call tally over a Cloudflare
  **service binding**, so there is no public hop and no Worker request charge; the key still
  authenticates. A public HTTPS route exists for local development. Using DBA workload credentials
  instead would make tally depend on DBA being up for every settlement (§9 Q9).
- **Operator** routes (opening balances, reversals, refunds, freezes, service registration) need
  the operator's DBA credential (account `OPERATOR_ACCOUNT`, action `tally:admin`) *and* the
  separate operator key in `X-Operator-Key`, *and* a recent sign-in: a DBA confirmation
  (`DBA-Confirmation`, DBA spec/credential.md §9) that the owner's gates approved within
  `OPERATOR_RECENT_SECONDS` (15 minutes), not by timeout. tally checks it offline. So the owner's
  admin credential is a device credential issued with `confirm` (bearer access tokens cannot carry
  a confirmation). Before an operator session, its device asks DBA to confirm it
  (`POST /api/v1/credentials/{cid}/confirm`).
- **Secrets** never appear in logs or responses. Payment data stays with Stripe; services never see
  it.

### 4.8 No floats

- All arithmetic is integer.
- Card cost is `ceilDiv((credit¢ + 30) × 1000, 971) − credit¢` in integers, replacing the current
  floating-point `grossUp`.
- A lint rule and a test refuse `parseFloat`, `toFixed`, `Math.round` and bare `/` on money values
  in `src/ledger/`.

## 5. API (v1)

**Conventions** (DBA `spec/conventions.md`): `*_microdollars` fields, `{ error, code }` errors,
`402` with `required_microdollars` and a top-up link, opaque `cursor`/`next_cursor`,
`Idempotency-Key` on every write, and `/.well-known/dba-site.json`.

**Public**

| Route | Purpose |
|-------|---------|
| `GET /health` | `{ ok, version, sha }`; `?deep=1` (operator only) also checks that the books sum to zero and that every `balance_after` is consistent |
| `POST /webhooks/stripe` | Stripe signature verified |
| `GET /.well-known/dba-site.json` | discovery (DBA `spec/conventions.md`); `deposit_url` is the statement page |
| `GET /v1/config` | DBA issuer and audience for the statement page |

**User** (DBA credential)

| Route | Purpose |
|-------|---------|
| `GET /v1/dba/summary` | The account summary in the shape DBA's joined view reads from every site (DBA `todo/joined_accounts.md` §5.2), plus `allowances` per service. Action `tally:account:read`. It also accepts DBA's `joined-view` service token, if that token lives at most 5 minutes and allows nothing else. Discovery advertises it (`summary_url`, `service_tokens: ["joined-view"]`). Free |
| `GET /v1/statement?cursor=` | `{ account, balance_microdollars, refundable_microdollars, holds: [{ service, held, leased, lease_expires_at, withdrawal_pending, rule }], history: [...], next_cursor }` |
| `GET /v1/export?cursor=` | The caller's data: [EXPORT.md](EXPORT.md) |
| `PUT`/`DELETE /v1/recharge` `{ below_microdollars, amount_microdollars }` | Sets auto-recharge (§4.5; `409 no_saved_card`), or turns it off and deletes the saved card at Stripe |
| `POST /v1/topups` `{ credit_microdollars, return_url, save_card? }` | Checkout URL. One an agent browser starts (Web Bot Auth headers or a Cloudflare verified bot) counts against `AGENT_TOPUP_DAILY_MICRODOLLARS` ($50) per 24 hours, started or paid; past it, `403 agent_topup_cap`. Its memo and the statement's `agent_topups` name the agent (B7). `save_card` keeps the card (§4.5) |
| `POST /v1/allowances/{service}` `{ amount_microdollars }` | allocate |
| `POST /v1/allowances/{service}/withdraw` `{ amount_microdollars }` | withdraw (lease-gated) |
| `POST /v1/allowances/move` `{ from, to, amount_microdollars }` | move between one's own holds |
| `PUT /v1/allowances/{service}/rule` `{ refill_to, when_below, max_per_month }` | auto-allowance rule |
| `POST /v1/transfers` `{ to, amount_microdollars, memo }` | user → user |

**Service** (service key)

| Route | Purpose |
|-------|---------|
| `POST /v1/service/leases` `{ account, want_microdollars }` | sync: applies the auto rule if needed; returns hold, lease, `withdrawal_pending` |
| `POST /v1/service/settlements` `[{ account, amount_microdollars, settlement_id, lease_want, ack_withdrawal }]` | **batch of users in one request**; per-user result |
| `POST /v1/service/credits` `{ account, amount_microdollars, reason, into? }` | `service_credit`; `into: "allowance"` pays `hold:<account>:<service>` instead of the balance |
| `GET /v1/service/accounts/{acct}` | lease state and `topups_12mo_microdollars` (T13) |
| `POST /v1/service/signups` `{ account, credit_microdollars, return_url }` | Paid sign-up (T14): a Checkout for an account tally has never seen; the webhook books the top-up and moves the whole credit into `hold:<account>:<service>` in the same transaction |

Settlement batches need no `Idempotency-Key` header: each item's `settlement_id` is its key.

**Operator**

`POST /v1/admin/opening`, `POST /v1/admin/reversals`, `POST /v1/admin/refunds`,
`POST /v1/admin/freeze`, `GET|POST /v1/admin/services` (list; register a service, rotate its key,
suspend it, set settlement defaults; the key is shown once), `GET /v1/admin/books` (trial balance
and checks), `GET /v1/admin/txns/{id}`, and `GET /v1/admin/export?part=balances|journal&cursor=`:
the whole book in pages that make one snapshot (each page names `as_of_seq`, and its cursor keeps
it). `balances` gives every account's balance as of that point; `journal` gives every transaction
with its entries, oldest first. It holds every account id and balance: it goes to the operator
only, never to git. `GET /v1/admin/archives?verify=1`: the R2 copies (T20).

**Local only** (`ENVIRONMENT=local`): `POST /v1/dev/topups` credits the caller without Stripe.

**Front end:** a small no-bundler page shows the statement, top-up, allowances and rules, with DBA
sign-in through DBA's browser SDK. It is also Stripe Checkout's return page.

## 6. Client library (`packages/client`, vendored by each service)

The library is plain JS with JSDoc and a `.d.ts` for SubEtha. Siblings vendor it unmodified into
`src/vendor/tally/` with a sync script, as they already vendor DBA's verifier.

```js
const meter = createMeter({
  service: 'cronly', ledger: { fetch: env.TALLY.fetch, key: env.TALLY_KEY },
  storage,           // adapter over the service's own account DO storage (KV or SQL)
  policy: { settleCount: 1000, settleAmount: 10_000, settleMaxAgeMs: 86_400_000,
            leaseWant: 50_000, retry: { attempts: 6, baseMs: 200 } } });

await meter.authorize(acct, price)            // reserve+commit; one local write
const r = await meter.reserve(acct, max)      // cronly/DBA "hold the maximum first"
await meter.commit(r, actual); await meter.release(r)
await meter.state(acct)                       // leased, consumed, remaining, expires_at
await meter.flush(acct | undefined)           // settle; called from the DO alarm

// Inside the service's own storage transaction: never calls tally.
const local = localMeter({ storage: tx })
const r = await local.reserve(acct, max, { id })   // or { ok: false, code: 'lease_short' }
await local.commit(r, actual)                      // lands in the same commit as the action
// On lease_short: leave the transaction, `await meter.ensure(acct, required)`, try again.
```

- **Inside a transaction:** a service whose money code runs inside a storage transaction (Cronly's
  `AccountDO`) uses `localMeter` on that transaction, so the charge and the action's own state
  commit together. It never waits on the network inside a transaction. `reserve` takes an optional
  `id`, so a replayed request finds its reservation instead of holding twice.

- **Local metering:** an action writes the consumption in the same storage transaction as the
  action's own state. That is one local row, which replaces the balance write each service makes
  today. No ledger call happens per action.
- **Fail closed:** `authorize` and `reserve` succeed only if
  `consumed + reserved + price ≤ leased` and `now < expires_at`. Otherwise the library tries one
  settle-and-renew. If the ledger cannot be reached, or the user's hold and rule cannot cover the
  price, the call returns `{ ok: false, code: 'allowance_exhausted' | 'ledger_unavailable',
  required_microdollars }`. The service answers 402 or 503 and **does not serve**.
- **Retries:** settlement ids are persisted before the first attempt. Retries use exponential
  backoff with jitter, from the DO alarm. Settlement batches many users into one request.
- **Withdrawals:** when the ledger reports `withdrawal_pending`, the client settles at once and
  acknowledges.
- **Units:** sub-µ$ accrual (SubEtha's nano-dollars) and Hashbin's cents stay inside each service.
  The meter takes integer µ$ only.

## 7. Breakeven and overhead

**Interpretation** (§9 Q4 asks you to confirm it): the ledger adds no per-action cost. Its cost is
paid once per settlement. That cost is either:

- **(a) proportional:** at most `S / settle_amount` of revenue, which goes into each action's
  worst-case cost; or
- **(b) a fixed overhead per active (user, service) pair per `settle_max_age`,** for settlements
  that fire on age or withdrawal before reaching `settle_amount`.

**Cost of one settlement, S.** This is worst case per user in a batch, at DBA's rates, with one
retry. The row count is measured (`src/costs.js`, checked by `src/costs.test.js` on the real
schema): Cloudflare bills each changed row plus one per index on its table.

| Component | µ$ |
|-----------|---:|
| tally Worker request (a service-binding call is counted at full price, to be safe) | 0.30 |
| `LedgerDO` request | 0.15 |
| Rows written: transaction 4 (row and 3 indexes), 2 entries at 3, the lease row twice at 2, the settlement id 2 | 16 |
| CPU ≈ 2 ms | 0.04 |
| A retry after a lost answer: request, object and CPU only (the settlement id replays; 0 rows) | 0.47 |
| Service side: meter state and the pending settlement id (2 rows) | 2 |
| **S (rounded up)** | **19** |

The estimate before measuring was 21 µ$, counting 8 rows and doubling the whole attempt for a
retry. The services priced against 21, which still covers S, so the term below keeps 21 and
leaves 2 µ$ of room. Other operations measured the same way: a lease that refills the hold from an
auto-allowance rule writes 14 rows, and a `service_credit` 12.

With the defaults:

- **Proportional overhead** ≤ 21 / 10,000 = **0.21% of revenue** (measured S is 19). Every price gets
  `+ ceil(price × 0.0021)` in its worst-case cost, which is 0 µ$ for nearly every price listed
  above.
- **Fixed overhead** ≤ 21 µ$ per active user and service per day, which is at most **$0.00063 a
  month** for each pair.
- **Storage** is about 0.5 KB per settlement kept forever, ≈ 0.1 µ$ a month (T20).
- **Lower per-action cost:** today SubEtha's publisher charge and Cronly's per-run entry each write
  a ledger entry per action (SubEtha's comment estimates ~14 µ$). Moving those to the local meter
  *reduces* per-action cost.

Phase 2 recomputes each service's floor test with this term and records the figures in that
service's pricing doc and here.

- **Cronly (2026-12-09):** floor `p × 0.92 ≥ 1.5 × (ceil(cost) + ceil(p × 21 / 10,000))`. The
  meter adds two row writes to a run's worst case (35, so the run bound is 50 µ$). The lowest
  passing prices: HTTP run 84 (was 79), read 23 (21), DBA-authorized job run 102 (it was the
  change price, 100, which stays), DBA job proof 22 (20), DBA decision 59 (58), site event 53
  (51), account event 71 (69). The tally term is 1 µ$ for every price below 477 µ$. Details are in
  cronly's `docs/business/pricing.md`.
- **DBA (2026-12-09):** the same floor. The meter adds one row write to every operation (its state
  row), and a paid sign-up's completion one more. DBA registers for weekly settlement and 30-day
  leases, so a settlement (about four rows and one tally request per account) runs in the
  account's alarm and is not counted per operation. Every price is now at its floor: issue 93 (was
  89), renew 27 (25), decision 18 (15), read 12 (9), token 12 (9), login 18 (15), gate 25 (22),
  address list 245 (242), and the others 2–4 µ$ higher. Details are in DBA's
  `docs/business/pricing.md`.
- **SubEtha (2026-12-09):** SubEtha keeps its own floor (every SKU at least a 15% margin at every
  tier), with tally's term added: every SKU passes after the 0.21% proportional share. A direct
  account charge (`site_event`) also writes four rows when it draws on the meter: the pool entry,
  its balance and ref rows, and the meter state. That put it at 7%, so it went from 44 to 49 µ$.
  Publishes and deliveries draw through topic leases and reservations, and pay the meter's row
  writes once per lease or reservation. The 4.5% + $0.35 top-up fee is gone (Q3). Details are in
  SubEtha's `pricing/costs.yaml` and `docs/pricing.md`.
- **hashbin (2026-12-09):** prices unchanged. Hashbin's floors are computed on kept revenue
  (`revenueKept` 0.92); the 8% it sets aside paid card fees, which tally now adds on top. Every
  charge reaches tally as whole cents (1¢ = 10,000 µ$), so tally's share is at most
  `ceil(p × 21 / 10,000)` plus two meter row writes: 23 µ$ on 1¢ (0.23%), well inside the 8%.
  hashbin's `src/services/tally-overhead.test.js` checks this from 1¢ to $10,000 (hashbin 3f3d0f6).
  Downloads go through a float that draws one whole cent at a time. Hashbin registers like DBA:
  weekly settlement and 30-day leases.

## 8. Migration plan

**Order and why**

| Step | Service | Why here |
|------|---------|----------|
| 1 | **Cronly** | Simplest: µ$ already, hold/settle already, one Stripe flow, no transfers, refunds or auto top-up |
| 2 | **DBA** | Already in µ$ and aggregated; its joined view can then read balances from tally |
| 3 | **Hashbin** | Cents, many debit sites, alias escrow, donations, a second Worker |
| 4 | **SubEtha** | TypeScript; auto-recharge, tiers, disputes, invites, organisations, nano-dollars |

**Step 0 (prerequisite, a DBA PR):** register tally as a first-party audience with its actions
(§4.7; STATUS L2).
This changes no money code.

**Every service goes through the same steps:**

1. **Freeze and drain.** Pause new deposits. Let holds settle or expire.
2. **Record balances.** Use an admin export of every account's balance and in-flight holds, mapped
   to DBA `acct` through the service's DBA link table. The export goes to the operator only, never
   to git. Accounts with no DBA link are listed for the owner to decide on (§9 Q5, Q10).
3. **Post opening entries.** Post `opening:S → user:acct` with the service's balance, keyed
   `opening:S:<local id>` so a rerun posts nothing. Reconcile: the sum of the openings equals the
   service's total, and the trial balance sums to zero.
4. **Switch over.**
   - Bind `TALLY` and `TALLY_KEY`.
   - Replace balance checks, debits and holds with `meter.authorize` / `reserve` / `commit`.
   - Replace deposit links with tally's top-up page.
   - Have the service's `dba-summary` read meter state.
   - The 402 body points to tally.
5. **Delete.** Remove:
   - the balance fields, ledger and history storage;
   - deposit, checkout and webhook routes;
   - local `dev-deposit` (tally provides one);
   - Stripe secrets and the `stripe` dependency;
   - billing UI.

   Retire storage with a DO or D1 migration.
6. **Breakeven.** Re-run the floor test with the §7 term. Document the price and overhead figures.
7. **Test.** Run the service's own tests. Then run an end-to-end check against a local tally
   (`wrangler dev` for both): top up → allowance → actions → settlement → statement.
8. **Ship.** Open a separate branch and PR in that repo. Never push to `main`; each repo's `main`
   deploys production. (Cronly was the exception: the owner had it pushed to `main`.)

**Per-service specifics**

- **Cronly**
  - **Mapping:** `reserve` and `settle` in `ledger.js` map to `meter.reserve` / `commit` /
    `release`. Expired local holds are committed in full, as today.
  - **Moves into meter commits:** the JS daily-activation charge, prose holds and DBA online-check
    holds.
  - **Stays local:** job, key and credential budgets and the spend summaries. They are
    authorisation and analytics, not balances. They feed the cost monitor.
  - **Removed:** `payments.js`, deposit receipts, `ledger-history.js`, and the money part of
    `account-money.js`.
  - **Account closure:** no longer needs a zero balance. A Cronly account holds no money; at most
    the user withdraws the hold.
- **DBA**
  - **Mapping:** daily aggregates become meter commits. Broker or operator-payer holds become
    `meter.reserve` with the same 15-minute charge-in-full expiry.
  - **Third-party payers:** audiences that pay for decisions are their owners' `hold:acct:dba`.
  - **Operator payer:** `OPERATOR_ACCOUNT` (and the sites' own DBA fees) is funded by
    `service_credit` from revenue.
  - **Joined view:** J1–J3 balances are replaced by one tally statement call. J4 transfers are
    replaced by tally transfers, so D5 and D19 close as superseded.
  - **Paid sign-up** (`kind: signup` payments create an `acct_` account) needs a new flow
    (§9 Q14).
- **Hashbin**
  - **Units:** keep cents internally and convert at the meter boundary (× 10,000).
  - **Mapping:** all `debitBalance` call sites, personal aliases' direct balance writes and the
    download float become meter calls.
  - **Alias escrow** becomes a meter reservation. A sale is `settle(price)` then
    `service_credit(price − fee)` to the seller.
  - **Compensating "deposits"** (`undoDebit`) become `meter.refund`: unsettled consumption goes back
    to the lease locally, and any part already settled returns by `service_credit`.
  - **Donations** need a decision (§9 Q11).
  - **Fixes on the way:** the webhook double-credit gap disappears with the webhook.
  - **Terms:** they say no refunds and no transfers, and need changing (§9 Q6).
- **SubEtha**
  - **Mapping:** the `Ledger` and `AccountDO` money become the meter. Topic leases draw from the
    meter.
  - **Removed:** `stripe.ts`, `payments.ts`, auto-recharge, dispute handling, the D1
    `ledger_journal`, `stripe_events`, `stripe_payments` and the nightly reconcile.
  - **Funded invites:** become `settle` (inviter) + `service_credit` (joiner), and the unclaimed
    part is returned by `service_credit`.
  - **Still to decide:** tiers (§9 Q13) and organisation accounts (§9 Q10). Auto-recharge
    (Q12) is tally's (T12).
  - **Fee model:** the withheld top-up fee disappears (§9 Q3).

## 9. Open questions

**All answered (2026-12-09):** the decisions are T1–T23 in [DECISIONS.md](DECISIONS.md). The
questions are kept below for the reasoning behind each one.

1. **Storage engine (blocking).** May I use plain SQL append-only tables in a SQLite Durable Object
   instead of Postgres?
   - **Why:** it is the same design on the stack every service already uses.
   - **Rejected options** (detail goes in `docs/DECISIONS.md`):
     - TigerBeetle needs its own replicated servers, and its client cannot run in Workers.
     - Formance and Blnk are Go services that need Postgres (and Redis for Blnk) hosted off
       Cloudflare.
     - Postgres itself would mean a hosted provider plus Hyperdrive.
2. **Domain (blocking).** Where does tally live? For example `tally.devicebasedauth.org`, or its
   own domain. It becomes a DBA audience name and a Stripe return URL.
3. **Top-up fee model (blocking).** Should the card cost be added on top as a non-refundable line,
   as DBA, Cronly and Hashbin do now? SubEtha instead withholds 4.5% + $0.35 and counts it as
   revenue toward its fixed costs.
   - **Recommendation:** add it on top.
   - **Consequence:** SubEtha's break-even must then come from its action prices alone.
4. **Breakeven rule (blocking).** Is §7 the right reading of "at least breakeven minus a fixed
   overhead"? Should the existing floors stay as they are, adding only the ledger term? Those floors
   are `price × 0.92 ≥ 1.5 × cost` in three repos and a 15% margin in SubEtha.
   - **Recommendation:** yes, and keep the existing floors.
5. **"I'm the only user" (blocking).** DBA's `AGENTS.md` says "Production has real customers and
   money", and payments are open on DBA. Are there other users' balances on any service?
   - **If yes:** the plan migrates them the same way if they have a DBA link. Unlinked ones need a
     decision.
6. **Refunds.** Who may start one: the operator only (admin route, plus Stripe-dashboard refunds
   picked up by the webhook), or users through a self-service route?
   - Hashbin's Terms promise no refunds; DBA's and Cronly's promise refunds on request less the
     card cost.
   - **Recommendation:** operator only for now, with Terms aligned later (legal).
7. **Transfers.** Your brief says user to user. DBA's D19 proposed same-person only, a 7-day hold on
   new deposits, and $1 minimum / $500 per day.
   - **Recommendation:** user to user, a configurable new-deposit hold (default 7 days) and a daily
     limit (default $500).
   - **Which balance:** transfers come from the balance, not from holds.
8. **Lease defaults.**
   - Proposed: lease TTL 24 h; settle triggers of 1,000 actions, 1¢, or 24 h.
   - **Trade-off:** a ledger outage longer than the TTL stops service for that user. A withdrawal
     from an active service's hold can wait until its next settlement.
9. **Service credentials.** Per-service secret keys over service bindings (recommended), or DBA
   workload credentials? The latter makes every settlement depend on DBA being up.
10. **DBA identity required to pay.** Hashbin and Cronly users are Clerk-first, so paying would
    require a DBA link. SubEtha's Clerk **organisation** accounts cannot own ledger accounts:
    should they be dropped, or should an individual DBA identity pay?
11. **Hashbin donations** are anonymous card payments for someone else's content. Drop them, or
    require the donor to be a DBA user, who allocates to a Hashbin hold like any other spend?
12. **SubEtha auto-recharge** (a saved card, charged off-session). Keep it as a tally feature
    (saved payment methods, at most 3 a day), or drop it?
    - **Note:** the auto-*allowance* rule (balance → hold) is separate and is in scope either way.
13. **SubEtha volume tiers and the earlier DBA decisions.**
    - **Tiers** are based on 12-month top-up totals. Should tally expose `topups_12mo` to services,
      or should the tiers go?
    - **D5 and D19:** confirm that tally supersedes DBA D5 (separate balances) and D19
      (transfers).
14. **DBA paid sign-up.** Proposed: DBA reserves the `acct_` id and sends the payer to tally's
    checkout for that identity. The account activates when its DBA hold is funded.
15. **Stripe.** One tally webhook and products in the shared account, then the old per-site
    products are archived. Is that OK?
16. **Opening balances.** Are they refundable? They have no linked payment.
    - **Recommendation:** non-refundable `opening` credit.
17. **GitHub access for Phase 2.** This session can push only to `curtcox/tally`. The service PRs
    need push access to the other four repos, which I will request when Phase 2 starts.
18. **Chargeback shortfall.** It is booked to `stripe:fees` as a loss, and the account is frozen
    for transfers and refunds until it is repaid by top-up. Is that OK?
19. **Client distribution.** The plan vendors the client into each repo, as the DBA verifier is.
    Would you rather publish it as an npm package?
20. **Retention.** Keep every entry forever in the DO, or archive entries older than 13 months to
    R2 as signed monthly files, keeping balances and the hash chain in the DO?

## 10. Phase 1 work order (after review)

**Done (2026-12-09)**, in this order with two departures. The concurrency tests against the real
runtime are `scripts/e2e-local.mjs`, which drives `wrangler dev --local` (workerd and its SQLite
Durable Object), rather than a separate workerd test pool. The measured `OPERATIONS` count (§7)
waits for the first service on tally. Each step is a small commit on this repo.

1. Scaffold: `package.json`, `wrangler.toml` and `wrangler.local.toml`, ESLint, Vitest, the
   file-size check and hook, CI and deploy workflows, `AGENTS.md`/`CLAUDE.md`, `STATUS.md`.
2. `docs/DECISIONS.md`: the engine choice (Q1) and the other answers.
3. Money primitives: integer helpers and `ceilDiv`. Write the posting rules as pure functions with a
   unit test per rule.
4. `LedgerDO` schema and append-only triggers. Write a node:sqlite storage adapter for tests;
   Node 22's built-in SQLite works here.
5. Property tests with **fast-check** (a new dev dependency; no sibling has a property library). On
   random sequences they check:
   - the books always sum to zero;
   - no constrained balance goes negative;
   - `balance_after` always equals `SUM`;
   - replaying any request with the same key changes nothing.
6. Idempotency, auth (the vendored DBA verifier and service keys) and the API routes with their
   access table.
7. Leases, withdrawals and auto-allowance rules. Concurrency tests: concurrent settlements,
   withdrawals and transfers on one hold or account, at the DO level, plus a workerd-pool test
   against the real runtime.
8. Stripe: Checkout, webhook, refunds, disputes, with a fake transport and test-mode keys.
9. The client library, with its own tests: fail closed, retries, batching and withdrawal
   acknowledgement.
10. End-to-end: top up → allowance → local metering → settlement → statement, against
    `wrangler dev`.
11. Statement page, `/health`, discovery document. Update this plan.
