# Putting a service on tally

This is how a first-party service starts keeping its users' money in tally instead of its own
ledger. It is drawn from the four moves made in Phase 2: cronly (282c137), devicebasedauth.org
(1d47082), hashbin.org (874f87a) and subetha.us (9901e97). Their code is the best reference; this
page says what they have in common and where they differ. The design is in
[`PLAN.md`](PLAN.md) §4–§8 and the decisions are in [`DECISIONS.md`](DECISIONS.md).

Only first-party services get a `revenue:` account. A third party building on a service is an
ordinary `user:` account and never talks to tally's service routes.

## 1. What a service gives up and what it keeps

**tally keeps:**
- every user's balance;
- card payments, refunds and disputes (the service drops Stripe entirely);
- the allowance (`hold:<acct>:<service>`) each user gives the service, and the auto-allowance
  rules that refill it;
- the 12-month top-up total, for services with volume tiers (T13).

**The service keeps** everything that isn't money:
- caps, budgets and spend summaries (authorisation and analytics);
- reservations of its own, such as escrow or topic leases;
- prices, and the floor test that guards them;
- the history its users read in its own console, if it wants one.

A service never holds a user's money. It spends a lease on the user's allowance, metered locally
by `@tally/client`, and settles what it spent in batches.

## 2. Identity: who pays

Paying needs a devicebasedauth.org (DBA) identity (T10). The tally account is the credential's
`acct` claim, unchanged. Ids are opaque; the public issuer currently uses `user_` ids.

- **A service built on DBA accounts** (cronly, DBA itself) uses the account id directly.
- **A service with its own accounts** (hashbin, subetha) pays from the DBA account linked to the
  local one, through its DBA link table. With no link, paid work is refused with a message that
  says to link an identity.
- **A shared account** (subetha's Clerk organisations) is paid for by the one identity linked to
  it.
- **Local mode** may use a fixed, predictable id such as `local_<local id>`, so tests and dev
  bootstraps never depend on a link.

When the payer changes (link or unlink), give back the old payer's unspent pool first, then forget
the cached payer. subetha's `payerChanged(before)` shows the order.

## 3. Register the service (operator)

```bash
curl -X POST https://tally.devicebasedauth.org/v1/admin/services \
  -H "Authorization: DBA <owner credential with tally:admin>" -H "DPoP: <proof>" \
  -H "DBA-Confirmation: <confirmation from the last 15 minutes>" -H "X-Operator-Key: $OPERATOR_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"id":"<service>","name":"<service>.org","settings":{"settle_max_age_ms":604800000,"lease_ttl_ms":2592000000}}'
```

- The response holds `service_key` (`tly_<service>_…`) **once**: tally keeps only its hash. Store
  it as the service's Worker secret (`TALLY_KEY`, or a prefixed name if the repo has a naming
  scheme, as DBA and hashbin do). Rotate with `"rotate_key": true`.
- Registering creates `revenue:<service>` and `opening:<service>`. Nothing else does.
- **Settings** (all optional; defaults in `src/ledger/services.js`): `settle_count`,
  `settle_amount`, `settle_max_age_ms`, `lease_ttl_ms`, `withdrawal_grace_ms`. They reach the
  client on every sync. Daily settlement suits services with many small charges per user (cronly,
  subetha topic leases). Weekly settlement with 30-day leases (DBA, hashbin) suits services whose
  users act rarely: a settlement then costs less than the charges it covers.

Locally (`npm run dev:local`, http://localhost:8790) the same call uses
`Authorization: LocalDev local-operator` and `X-Operator-Key: local-operator-key-not-secret-0000`.
Put the key in the service's `.dev.vars`.

## 4. Wire the client

1. **Vendor it**, unmodified: `npm run client:sync -- ../<service>/src/vendor/tally`. TypeScript
   services get `index.d.ts` with it. Pin the release tag and SHA-256 hashes in its generated README;
   see the [release procedure](../packages/client/README.md) before changing the copied files.
2. **Reach tally** through a `TALLY` service binding, or `fetch` to an HTTPS `TALLY_ORIGIN`. Allow
   plain http only to localhost, and only in local mode.
3. **Make the meter** in the object that owns the account (its Durable Object), on that object's
   storage:

   ```js
   const meter = createMeter({ service: '<service>', ledger: { fetch, key: env.TALLY_KEY, origin }, storage });
   ```

   With no key or no origin, make every money call fail closed with `ledger_unavailable`. Don't
   fall back to anything.
4. **Charge** each action, choosing by where the money code runs:

   | The action's state is written… | Use | Seen in |
   |---|---|---|
   | inside a storage transaction | `localMeter({ storage: tx })`: `authorize` or `reserve`/`commit`, which never call tally; on `lease_short`, leave the transaction, `await meter.ensure(acct, required)`, and run it again | cronly, DBA |
   | outside a transaction | `meter.authorize` / `reserve` / `commit` / `release` | hashbin |
   | by a local ledger the service wants to keep | a small local pool: before an action, `meter.authorize` the shortfall into the pool; after it, give back what is left (`meter.refund`, then `service_credit`) | subetha |

   `reserve` takes an `id`, so a replayed request finds its reservation instead of holding twice.
5. **Answer a refusal** without serving:
   - `allowance_exhausted`: `402` with `required_microdollars` and `topup_url`
     (`https://tally.devicebasedauth.org/`).
   - `ledger_unavailable`: `503`.
6. **Settle** from the object's alarm: `await meter.flush()`, and set the alarm for the next
   `flush_at` any charge returns (or `meter.nextFlushAt()`).
7. **Give money back** when an action is undone:
   - `meter.refund(acct, amount)` returns what has not been settled yet;
   - the `remainder_microdollars` it reports was settled already: return it with
     `POST /v1/service/credits` (`service_credit`) from the service's revenue. Use a stable
     `Idempotency-Key` and keep it until tally answers; a retry after a lost answer must reuse
     it.
   - `into: "allowance"` (T24) puts the credit in the user's allowance for this service, so it
     can be spent there at once; without it the credit goes to the user's balance.
8. **Pay a user from revenue** (a sale's proceeds, an invite's credit) with `service_credit`
   too. Settle the buyer's charge first (`meter.flush`), so the revenue is there to pay from.
   For credit the user may spend with you but never cash out, add `into: "allowance"` and
   `spend_only: true` (T30). Always return unused reservations into the allowance, not the
   balance, so that tally can mark that part spend-only again.
9. **Show the user's money** from `meter.state(acct).allowance_microdollars` (refresh with
   `meter.refresh` when the user is looking: money added in tally tells the service nothing). Link
   to tally for anything else.
