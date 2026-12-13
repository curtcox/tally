# tally: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md):
the only record of what is being done and what is left. Agents: see "Work tracking" in
[AGENTS.md](AGENTS.md). It replaced `STATUS.md` on 2026-12-12; old row IDs are task names
(`^L2`, `^B11`). `T…` decisions stay in [`docs/DECISIONS.md`](docs/DECISIONS.md).

Production: first deployed 2026-12-11 (`2e849cc`); top-ups opened 2026-12-12 after the owner
authorized it (`^L5`). Design: [`docs/PLAN.md`](docs/PLAN.md).

- @curt Owner can:decide,review,ops,secrets,release
- @claude Coding agent can:js,tests,docs

## Phase 2: services onto tally (PLAN §8)

Each service's progress log, as `STATUS.md` had it, is in
[`todo/phase2_status.md`](todo/phase2_status.md).

- [/] cronly runs on tally ^cronly who:curt
  Code done on cronly main (282c137); registered, key stored and production redeployed 2026-12-12.
  Left (owner): the owner chose a zero starting allowance; a live settlement awaits funding.
  Log: todo/phase2_status.md
  - [ ] Retire cronly's legacy Stripe webhook ^cronly-stripe-retired needs:ops who:curt #external
    Found active in the live Stripe destination list on 2026-12-13: https://cronly.org/webhooks/stripe (2 events). Not changed during hashbin/subetha retirement; verify unused runtime secrets before retiring it.
    Owner explicitly approved retirement on 2026-12-13. Inventorying unused Stripe copies before changing this destination; this external owner task remains unticked.
    Retirement verified 2026-12-13 after owner approval: live destination disabled; two unused Worker Stripe bindings, two production-environment secret copies and two repository product-ID variables removed; other bindings preserved; health 200 and old webhook 404. Evidence: docs/LEGACY_STRIPE_RETIREMENT.md. External owner sign-off remains unticked.
  Owner approved a small reallocation from hashbin for live acceptance on 2026-12-13, replacing the earlier zero-allowance choice. A four-day statement/allowance-only Keychain credential is awaiting DBA issuance approval with a 96-hour window; no card charge. Keep production top-ups open.
  - [x] Fix cronly's first DBA link billing deadlock ^cronly-link-bootstrap needs:js who:claude done:2026-12-13
    Owner approved fixing and deploying this blocker on 2026-12-13; the approved cronly allowance move completed, but the unlinked live account cannot use it.
    Owner approved the bounded first-link bootstrap exception: initial start free, 100 µ$ charged after OIDC verification and before atomic activation; failed or abandoned first links free within existing request limits. Cronly also supports 15-minute default / 96-hour preferred link approval windows.
    Fixed and deployed in cronly ee2a1e1; 1296 unit tests, 41 browser checks and production CI passed. Owner-approved first link completed and charged once; normal paid HTTP run and both settlements reconciled. Evidence: docs/SERVICE_ACCEPTANCE.md.
  The owner-approved cent moved immediately from hashbin, with no pending withdrawal. Live acceptance found the existing cronly account unlinked; first-link billing deadlock and its bounded bootstrap exception were explicitly approved. Fix is in the isolated cronly worktree; no cronly acceptance spending yet.
  Live acceptance passed 2026-12-13: the approved reallocation completed, DBA account linked with a 96-hour window, HTTP run succeeded once with status 200, and link/execution charges each settled exactly once within the approved budget. Books and full export replay pass; normal settlement settings restored and acceptance lease expired. Evidence: docs/SERVICE_ACCEPTANCE.md. Owner sign-off and cronly policy revision remain.
  - [ ] Review cronly's tally payment disclosures in Terms and Privacy ^cronly-policy-review needs:decide who:curt #external
    Cronly L3 and privacy-tally still name owner revision of the old per-service deposit/Stripe wording. Prepare the factual shared-ledger wording for review; do not publish policy changes without owner approval.
    Owner explicitly approved publishing the prepared revision on 2026-12-13; committed in cronly 80e2649. Terms and Privacy now identify tally, the exchanged data, allowances/refunds and the first-link exception. The corrected privacy deviation was removed. External owner-assigned checkbox remains unticked.
