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