10. **Volume tiers**, if any, read `topups_12mo_microdollars` from
    `GET /v1/service/accounts/<acct>`, only while the service's allowance holds money. An omitted
    total on a successful response revokes sharing: clear the cached total and use the base tier.
    Keep the previous tier when tally can't be reached.

## 5. Delete the old money

Remove, in the same change:
- the balance fields, the ledger and its history storage (retire storage with a DO or D1
  migration; keep tables read-only if old receipts must stay readable, as subetha does);
- deposit, checkout and Stripe webhook routes. Routes that clients call answer `410` with
  `topup_url` (hashbin `deposits_moved`, subetha `money_moved`) rather than vanish;
- auto-recharge (tally's saved-card recharge and auto-allowance rules replace it), nightly Stripe reconciliation, dispute
  handling;
- the local dev deposit (tally's `POST /v1/dev/topups` replaces it; a dev bootstrap may call it);
- Stripe secrets, the `stripe` dependency, and the billing UI. The UI gets a link to tally.
- any withheld top-up fee (T3: tally adds card cost on top, at cost).

Update the service's terms and privacy page: money is kept by tally; refunds and disputes are
handled there.

## 6. Opening balances (operator)

A balance a user held in the service before the move becomes an opening entry in tally (T16:
non-refundable, no linked payment).

1. **Set it aside in the service.** On first run after the move, each account records what it held
   (spendable plus reserved) and stops spending it. Show it to the operator, never in git. Each
   move did this differently: `pre_tally_balance_microdollars` (DBA), `pre_tally_balance_cents`
   (hashbin), `pre_tally_balance_usd_micros` (subetha). Reservations from before the move that
   come back later are absorbed, not credited again.
2. **Post it**, once per account, keyed so a rerun posts nothing:

   ```bash
   curl -X POST …/v1/admin/opening -H … -H "Idempotency-Key: opening:<service>:<local id>" \
     -d '{"service":"<service>","account":"acct_…","amount_microdollars":1230000,"local_ref":"<local id>"}'
   ```

3. **Reconcile:** the openings sum to the service's old total, and `GET /v1/admin/books` sums to
   zero.

Accounts with no DBA link are listed for the owner to decide on.

## 7. Prices

The meter adds cost; re-run the service's floor test with it (PLAN §7):

- **Proportional share:** settlement costs at most 0.21% of revenue, so a price `p` adds
  `ceil(p × 21 / 10,000)` µ$ to its worst-case cost.
- **Row writes:** count what the meter writes per action: one state row for `authorize`, more for
  a reservation or a pool draw. Add them to the cost at the service's row-write rate.
- With cronly's and DBA's floor, a price must satisfy
  `p × 0.92 ≥ 1.5 × (ceil(cost) + ceil(p × 21 / 10,000))`. subetha keeps its own rule (a 15%
  margin at every tier) with the same added terms.

Record the new prices in the service's pricing doc and add a dated bullet to PLAN §7.

## 8. Test

- **Client conformance:** `npm run client:conformance` in tally runs the portable
  [meter vectors](../spec/client-meter.md). Pass an adapter module path to check a compatible
  implementation. These supplement the ledger's [service protocol vectors](../spec/service-protocol.md).
- **Unit:** give the service a fake tally (an in-memory one answering `leases`, `settlements`,
  `credits` and `accounts`; subetha's `test/fake-tally.ts` is a full example) installed through a
  test transport. Test:
  - who pays (linked, unlinked, local mode);
  - fail closed with no key and when tally is down;
  - a refusal gives `402` with `topup_url`;
  - settlement lands once, whatever the order of alarms;
  - credits given back land once, even when tally's answer is lost;
  - the opening set-aside happens once.
- **Local end-to-end** against a real tally: `npm run dev:local` here, register the service, top up
  with `POST /v1/dev/topups`, give an allowance (`POST /v1/allowances/<service>`), run paid actions
  in the service, flush, and check `GET /v1/admin/books` sums to zero and `revenue:<service>` grew.
  cronly's `npm run test:local` does all of this.
- **Browser tests** can run against a small mock tally (subetha's `e2e/mock-tally.mjs`).

## 9. Ship

The owner decides whether it goes to `main` or a PR; every sibling's `main` deploys production.
Before tally is live, a service on tally fails closed in production: paid work is refused, nothing
is charged.

Then, in this repo, in the same commit as the service's move:
- add a task to `TASKS.md`'s Phase 2 section (`npx tasklines add`) with its commit and the owner's remaining steps;
- add its price figures to PLAN §7;
- record any new decision in DECISIONS.

**Owner's steps after the code lands:**
1. Register the service (section 3) and store its key as the service's secret.
2. Post the opening entries (section 6).
3. Delete the service's Stripe secrets, its webhook endpoint and its per-site Stripe products
   (T15).
4. A live check: add $5 in tally, give the service an allowance, use it, and watch it settle on
   the statement.
