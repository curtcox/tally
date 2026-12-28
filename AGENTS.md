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
| What is done, what is left? | [`TASKS.md`](TASKS.md) (see "Work tracking") |
| Design, API, migration plan | [`docs/PLAN.md`](docs/PLAN.md) |
| Why it was built this way | [`docs/DECISIONS.md`](docs/DECISIONS.md) |
| Putting a new service on the ledger | [`docs/ADDING_A_SERVICE.md`](docs/ADDING_A_SERVICE.md) |
| What a user's export holds | [`docs/EXPORT.md`](docs/EXPORT.md) |
| What the bills are, and the proposed top-up fee | [`docs/FIXED_COSTS.md`](docs/FIXED_COSTS.md) |
| Reserve target, published books, price reviews | [`docs/business/reserve.md`](docs/business/reserve.md), [`reviews.md`](docs/business/reviews.md) |
| Bringing production up, in order | [`docs/LAUNCH.md`](docs/LAUNCH.md) |
| Running your own | [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md) |
| What only a person can do, for lack of REST or MCP | [`docs/GAPS.md`](docs/GAPS.md) |
| Service and client-meter conformance vectors | [`spec/service-protocol.md`](spec/service-protocol.md), [`spec/client-meter.md`](spec/client-meter.md) |
| Paid-signup conformance and fake-payment vectors | [`spec/paid-signups.md`](spec/paid-signups.md) |
| Payment adapters and compatibility with existing books | [`docs/PAYMENT_PROVIDERS.md`](docs/PAYMENT_PROVIDERS.md) |
| User HTTP contract and vectors | [`spec/user-protocol.md`](spec/user-protocol.md) |
| What users are told about their data | [`frontend/privacy.html`](frontend/privacy.html); change it with any change to what is stored, shared or kept |

## Repository map

```
src/index.js              Worker entry: API_ROUTES (the only dispatch table), auth, error envelope
src/mcp.js                Stateless user tools delegating to the existing USER routes
src/config.js             Limits (env overrides), DAY_MS, topupsOpen(env)
src/problem-reports.js    Where "Report a problem" sends reports: checks the PROBLEM_REPORTS variable
src/costs.js              Measured SQLite operation row counts and per-settlement cost
src/crypto.js             Constant-time compare and HMAC helpers
src/ledger-client.js      Worker-to-LedgerDO RPC helper and SHA-256 hex digest
src/prices.js             The card cost and top-up fee rules; GET /v1/prices publishes it
src/fixed-costs.js        The verified recurring bills; /v1/prices and /v1/books publish them
src/books.js              GET /v1/books: monthly aggregates and the reserve target (ledger/books.js adds them up)
src/api/                  Route handlers: user.js, service.js, operator.js, stripe-webhook.js, health.js
src/auth/                 Auth: dba.js (DBA credentials), principal.js (service/operator/local), agents.js
src/durable-objects/      ledger-do.js (LedgerDO: the one object that owns the book, OP_ACCESS, OPS)
src/ledger/               Pure ledger code:
                          - core: errors.js, money.js, accounts.js (ACCOUNT_TYPES), rules.js, schema.js (TABLE_OWNERS),
                            book.js (posting engine and storage boundary), payment-compat.js (stripe:/payments: aliases)
                          - state & domain: services.js, allowances.js, spend-only.js, transfers.js, payments.js,
                            recharge.js, agent-topups.js, checkouts.js, payment-provider.js, loss-budget.js, archive.js
                          - views & exports: queries.js, books.js, summary.js, export.js, user-export.js
src/payments/             Payment adapters and Worker flows: provider.js, stripe-provider.js, stripe.js,
                          events.js, ledger.js, topups.js, recharge.js
src/archive/              r2.js: monthly archive files in R2, chained by SHA-256 (a copy; nothing is deleted)
src/vendor/devicebasedauth/  Unmodified copy of @devicebasedauth/verify, pinned by hash (see its README)
spec/                     Service, client-meter, user and paid-signup protocols and vectors
packages/client/          @tally/client: the meter services vendor into src/vendor/tally/
test/                     End-to-end and conformance tests; scripts/e2e-local.mjs runs against wrangler dev
test-utils/               node:sqlite storage adapter, test LedgerDO and Worker env, fake Stripe, fake DBA issuer
frontend/                 Statement page (no framework, no bundler); frontend/vendor/ holds DBA's browser SDK and SubEtha's report client
```

## Commands

Node 22.19+ or 24+, then `npm install` (`.npmrc` sets `legacy-peer-deps`).

| Command | Use it for |
|---------|-----------|
| `npm test` | Unit, rule, property, concurrency and end-to-end tests (Vitest). Run before every commit. |
| `npm run lint` | ESLint, including import-layer, syntax and nesting-depth boundaries; it must be clean. |
| `npm run check:file-sizes` | Per-type file size limits with ratchet (also run by the pre-push hook, CI and deploy). |
| `npm run check:arch` | Static import-cycle check and complexity ratchet (also run by the pre-push hook, CI, deploy and `client:release`). |
| `npm run dev:local` | Local Worker at http://localhost:8790. `Authorization: LocalDev <acct>`, `LocalService <service>`, `POST /v1/dev/topups`. |
| `npm run test:browser` | The statement page in Chrome, with the Worker in-process: problem reports. `CHROME_PATH` names another Chromium. |
| `npm run test:e2e` | Starts `wrangler dev --local` and runs top-up → allowance → metering → settlement → statement against it. |
| `npm run client:sync -- ../cronly/src/vendor/tally` | Copy the client library into a service, unmodified. |
| `npm run client:conformance -- /path/to/adapter.mjs` | Run the portable client vectors against an independent adapter (omit the path for this client). |
| `npm run client:release` | Verify the client release manifest and `packages/client` architecture checks; see `packages/client/README.md` before changing vendored output. |
| `npm run user:conformance -- /path/to/adapter.mjs` | Run all portable user-route vectors (omit the path for this Worker and its isolated test services). |
| `npm run signup:conformance -- /path/to/adapter.mjs` | Run paid-signup vectors with fake payments (omit the path for this Worker). |

