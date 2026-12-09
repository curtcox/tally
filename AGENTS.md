# Working in this repository

This guide is for coding agents and new contributors. `CLAUDE.md` points here, so keep this file
current instead of copying it.

tally is the shared double-entry ledger for the owner's pay-as-you-go services: devicebasedauth.org
(DBA), hashbin.org, cronly.org and subetha.us. It holds every user's balance and allowances. It is
the only component that talks to Stripe. Services meter actions locally against a leased allowance
and settle with tally in batches.

It runs on Cloudflare Workers, with the whole book in one SQLite-backed Durable Object. It is a
sibling of `../device-based-auth`, `../hashbin.org`, `../cronly` and `../subetha`. When in doubt
about a convention, do what those repos do.

## Start here

| Question | Answer lives in |
|----------|-----------------|
| What is done, what is left? | [`STATUS.md`](STATUS.md) |
| Design, API, migration plan | [`docs/PLAN.md`](docs/PLAN.md) |
| Why it was built this way | [`docs/DECISIONS.md`](docs/DECISIONS.md) |
| Putting a new service on the ledger | [`docs/ADDING_A_SERVICE.md`](docs/ADDING_A_SERVICE.md) |

## Repository map

```
src/index.js              Worker entry: API_ROUTES (the only dispatch table), auth, error envelope
src/api/                  Route handlers (user, service, operator, Stripe webhook, health)
src/ledger/               Pure ledger code: money.js (integer helpers), accounts.js (ids and types),
                          rules.js (posting rules), schema.js (SQL and append-only triggers),
                          book.js (posting engine), allowances.js (leases, withdrawals, auto rules),
                          payments.js (top-ups, refunds, disputes), queries.js (statements, books)
src/durable-objects/      LedgerDO: the one object that owns the book
src/auth/                 DBA credentials, service keys, operator, local-dev principals, agent browsers
src/payments/             stripe.js (Stripe REST over fetch, webhook signatures), recharge.js (auto-recharge run)
src/archive/r2.js         Monthly archive files in R2, chained by SHA-256 (a copy; nothing is deleted)
src/vendor/devicebasedauth/  Unmodified copy of @devicebasedauth/verify, pinned by hash (see its README)
packages/client/          @tally/client: the meter services vendor into src/vendor/tally/
test/                     End-to-end test (in process); scripts/e2e-local.mjs runs it against wrangler dev
test-utils/               node:sqlite storage adapter, test LedgerDO and Worker env, fake Stripe, fake DBA issuer
frontend/                 Statement page (no framework, no bundler); frontend/vendor/ holds DBA's browser SDK
```

## Commands

Node 22+, then `npm install` (`.npmrc` sets `legacy-peer-deps`).

| Command | Use it for |
|---------|-----------|
| `npm test` | Unit, rule, property, concurrency and end-to-end tests (Vitest). Run before every commit. |
| `npm run lint` | ESLint; it must be clean. |
| `npm run check:file-sizes` | Per-type file size limits (also run by the pre-push hook and CI). |
| `npm run dev:local` | Local Worker at http://localhost:8790. `Authorization: LocalDev <acct>`, `LocalService <service>`, `POST /v1/dev/topups`. |
| `npm run test:e2e` | Starts `wrangler dev --local` and runs top-up → allowance → metering → settlement → statement against it. |
| `npm run client:sync -- ../cronly/src/vendor/tally` | Copy the client library into a service, unmodified. |

Pushing to `main` deploys production once the repository variable `TALLY_DEPLOY_ENABLED` is
`true`. This is money code: keep `main` green.

## Ledger rules (never break these)

- **Double-entry and append-only.** Every transaction's entries sum to zero. SQL triggers refuse
  `UPDATE` and `DELETE` on `txns`, `entries`, `idempotency`, `payments` and `refunds`. Fix a
  mistake with a `reversal` or a compensating posting, never by editing.
- **Integer micro-dollars only.** No floats, `parseFloat`, `toFixed` or `/` on money. Use the
  helpers in `src/ledger/money.js` (`ceilDiv`, `mulDivCeil`, `assertAmount`). A test scans
  `src/ledger/` for these.
- **Every write needs an `Idempotency-Key`.** It is stored with the request hash in the same SQLite
  transaction as the posting. The same key and body replays the stored response. The same key with
  another body gets 409.
- **Posting rules live in `src/ledger/rules.js` only.** Each kind says which account types it
  moves between and who may post it. Closed loop: only `refund` and `dispute` move money from a
  user to `stripe:clearing`, and nothing moves money out of `revenue:`. A new kind needs a unit
  test, a property-test case and an entry in `docs/PLAN.md` §4.3.
- **Constrained accounts never go negative:** `user:`, `hold:` and `revenue:`.
- **Services only touch their own `hold:*:<service>` and `revenue:<service>`.** The service key
  decides which service is asking; the request body never does.