- [/] devicebasedauth.org runs on tally ^dba who:curt
  Code done on DBA main (1d47082); registered, key stored, production redeployed, opening credit and allowance restored, live summary acceptance passed.
  STATUS.md kept it at 🟨 but names no step left: the owner confirms and ticks it.
  Log: todo/phase2_status.md
  - [ ] Retire DBA's legacy Stripe webhook ^dba-stripe-retired needs:ops who:curt #external
    Found active in the live Stripe destination list on 2026-12-13: https://devicebasedauth.org/webhooks/stripe (2 events). Not changed during hashbin/subetha retirement; verify unused runtime secrets before retiring it.
    Owner explicitly approved retirement on 2026-12-13. Inventorying unused Stripe copies before changing this destination; this external owner task remains unticked.
    Retirement verified 2026-12-13 after owner approval: live destination disabled; four unused Worker Stripe bindings, two repository secret copies and two product-ID variables removed; other bindings preserved; health 200 and old webhook 404. Evidence: docs/LEGACY_STRIPE_RETIREMENT.md. External owner sign-off remains unticked.
- [ ] hashbin.org runs on tally ^hashbin
  Code done on hashbin main (5611b97, 34397ad, 874f87a); registered, key stored, production repaired (40762be), opening credit and allowance restored.
  Prices checked against tally's overhead (3f3d0f6, was B8): at most 0.23% of a charge; none changed.
  Log: todo/phase2_status.md
  - [ ] Retire hashbin's legacy Stripe (hashbin task L24) ^hashbin-stripe-retired who:curt #external
    Owner requested retirement on 2026-12-13; agent is inventorying the exact legacy endpoint and unused secret names. This external owner task stays unticked; evidence will be recorded here.
    Retirement verified 2026-12-13: live destination disabled; unused Worker and repository Stripe secret copies removed; other bindings preserved; health 200 and old webhook 404. Evidence: docs/LEGACY_STRIPE_RETIREMENT.md. External owner sign-off remains unticked.
  Requested Stripe retirement is verified; handing back for external owner sign-off and the separate live paid settlement check. Evidence: docs/LEGACY_STRIPE_RETIREMENT.md.
  Owner requested live paid settlement acceptance on 2026-12-13; preserve open production top-ups and record evidence without production identifiers.
  Live paid settlement passed 2026-12-13: owner-approved purchase settled once through the normal service route; equal hold debit and hashbin revenue credit; previous journal and other balances unchanged; books and full export replay pass. Auto-renew off. Evidence: docs/SERVICE_ACCEPTANCE.md. External retirement sign-off remains with owner.
  Live paid settlement and Stripe retirement are verified; returning the migration for owner sign-off on its external retirement child. Evidence: docs/SERVICE_ACCEPTANCE.md and docs/LEGACY_STRIPE_RETIREMENT.md.
- [ ] subetha.us runs on tally ^subetha
  Code done on subetha main (9901e97); registered, key stored and redeployed, opening credit and allowance restored.
  Log: todo/phase2_status.md
  - [ ] Retire subetha's legacy Stripe (subetha infra/secrets.md) ^subetha-stripe-retired who:curt #external
    Owner requested retirement on 2026-12-13; agent is inventorying the exact legacy endpoint and unused secret names. This external owner task stays unticked; evidence will be recorded here.
    Retirement verified 2026-12-13: live destination disabled; unused production Worker Stripe secret copies removed; GitHub and staging already had none; other bindings preserved; health 200 and old webhook 404. Evidence: docs/LEGACY_STRIPE_RETIREMENT.md. External owner sign-off remains unticked.
  Requested Stripe retirement is verified; handing back for external owner sign-off on the service migration. Evidence: docs/LEGACY_STRIPE_RETIREMENT.md.

## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit.

- [ ] Top-up fee from published fixed costs ^topup-fee needs:decide who:curt
  §4.2.2a. A top-up adds only the card cost (DECISIONS T3); there is no top-up fee for fixed costs, and tally's own fixed costs are not published.
  Plan: publish each service's fixed costs and tally's, and add a top-up fee on top of the card cost, set from them.