Pushing to `main` deploys production once the repository variable `TALLY_DEPLOY_ENABLED` is
`true`. Work directly on `main`: commit and push without asking, in small commits. There is one
real user (the owner), and easy iteration matters more than keeping the site up, so fix a broken
deploy forward. This is money code, so run the tests before every push. Use a branch or pull
request only when the owner asks for one or a change needs their review first.

DBA approval windows default to 15 minutes and support preferences up to 96 hours. For owner
launch operations, explicitly use `--wait 345600` (96 hours) and credential lifetimes of at least
96 hours, as requested on 2026-12-12. Request the same server approval window;
a longer client wait alone cannot extend an approval link. Resume a pending CLI enrollment with
`dba --profile NAME enroll --resume` so its existing key and approval are preserved. The pending
window is separate from the confirmation's signed validity and tally's recent-sign-in policy.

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
- **Architecture checks:** ESLint enforces module import layers, forbidden syntax (`book.sql`,
  raw `.sql.exec`, `LAUNCH_APPROVED`, raw `86_400_000`) and `max-depth` (`eslint.config.js`).
  `npm run check:arch` enforces zero import cycles and a cyclomatic complexity limit of 10 with a
  ratcheting baseline (`scripts/arch-baseline.json`). Vitest fitness tests enforce `API_ROUTES`,
  `LedgerDO` `OPS` access, `TABLE_OWNERS` SQL boundaries, `payment-compat.js` confinement,
  `ACCOUNT_TYPES`, integer-only money, export completeness and the `AGENTS.md` repository map.
  When a check reports a finding, **fix the structure rather than suppressing the rule** (no
  `eslint-disable` workarounds), and **never raise a baseline**; after simplifying a grandfathered
  function, lock in the improvement with `npm run check:arch -- --update-baseline`.
- **Secrets** never appear in logs, responses or the repo. Never commit balances or account ids
  from production: these repos are public.

## Work tracking

Work is tracked in [TASKS.md](TASKS.md), a
[Tasklines](https://github.com/curtcox/todo/blob/82743030a7407ae35a89abcde853a261e8251a09134b2a2c74a07f55ff42eede/docs/formats/tasklines.md) list:
the only record of what is being done and what is left. The [archive](TASKS-done.md) holds
completed work. Old STATUS row IDs (`L2`, `B11`) are task names. The `T…` decisions stay in
`docs/DECISIONS.md`. Name the task's `^id` (or the decision's `T…`) in commit messages. Run the command line as `npx tasklines` (below as `tl`). Use it instead of
editing the list by hand when it can make the change: its edits are read back and refused if
anything else would change.

1. At the start, `tl next --who claude` lists what you can do (a hook prints it).
   `tl show REF` explains a task.
2. Before working on a listed task, claim it: `tl start REF --who claude`. Commit the claim
   on its own.
3. Add a note for the next session only when there is something it needs:
   `tl note REF "…"`, one line.
4. Finish with evidence, in the commit with the work: `tl done REF --note "…"`. Or give it
   back with a reason: `tl release REF --who claude --note "…"`.
5. New work found along the way: `tl add "Title" [fields]`, with `after:` or `needs:` if it
   waits on something. Don't start it unless asked.

- When the owner answers a decision task in a session, tick it and quote the answer. "Not now"
  is an answer too: `tl defer REF --until DATE`, or `--after NAME` for what it waits for.
- `[/]` means someone is working on it now. When work stops, release it and say what is left.
- Put notes in single quotes, or the shell replaces `$` and backquotes.
- Never tick a task assigned to someone else, or tagged `#external`; add a note instead.
- Never use `--force` to get past a refusal without saying why in a note.
- Steps within one session stay in the session's own todo list, not here.
- Never put secrets, balances or account ids in the list: this repository is public. Name what
  is needed: `needs:"Stripe key"`.
- A declared deviation (below) has a task in TASKS.md's "Ecosystem principles" section; remove the
  deviation in the commit that finishes its task.
- Move eligible finished tasks to the archive with `tl archive --all`.
- CI runs `tl check --strict TASKS.md TASKS-done.md`, so both files must stay free of warnings.

## Ecosystem principles

This repository is part of the 256t ecosystem and follows
[PRINCIPLES.md](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/blob/main/PRINCIPLES.md).
Where these instructions and the principles disagree, the principles win unless a deviation below
says otherwise. Do not add an undeclared deviation: if a task needs one, ask the owner, and record
it here once approved (PRINCIPLES.md §13).

### Deviations

From the first audit against the default branch on 2026-12-09. Each entry is backed by evidence in
this repository; rules not yet checked are listed separately. Remove an entry when it is fixed.

- **§4.1.7** Nothing reconciles meters against the invoice. The per-operation costs, settlement
  included, are measured into `src/costs.js` by row counts on the real schema, but have not been
  checked against a bill. Plan: schedule monthly reconciliation against the Cloudflare invoice.
  Task: `^invoice-reconcile`.
- **§4.3.5** The reserve model, public books and review log exist (`docs/business/`), but no quarterly
  review has been held. Plan: the owner holds the first in January 2027. Task: `^review-log`.