- **Async work stays outside the Durable Object's transactions.** Stripe calls and DBA
  verification run in the Worker. LedgerDO methods are synchronous and run inside one
  `transactionSync`.

## Conventions

- **JavaScript:** ES modules, JSDoc on exported functions. Files are kebab-case and classes
  PascalCase. Comments explain *why*.
- **Tests sit beside the code** as `name.test.js`. LedgerDO tests run the real SQL schema on
  `node:sqlite` (`test-utils/sqlite-storage.js`).
- **Every API route declares its access** in `API_ROUTES` (`src/index.js`): `PUBLIC`, `USER`,
  `SERVICE`, `OPERATOR` or `LOCAL`. A test fails for any undeclared route.
- **Errors** are JSON `{ error, code, ... }` with the right HTTP status. A balance refusal is `402`
  with `required_microdollars` and a `topup_url`.
- **Money fields** are `*_microdollars` (DBA `spec/conventions.md`).
- **File sizes:** source 32 KiB, prose 48 KiB and so on (`RULES` in
  `scripts/check-file-sizes.mjs`). Never raise the baseline to make the check pass.
- **Secrets** never appear in logs, responses or the repo. Never commit balances or account ids
  from production: these repos are public.

## Plans and status

- STATUS rows have stable IDs: `T…` decisions (in `docs/DECISIONS.md`), `L…` launch blockers and
  `B…` backlog. Reference them in commits.
- A change that finishes, starts or discovers an item updates its row in the same commit.

## Ecosystem principles

This repository is part of the 256t ecosystem and follows
[PRINCIPLES.md](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/blob/main/PRINCIPLES.md).
Where these instructions and the principles disagree, the principles win unless a deviation below
says otherwise. Do not add an undeclared deviation: if a task needs one, ask the owner, and record
it here once approved (PRINCIPLES.md §13).

### Deviations

From the first audit against the default branch on 2026-12-09. Each entry is backed by evidence in
this repository; rules not yet checked are listed separately. Remove an entry when it is fixed.

- **§4.2.2a** A top-up adds only the card cost (`src/ledger/money.js` `cardCostCents`, DECISIONS
  T3). There is no top-up fee for fixed costs, and tally's own fixed costs are not published. Plan:
  publish each service's fixed costs and tally's, and add a top-up fee on top of the card cost,
  set from those published fixed costs (§4.2.2a).
- **§3.1.1** Users have no complete, documented export. `GET /v1/statement` returns only the latest
  20 payments (`src/ledger/queries.js`), and the full export, `GET /v1/admin/export`, is
  operator-only. Plan: a user `GET /v1/export` covering balance, holds, rules,
  leases, payments, refunds, transfers and history, with a documented schema.
- **§4.3.1, §4.3.2** No loss budget or provider alerts are documented. Fee shortfalls and refund or
  dispute shortfalls are booked to `stripe:fees`, which may go negative without bound
  (`src/ledger/accounts.js`, `src/ledger/payments.js`). Plan: state a loss budget, add Stripe and
  Cloudflare alerts, and refuse or alert when `stripe:fees` passes it.
- **§3.3.2** Stripe is not behind a payment-provider adapter. `src/api/user.js` calls Stripe
  directly, and Stripe names are built into the ledger (`stripe:clearing`, `stripe:fees`,
  `system:stripe`). Plan: add a payments provider interface with provider-neutral account names
  (owner to decide).
- **§3.3.1** The ledger API and the lease/settlement protocol have no written spec and no
  conformance vectors; they exist only as tables in `docs/PLAN.md`. Plan: a `spec/` directory with
  vectors that `@tally/client` and the service tests both run.
- **§3.3.3, §2.3** There is no self-hosting guide or runbook for running a tally of your own
  (`docs/ADDING_A_SERVICE.md` covers moving a service onto this one). Local mode conforms. Plan:
  write the guide.
- **§4.1.6, §4.2.4** There is no machine-readable prices endpoint. The card-cost rule is
  hard-coded, not generated from a cost file. Plan: add a cost file and a labeled prices endpoint.
- **§4.1.7** Nothing reconciles meters against the invoice. The per-operation costs, settlement
  included, are measured into `src/costs.js` by row counts on the real schema, but have not been
  checked against a bill. Plan: schedule monthly reconciliation against the Cloudflare invoice.
- **§4.3.3, §4.3.4, §4.3.5** There is no reserve target and no review log. Books exist only on the
  operator-only `GET /v1/admin/books`. Plan: a reserve model (excluding user balances), published
  aggregate books and a review log.
- **§10.1, §10.4** There is no privacy or disclosure page. The statement page does not say that
  Stripe receives the account id, or that services can read a user's 12-month top-up total.
  Retention ("every entry kept") appears only in DECISIONS.md. Plan: add a disclosure.

Not yet audited: §2.2, §2.4, §3.1.1a, §8.3.2 (versioning of `@tally/client`), §9.3, §10.2.