- [ ] Payments provider interface with provider-neutral account names ^payments-adapter needs:decide who:curt
  §3.3.2. `src/api/user.js` calls Stripe directly, and Stripe names are built into the ledger (`stripe:clearing`, `stripe:fees`, `system:stripe`).
  Plan: owner to decide.
- [ ] Conformance vectors for @tally/client's meter ^client-vectors
  §3.3.1. The service protocol has vectors (`^B13`); the client's own behavior, the user routes and paid sign-ups have none.
- [ ] Monthly reconciliation of metered costs against the Cloudflare invoice ^invoice-reconcile needs:ops who:curt #external
  §4.1.7. Per-operation costs are measured into `src/costs.js` by row counts on the real schema, but have not been checked against a bill.
- [ ] Reserve target, published aggregate books and a review log ^reserves
  §4.3.3, §4.3.4, §4.3.5. Books exist only on the operator-only `GET /v1/admin/books`.
  - [ ] Decide a reserve model, excluding user balances ^reserve-model needs:decide who:curt
  - [ ] Publish aggregate books ^published-books after:reserve-model
  - [ ] Keep a review log ^review-log who:curt after:reserve-model
- [ ] Tag a @tally/client release each time `npm run client:sync` output changes ^client-releases
  §8.3.2. The client is vendored by copy at 0.1.0, with no tagged releases.
- [ ] Answer topups_12mo_microdollars only while the user has an allowance for that service ^topups-12mo-scope needs:decide who:curt
  §10.2. Every service may read it for its user (DECISIONS T13), and the user can't revoke that. Plan: owner to decide.

## Phase 1: the ledger

- [x] Double-entry, append-only book in one SQLite Durable Object (T1) ^ledger-book
  `src/ledger/`, `src/durable-objects/ledger-do.js`; triggers refuse UPDATE and DELETE on history
- [x] Posting rules, one unit test each ^posting-rules
  `src/ledger/rules.js`, `book.test.js`
- [x] Leases, withdrawals, auto-allowance rules (T8) ^leases
  A hold debit other than a settlement can never uncover a lease (found by the property tests)
- [x] Transfers with limits and new top-up hold (T7) ^transfers
- [x] Payments: top-ups, fees, refunds, dashboard refunds, disputes (T3, T6, T16, T18) ^payments
  Fake Stripe in tests; live test-mode check is L4
- [x] Property tests (fast-check, T22) ^property-tests
  `src/ledger/properties.test.js`
- [x] Concurrency tests ^concurrency-tests
  `src/ledger/concurrency.test.js` (DO level); `scripts/e2e-local.mjs` (workerd)
- [x] No-floats scan ^no-floats
  `src/ledger/no-floats.test.js`
- [x] Worker routes, access table, idempotency at the edge ^routes
  `src/index.js` `API_ROUTES`
- [x] DBA auth (vendored verifier 05818ee), service keys (T9), operator ^auth
  `src/auth/`
- [x] Client library `@tally/client` (T19) ^client
  `packages/client`; `npm run client:sync`
- [x] End-to-end test ^e2e
  In process (`test/e2e.test.js`) and against `wrangler dev` (`npm run test:e2e`)
- [x] Statement page ^statement-page
  `frontend/`; live sign-in, shared balance and three funded allowances, all nine opening/allocation history rows, reload persistence, disabled card top-ups, export and sign-out passed 2026-12-12.
  The private export matches the owner and reconciled journal: exactly three openings and three allocations, no duplicates, every running balance replays, no production card payments.
  Read-only four-day test credential with a 96-hour approval window; browser key cleared on sign-out.
  Evidence: docs/LAUNCH_ACCEPTANCE.md
- [x] `/health`, `?deep=1`, `/.well-known/dba-site.json`, `/v1/config` ^health
- [x] Agent-started top-up cap (was B7) ^B7
  `src/auth/agents.js`, `src/ledger/agent-topups.js`: a top-up an agent browser starts counts against $50 per account per 24 hours (`AGENT_TOPUP_DAILY_MICRODOLLARS`), paid or not, keyed by its Idempotency-Key; past it `403 agent_topup_cap`.
  The booked top-up's memo says which agent, and the statement page warns.
  It replaces DBA's cap (DBA OA §13.3), which went with DBA's Checkout.
  Tests: `src/api/agent-topups.test.js`.
  DBA's live check 1.2(c) now happens at tally
- [x] Operator export (was B4) ^B4
  `GET /v1/admin/export?part=balances|journal` (`src/ledger/export.js`): the whole book in pages that make one snapshot at `as_of_seq`, even while postings arrive.
  Balances sum to zero, and the journal replays to them (`src/ledger/export.test.js`)
- [x] Refunds Stripe fails later (was B3) ^B3
  `refund.failed`, or `refund.updated` to `failed` or `canceled`: the webhook reverses the refund's booking once, whether tally made the refund or it came from the dashboard.
  The money goes back to the user's balance, and a dashboard refund's loss comes back off `stripe:fees` (T25, `recordFailedRefund` in `src/ledger/payments.js`).
  Tests: `src/payments/stripe.test.js` and a property-test command
- [x] Recent sign-in for operator routes (was B6) ^B6
  Operator routes also need a `DBA-Confirmation` approved within `OPERATOR_RECENT_SECONDS` (900) and not by timeout, checked offline (`requireRecentSignIn` in `src/auth/principal.js`).
  Bearer access tokens can't carry one, so the owner uses a device credential issued with `confirm` (DBA spec/credential.md §9) and confirms it before an operator session.
  LocalDev is unchanged.
  Tests: `src/index.test.js`
- [x] Joined-view summary for DBA (was B5) ^B5
  `GET /v1/dba/summary` (`src/ledger/summary.js`) in the shape of DBA's joined view (balance, held, settled today and this month, refundable, per-service allowances).
  It accepts DBA's `joined-view` service token only there, and only a 5-minute, read-only one, as the siblings do.
  Discovery now gives `summary_url` and `service_tokens: ["joined-view"]`.
  For DBA to show tally, DBA's `FIRST_PARTY` needs a tally entry with this `summary_url` and `tally:account:read` in `SERVICE_ACTIONS` (part of L2).
  Tests: `src/api/summary.test.js`
- [x] Saved-card auto-recharge (was B1, T12) ^B1
  `save_card` on a top-up keeps the card on a Stripe customer.
  `PUT`/`DELETE /v1/recharge` set the rule or forget the card.
  A cron run every minute (`src/payments/recharge.js`) charges due accounts off-session, idempotent on the attempt id, and books them as `topup`.
  At most 3 a day, within the deposit and first-week limits.
  A refusal pauses the rule; frozen accounts and agent browsers are excluded.
  The statement page shows it.
  Tests: `src/api/recharge.test.js`
- [x] Monthly archive to R2 (was B2, T20) ^B2
  A copy only.
  A daily cron run (`17 3 * * *`, `src/archive/r2.js`) writes each month an hour after it closes to the private `ARCHIVE` bucket as `journal/YYYY-MM.ndjson`: a header, then the export's journal lines.
  Each file names the SHA-256 of the one before; the chain's links are kept, append-only, in `archives`.
  `GET /v1/admin/archives?verify=1` reads every file back and checks hashes, headers and seq ranges.
  Nothing is deleted from the book.
  Tests: `src/archive/r2.test.js`
- [x] Users export their own data (B9; PRINCIPLES §3.1.1) ^B9
  `GET /v1/export` (`src/ledger/user-export.js`, format in [`docs/EXPORT.md`](docs/EXPORT.md)): everything tally holds for the caller, in pages that make one snapshot; the history replays to the balances.
  Action `tally:statement:read`.
  The statement page's "Download my data" saves it as one file.
  A test fails if a new table is left out.
  Tests: `src/ledger/user-export.test.js`, `src/api/export.test.js`
- [x] Disclosure page (B10; PRINCIPLES §10.1, §10.4) ^B10
  `/privacy` (`frontend/privacy.html`): what tally records, for how long, and who sees it.
  The statement page links it before sign-in, at the top-up form and in the footer.
  Tests: `frontend/js/privacy.test.js`
- [/] Loss budget (B11; PRINCIPLES §4.3.1) ^B11
  Once `stripe:fees` is more than `LOSS_BUDGET_MICRODOLLARS` negative ($500, provisional until the owner sets it), top-ups and sign-ups answer `503 loss_budget_reached` and no new recharge starts.
  Everything else goes on.
  `GET /v1/admin/books` shows it.
  Tests: `src/ledger/loss-budget.test.js`
  Deviation §4.3.1, §4.3.2 in AGENTS.md: no Stripe or Cloudflare alert exists either.
  - [ ] Confirm the loss budget figure ($500 is provisional) ^loss-budget-figure needs:decide who:curt
  - [ ] Set Stripe and Cloudflare alerts ^loss-alerts needs:ops who:curt #external
- [x] Service protocol spec and vectors (B13; PRINCIPLES §3.3.1) ^B13
  [`spec/`](spec/service-protocol.md): 14 vectors, run in `npm test` and, against workerd, in `npm run test:e2e`
- [x] Machine-readable prices (B14; PRINCIPLES §4.2.4) ^B14
  `GET /v1/prices`, from `src/prices.js` and `src/costs.js`
- [x] Launch, self-hosting and gaps guides (B15) ^B15
  [`docs/LAUNCH.md`](docs/LAUNCH.md), [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md), [`docs/GAPS.md`](docs/GAPS.md)
- [x] Measured `OPERATIONS` count for breakeven (PLAN §7) ^operations-count
  `src/costs.js`, checked exactly by `src/costs.test.js` (the test storage counts billed rows, indexes included).
  A settlement writes 16 rows and its replay 0, so S is 19 µ$, inside the 21 the services price against

## Launch blockers

All five passed. Their progress logs, as `STATUS.md` had them, are in
[`todo/launch_status.md`](todo/launch_status.md).

- [x] Enable deployment ^L1 done:2026-12-11
  First production deploy passed 2026-12-11; owner enabled automatic main deployments (`TALLY_DEPLOY_ENABLED=true`).
  Steps: docs/LAUNCH.md.
  Owner: ops. Log: todo/launch_status.md
- [x] Register tally as a DBA first-party audience ^L2 done:2026-12-12
  Audience live in production (DBA 7f16d69); tally in DBA's explicit joined consent (DBA 458c652); owner approved tally-only joined consent and the live summary is active.
  Owner: dba. Log: todo/launch_status.md
- [x] Stripe products and webhook ^L3 done:2026-12-12
  Live Stripe products, restricted key and production webhook set up 2026-12-12; closed deployment passed.
  Owner: ops. Log: todo/launch_status.md
- [x] Live test-mode check ^L4 done:2026-12-12
  Passed 2026-12-12 on isolated preview: top-up, refund, dispute and freeze, late fee recovery, webhook retries without duplicates.
  Evidence: docs/LAUNCH_ACCEPTANCE.md.
  Owner: ops. Log: todo/launch_status.md
- [x] `LAUNCH_APPROVED=true` ^L5 done:2026-12-12
  Owner approved opening 2026-12-12; production deployment passed with top-ups open, books summing to zero and no invariant problems.
  Owner: ops. Log: todo/launch_status.md

## Backlog

- [x] Launch deadlock: DBA charges for credentials, its charges need a tally key, and tally's operator needs a credential to make one ^B12 done:2026-12-11
  Fixed and live (DBA 7f16d69; owner approved 2026-12-11): a credential for tally alone is free (5 a day, and only when a person approves), and so is confirming it
  Owner: dba.
- [ ] Clear the npm audit warnings in development tools (glob, ws) ^dev-audit
  Found 2026-12-12 while adopting Tasklines; already there before. npm audit: 8 (5 moderate, 3 high), all in devDependencies; tally ships no production dependencies.
