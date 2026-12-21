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

All four service migrations and their owner sign-offs are complete. On 2026-12-13 the owner
approved the completed checks and explicitly instructed marking the corresponding tasks done.
Historical progress logs are in [`todo/phase2_status.md`](todo/phase2_status.md).

- [x] cronly runs on tally ^cronly who:curt done:2026-12-13
  Registered, provisioned and live on tally; first-link fix ee2a1e1 and approved payment disclosures 80e2649 are deployed.
  Owner-approved allowance move, DBA link, HTTP 200 execution and separate link/run settlements passed; books and export replay reconcile. Normal settlement settings restored. Evidence: docs/SERVICE_ACCEPTANCE.md.
  - [x] Retire cronly's legacy Stripe webhook ^cronly-stripe-retired needs:ops who:curt #external done:2026-12-13
    Live destination disabled; unused Worker bindings, GitHub production secrets and repository product-ID variables removed. Other bindings preserved; health 200 and retired route 404. Evidence: docs/LEGACY_STRIPE_RETIREMENT.md.
  - [x] Fix cronly's first DBA link billing deadlock ^cronly-link-bootstrap needs:js who:claude done:2026-12-13
    Fixed and deployed in cronly ee2a1e1: OIDC verifies the first payer, then the charge and activation commit atomically. Owner approved the bounded bootstrap exception and the 96-hour approval preference.
    1296 unit tests, 41 browser checks and production CI passed; live first link charged once. Evidence: docs/SERVICE_ACCEPTANCE.md.
  - [x] Review cronly's tally payment disclosures in Terms and Privacy ^cronly-policy-review needs:decide who:curt #external done:2026-12-13
    Owner approved the exact Terms/Privacy revision, published in cronly 80e2649. Live pages identify tally, the exchanged data, allowances/refunds and the first-link exception; CI and deployment passed.

- [x] devicebasedauth.org runs on tally ^dba who:curt done:2026-12-13
  Registered, provisioned and deployed (migration 1d47082); reconciled opening credit and allowance restored; live joined-view summary acceptance passed. Owner approved completion. Evidence: docs/LAUNCH.md.
  - [x] Retire DBA's legacy Stripe webhook ^dba-stripe-retired needs:ops who:curt #external done:2026-12-13
    Live destination disabled; four unused Worker bindings, two repository secret copies and two product-ID variables removed. Other bindings preserved; health 200 and retired route 404. Evidence: docs/LEGACY_STRIPE_RETIREMENT.md.

- [x] hashbin.org runs on tally ^hashbin done:2026-12-13
  Migration and production repair deployed (40762be); reconciled opening credit and allowance restored. Prices checked against tally overhead; none changed.
  Owner-approved live purchase settled once; books and full export replay reconcile, auto-renew off. Evidence: docs/SERVICE_ACCEPTANCE.md.
  - [x] Retire hashbin's legacy Stripe (hashbin task L24) ^hashbin-stripe-retired who:curt #external done:2026-12-13
    Live destination disabled; unused production Worker and repository Stripe secret copies removed. Other bindings preserved; health 200 and retired route 404. Evidence: docs/LEGACY_STRIPE_RETIREMENT.md.

- [x] subetha.us runs on tally ^subetha done:2026-12-13
  Migration 9901e97 deployed; service registered, key stored, reconciled opening credit and allowance restored. Owner approved completion. Historical detail: todo/phase2_status.md.
  - [x] Retire subetha's legacy Stripe (subetha infra/secrets.md) ^subetha-stripe-retired who:curt #external done:2026-12-13
    Live destination disabled; unused production Worker Stripe bindings removed. GitHub and staging already had none; other bindings preserved; health 200 and retired route 404. Evidence: docs/LEGACY_STRIPE_RETIREMENT.md.

## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit.

- [x] Top-up fee from published fixed costs ^topup-fee needs:decide who:curt done:2026-12-16
  §4.2.2a. A top-up adds only the card cost (DECISIONS T3); there is no top-up fee for fixed costs, and tally's own fixed costs are not published.
  Plan: publish each service's fixed costs and tally's, and add a top-up fee on top of the card cost, set from them.
  Owner decided 2026-12-14: keep genuinely shared bills with tally; service-specific fixed costs remain with their service. Verify inputs and present the resulting fee before changing live prices.
  Awaiting owner confirmation of active recurring bills, service attribution and domain renewal amounts/frequency. Existing service cost models include planned assumptions, not verified invoices. Shared bills stay with tally; present the resulting fee for approval before changing live prices.
  - [x] Research active recurring bills and publish verified cost inputs ^recurring-bills-research who:claude needs:docs done:2026-12-15
    Verified 2026-12-15 on Cloudflare's billing and registrar pages and Clerk's plan page: $137.50 a year, $60 of it shared. src/fixed-costs.js, published by GET /v1/prices; evidence, exclusions and a fee proposal in docs/FIXED_COSTS.md.
  Bills are verified and published. Proposed for approval: 5% of credit, at most $5.00, on top of the card cost (docs/FIXED_COSTS.md). Owner also to confirm that neither Twilio nor Apple Developer bills anything today.
  Owner approved 2026-12-15 (asked in session): 5% of credit, at most $5.00, rounded up to a cent, built and deployed live. Owner says both Twilio and Apple Developer bill today; Twilio's amount is still needed.
  - [x] Build the approved top-up fee ^topup-fee-build who:claude needs:js done:2026-12-15
    5% of credit, at most $5.00, own Checkout line and own account revenue:tally (DECISIONS T27); top-ups, paid sign-ups and auto-recharge; live quote on the page. Off until STRIPE_TOPUP_FEE_PRODUCT_ID is set. 452 tests, 46 user and 20 signup vectors and the workerd e2e pass.
  - [x] Correct the services' pages that say or quote a top-up without tally's fee ^fee-disclosures who:claude needs:js done:2026-12-15
    DBA src/api/signup.js and frontend/js/signup.js (quoted total); SubEtha apps/site/src/tools.ts, apps/site/src/web.ts, docs/legal/terms.md, docs/pricing.md, pricing/src/generate.ts; hashbin frontend/docs/deposits.html, docs/business/pricing.org. Ask the owner before changing SubEtha's terms.
    Owner approved 2026-12-15: update DBA, SubEtha (terms included) and hashbin, pushing to their main.
    Live and checked 2026-12-15: DBA 4e58fe4 (sign-up quote reads tally's prices; 503 rather than a guess), hashbin a0e8e73, SubEtha ed41450 (terms, pricing, console, calculator).
  - [x] Create the Stripe fee products and switch the top-up fee on ^topup-fee-on who:curt after:fee-disclosures after:cronly-fee-wording needs:ops done:2026-12-15
    Steps in docs/FIXED_COSTS.md: test product and preview Checkout first, then the live product and TALLY_STRIPE_TOPUP_FEE_PRODUCT_ID.
    2026-12-15: test product created, preview deployed with the fee on (/v1/prices shows 5%, $5 cap; production still null). Left: a signed-in test Checkout on the preview, then the live product and the owner's go-ahead.
    Signed-in $5 test Checkout on the preview shows 5.00 + 0.47 + 0.25 = $5.72. Not paid. Left: the live product and the owner's go-ahead.
    Owner said to switch it on, 2026-12-15: live product created, TALLY_STRIPE_TOPUP_FEE_PRODUCT_ID set, production deployed.
    Verified live at e2703fa: /v1/prices shows 5% with a $5 cap, DBA quotes it, and a live $5 Checkout opened at $5.72 with all three lines (closed unpaid). Left: look at the books after the first paid top-up. Ready for the owner to tick.
    Validated 2026-12-15 and ticked on the owner's word: /v1/prices publishes 5% with a $5 cap, the live Stripe product is active and the production deploy carries its id. The earlier unpaid $5 Checkout showed all three lines. The first paid top-up is checked under first-topup-check.
  Apple Developer ($99 a year) added on the owner's word: $236.50 a year so far. Still needed from the owner: Twilio's monthly amount.
  - [x] Name the top-up fee in cronly's terms and getting-started page ^cronly-fee-wording who:claude needs:docs done:2026-12-15
    Found while doing fee-disclosures, which covered the other three. frontend/terms.html says only the card payment cost is non-refundable; docs/pages/index.md says only card costs are shown on top. Ask the owner first.
    Owner approved 2026-12-15: update cronly, pushing to its main.
    Live and checked 2026-12-15: cronly 7679550 (terms and getting-started page).
  - [x] Make the card cost cover what Checkout really costs ^checkout-real-cost who:curt needs:decide done:2026-12-16
    The test Checkout offers Klarna, Cash App Pay and crypto as well as cards, and promises 1.5% to Stripe Climate. tally charges 2.9% + 30¢ whatever is used; Stripe lists Klarna at 5.99% + 30¢. Nothing in src/ limits the methods. Check the live settings, then choose: cards only (and wallets), and whether to keep the Climate contribution.
    Live settings read 2026-12-15, nothing changed: payment methods are right (cards, Apple Pay, Google Pay and Link only; Klarna, Cash App Pay and crypto are off). The 1.5% Stripe Climate commitment is on, and no price covers it. Owner to choose: end it, keep it as the owner's own cost, or price it in.
    Owner decided 2026-12-15 to end the Climate commitment; done, and the live page reads paused. Live methods are cards, Apple Pay, Google Pay and Link, so nothing known is left uncovered. Ready for the owner to tick.
    Checked 2026-12-15, not ticked: Climate reads paused, only cards, Apple Pay, Google Pay and Link are on, and past US payments cost exactly 2.9% + 30¢. But Stripe adds 1.5% for a card issued abroad, and nothing in tally covers or blocks that. Owner to choose.
    Owner decided 2026-12-16: keep 2.9% + 30¢ and absorb the 1.5% on cards issued abroad (DECISIONS T28), so US payers are never charged more than their card costs. Climate is paused and only card-priced methods are on.
  Twilio read 2026-12-15: $4.20 a month, flat all year (three numbers and one emergency-calling line). But the numbers are set up for ElevenLabs voice agents, and SubEtha's production has no Twilio secrets, so it may not be SubEtha's bill. Owner to say.
  Owner decided 2026-12-16 that Twilio is SubEtha's: $50.40 a year published, $286.90 in all. Every known bill is in. Ready for the owner to tick; then remove the deviation in AGENTS.md.
  Owner approved 2026-12-16 (asked in session): marked done and the §4.2.2a deviation removed. The first paid top-up is its own check (first-topup-check); SubEtha tracks its own price changes.
- [ ] Check the books after the first paid top-up with the fee ^first-topup-check who:curt needs:ops #external
  The fee's posting from a real webhook is covered only by tests so far. Compare Stripe's actual fee with the card cost charged, and the fee with revenue:tally.
- [x] Payments provider interface with provider-neutral account names ^payments-adapter needs:decide who:curt done:2026-12-15
  §3.3.2. `src/api/user.js` calls Stripe directly, and Stripe names are built into the ledger (`stripe:clearing`, `stripe:fees`, `system:stripe`).
  Plan: owner to decide.
  Owner decided 2026-12-14: implement a provider interface and provider-neutral code names with compatibility mappings for existing ledger accounts; preserve append-only history and balances. Implementation authorized; owner sign-off approved on 2026-12-15.
  - [x] Introduce payment provider interface and ledger compatibility mappings ^provider-interface needs:js who:claude done:2026-12-14
    Implemented neutral payment operations and verified callback events, Stripe adapter, logical account/actor aliases mapped to unchanged legacy storage, and a durable provider binding that refuses unsafe configuration switches. Synthetic second adapter exercises payment lifecycle without Stripe. 425 tests, 46 user and 20 signup vectors, lint and real Worker e2e pass; no prices changed.
    Final compatibility review also preserved the legacy ignored response for signed recharge callbacks missing a payment object. The added regression passes with all 426 tests; malformed callbacks create no postings.
  Implementation provider-interface is deployed at 75b631a. Production CI and independent exact-build/config verification passed with top-ups open. Provider-neutral operation tests and unchanged-history compatibility checks pass.
  Owner approved the completed implementation, deployment and compatibility checks on 2026-12-15 and explicitly instructed marking this owner sign-off done. Existing ledger history and balances are preserved; production top-ups remain open.
- [x] Conformance vectors for @tally/client's meter ^client-vectors who:claude done:2026-12-13
  §3.3.1. The service protocol has vectors (`^B13`); the client's own behavior, the user routes and paid sign-ups have none.
  Add a portable client-meter specification, deterministic JSON vectors and an implementation-neutral runner; preserve production launch settings.
  24 portable JSON vectors and public-API runner pass; fixed reservation replay, renewal-item retry and zero-charge deadlines. 334 tests, lint, size limits and real Worker e2e pass; production launch settings preserved.
- [ ] Monthly reconciliation of metered costs against the Cloudflare invoice ^invoice-reconcile needs:ops who:curt #external
  §4.1.7. Per-operation costs are measured into `src/costs.js` by row counts on the real schema, but have not been checked against a bill.
  Cloudflare's October and November 2026 invoices were the $5.00 plan with no usage charge. Steps: docs/business/reserve.md; record usage in USAGE_COSTS (src/books.js). December 2026 is tally's first month.
- [ ] Reserve target, published aggregate books and a review log ^reserves
  §4.3.3, §4.3.4, §4.3.5. Books exist only on the operator-only `GET /v1/admin/books`.
  - [x] Decide a reserve model, excluding user balances ^reserve-model needs:decide who:curt done:2026-12-15
    Owner requested a research and recommendation todo for chargeback and incident buffers; amounts are not yet selected. Model must separately include twelve months of verified fixed costs and outstanding obligations, excluding user balances; the loss cutoff remains unchanged.
    - [x] Research and recommend tally chargeback and incident reserve buffers ^reserve-buffer-research needs:docs who:claude done:2026-12-14
      Researched current primary provider documentation and checked-in deposit/card-cost limits. Proposed separate $1,100 single-payment chargeback floor and $500 incident floor, with portfolio stress/invoice review before a complete reserve model. Exact integer calculations and limitations are in docs/RESERVE_RECOMMENDATION.md; owner approval and actual reserve cash remain outstanding. No limits or prices changed.
    Asked owner to select the researched $1,100 chargeback and $500 incident starting floors and review rules, and confirm operator-owned reserve cash or publish held cash as unverified. Actual fixed-cost inputs and obligations remain necessary for a complete target. No model or reserve amount is assumed approved.
    Owner approved the researched $1,100 chargeback and $500 incident floors and documented review rules on 2026-12-15. Target also includes twelve months of verified fixed costs and outstanding service obligations, excluding user money. Operator-owned reserve cash must be labeled unverified until confirmed; missing target inputs remain unavailable, never zero.
  - [x] Publish aggregate books ^published-books after:reserve-model who:claude done:2026-12-15
    Owner approved 2026-12-14: publish monthly aggregate costs, revenue kept after refunds/disputes and operator-confirmed reserve held versus target; omit user identities, individual balances, transaction identifiers and credentials. Reserve inputs still await research and owner confirmation.
    GET /v1/books (tally-books/1) and /books: closed months only, totals over all services, reserve against target, unverified figures null. Privacy page updated. 435 tests and the workerd e2e pass.
  - [ ] Keep a review log ^review-log who:curt after:reserve-model
    - [x] Document the approved reserve model and initialize its review log ^reserve-review-setup who:claude needs:docs done:2026-12-15
      Model and monthly/quarterly procedures in docs/business/reserve.md; log opened in docs/business/reviews.md. Cash held and service obligations are still unverified.
    Log opened 2026-12-15 (docs/business/reviews.md). Owner: confirm the operator-owned reserve cash, and hold the first review in January 2027.
    Owner confirmed 2026-12-15 that nothing is set aside yet: reserve held is published as $0. Left: hold the first review in January 2027.
  - [x] Collect each service's outstanding prepaid obligations for the reserve target ^service-obligations who:claude needs:docs done:2026-12-15
    Owner chose the upper bound 2026-12-15: 78.2% of settled revenue, from closed months (docs/business/reserve.md). Null until the first month closes; excludes prepaid work sold before 2026-12-12.
- [x] Tag a @tally/client release each time `npm run client:sync` output changes ^client-releases who:claude done:2026-12-13
  §8.3.2. The client is vendored by copy at 0.1.0, with no tagged releases.
  Tag a versioned client release, make sync output reproducible and refuse drift from its release manifest; document the release procedure.
  Published immutable annotated client-v0.1.1 at d554c98; remote tag verified. Manifest pins five files; sync is reproducible and refuses source drift. 338 tests and 24 vectors pass, including a fresh vendored copy.
- [x] Answer topups_12mo_microdollars only while the user has an allowance for that service ^topups-12mo-scope needs:decide who:curt done:2026-12-15
  §10.2. Every service may read it for its user (DECISIONS T13), and the user can't revoke that. Plan: owner to decide.
  Owner decided 2026-12-14: disclose rolling top-ups only while the service allowance is funded; omit at zero and clear SubEtha cached totals to its base tier. Implementation authorized; owner sign-off approved on 2026-12-15.
  - [x] Gate rolling top-up totals on funded service allowances ^funded-topup-sharing needs:js who:claude done:2026-12-14
    Owner-approved funded-allowance gate implemented: omit rolling top-ups at zero, isolate services and stop after completed withdrawal. 417 tests and a new portable privacy vector pass, including real workerd e2e; protocol and disclosures updated. SubEtha cache companion tracked separately.
  SubEtha companion PR 5 merged as 6aae2ee on 2026-12-15 after all 27 active checks passed, including both funded-flood/million-message scale and browser runs. Deploy 49553859265 passed staging and production; independent health and deployed pricing/privacy checks passed. Cache revocation is live. The approved funding/refund race repair preserves prepaid limits and idempotency; 1,490 integrated workspace tests pass. Tally top-ups remain open.
  Owner approved the completed funded-sharing and SubEtha cache-revocation checks on 2026-12-15 and explicitly instructed marking this owner sign-off done. Both services are deployed and verified; production top-ups remain open.
- [x] Specify user-route conformance and add portable vectors ^user-vectors needs:js who:claude done:2026-12-13
  Specify the user HTTP contract and add portable request/response vectors with independent setup and payment hooks; preserve open production top-ups.
  Published user HTTP specification, 46 portable cases and independent-adapter CLI; every USER route has success/auth coverage. 19 core cases also pass against workerd. Fixed user JSON-array validation and the separately approved Checkout gap. 391 tests, lint and size checks pass; production top-ups stay open.
- [x] Specify paid signup conformance and add portable vectors ^signup-vectors needs:js who:claude done:2026-12-14
  Add a portable paid-signup specification and provider-isolated vectors for service auth, first-use eligibility, Checkout validation and atomic credit/allocation; preserve open production top-ups.
  Published paid-signup specification and 20 portable fake-payment vectors. Extended approved Checkout binding/replay to service signups, retaining legacy processor keys; recipient-only exports and atomic rollback verified. 413 tests, 46 user vectors, lint, size limits and real Worker e2e pass; production top-ups stay open.
- [ ] Draft December's invoice reconciliation and the January price review for the owner ^january-review-draft who:claude needs:docs start:2027-01-26
  Owner asked for this 2026-12-16. From /v1/books and Cloudflare's December invoice (out around January 25): fill USAGE_COSTS, the reconciliation row and a draft review in docs/business/reviews.md, following docs/business/reserve.md. The owner decides prices and funding; invoice-reconcile and review-log stay the owner's to tick.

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
- [x] Loss budget (B11; PRINCIPLES §4.3.1) ^B11 done:2026-12-13
  Once `stripe:fees` is more than `LOSS_BUDGET_MICRODOLLARS` negative ($500, owner-confirmed on 2026-12-13), top-ups and sign-ups answer `503 loss_budget_reached` and no new recharge starts.
  Everything else goes on.
  `GET /v1/admin/books` shows it.
  Tests: `src/ledger/loss-budget.test.js`
  - [x] Confirm the loss budget figure ^loss-budget-figure needs:decide who:curt done:2026-12-13
    Owner explicitly confirmed the existing $500 cutoff on 2026-12-13. LOSS_BUDGET_MICRODOLLARS remains 500000000; this is a policy confirmation with no limit increase. Production top-ups remain open.
  - [x] Set Stripe and Cloudflare alerts ^loss-alerts needs:ops who:curt #external done:2026-12-13
    Stripe dispute/resolution, Radar fraud and unexpected-refund email alerts verified enabled; elevated-risk payment email enabled and persistence verified after reload. Cloudflare already has an enabled $10 account-wide budget email alert with an email destination and enabled R2 usage alerts. Configuration verified; no test messages or payment events sent. Evidence: docs/LOSS_MONITORING.md.
  Owner confirmed the existing $500 cutoff; Stripe risk/dispute emails and Cloudflare budget/usage email alerts are configured and verified. Ledger loss-budget enforcement already passes tests. Evidence: docs/LOSS_MONITORING.md.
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
- [x] Clear the npm audit warnings in development tools (glob, ws) ^dev-audit who:claude done:2026-12-13
  Found 2026-12-12 while adopting Tasklines; already there before. npm audit: 8 (5 moderate, 3 high), all in devDependencies; tally ships no production dependencies.
  Refresh the npm audit evidence, update vulnerable development dependencies with compatible versions and validate the full toolchain; keep production top-ups open.
  Updated Wrangler to 4.173.1 and ESLint to 10.17.0 with flat config; npm audit now reports zero vulnerabilities, including dev dependencies. CI audits the full tree. 338 tests, lint, manifest/vector checks, real Worker e2e and deployment dry run pass.
- [x] Roll out client-v0.1.1 to the four services ^client-0-1-1-rollout needs:js after:client-releases who:claude done:2026-12-13
  Owner approved updating and deploying all four services. Sync exact client-v0.1.1 bytes, validate each service, verify deployed commits and preserve open production top-ups.
  Deployed client-v0.1.1 to all four services through green PR checks and production workflows; independent live verification passed. Per-service checks, merge commits and workflow links are in docs/CLIENT_ROLLOUT.md. Production top-ups remain open.
- [x] Bind user Checkout idempotency before contacting the processor ^checkout-idempotency needs:js who:claude done:2026-12-13
  User vectors reproduce a changed-credit request accepted under the same key: the fake processor reuses the old session while the route reports new credit. Need durable request binding and first-result replay; preserve append-only history and document stored replies.
  Owner approved the fix. Keep claims and completed responses in the existing append-only idempotency store, bind keys across user routes and preserve the original Checkout parameters and successful result.
  Owner-approved fix binds raw user requests and original parameters before the processor, atomically reserves agent caps and permanently replays successful replies. Unknown pending outcomes stop after 23 hours. Retained Checkout records are exported and disclosed; recovery/concurrency vectors and append-only tests pass.
- [x] Tell DBA, and only DBA, whether an account holds any money (DECISIONS T29) ^holds-money who:claude needs:js done:2026-12-16
  holds_money in GET /v1/service/accounts/{account} for the dba service only; src/ledger/holds-money.test.js; spec, vector, privacy page. For DBA ^dormant-signup-accounts (owner approved 2026-12-16)
- [ ] Consider letting people transfer balance to each other, after legal advice ^balance-transfers needs:decide who:curt !low
  Owner 2026-12-16 (asked in session): moved here from hashbin.org B5. Stolen cards, chargebacks and money-transmission rules are the open questions
- [x] Spend-only service credit: a service can mark credit into an allowance that the user can spend there but never withdraw, move or refund ^spend-only-credit who:claude done:2026-12-19
  POST /v1/service/credits takes spend_only with into allowance (T30): spent first, never withdrawn, moved or refunded, and marked again when a service returns it. src/ledger/spend-only.js, guard in Book.post, vector credit-spend-only, a property test; npm test 468, lint and test:e2e pass.
- [x] An MCP server for a user's statement, allowances, rules and top-up links ^mcp-server needs:js,docs,tests who:claude done:2026-12-21
  docs/GAPS.md, "No MCP server". Every user step but paying has REST with a DBA device credential, but an agent helping an owner set up (fund the allowance a service charges on its first link, move money between allowances, set a recharge rule) has no tool. `/mcp` with `statement`, `set_allowance`, `move_allowance`, `set_rule` and `top_up`, which returns the Checkout link: entering a card stays with the cardholder in Stripe Checkout. Reuse the REST checks and caps; the operator tools are a separate step. Delete the GAPS.md row when done.
  Added stateless user MCP tools with DBA action checks, shared REST handlers and idempotency, Checkout-only top-ups under the existing agent cap, and discovery and client documentation. Verified 490 tests, lint, architecture and size checks.

## Architecture cleanup

Found in the review of 2026-12-20: where the code states one thing in several places, or reaches past a module boundary, and the tools that could have caught it.

- [x] Declare each LedgerDO op's access and idempotency in OPS, checked once in call() ^ops-access-table needs:js who:claude done:2026-12-20
  OPS (src/durable-objects/ledger-do.js) checks principals four ways (needs, system, inline isPaymentPrincipal, ad hoc), and processor_fee, external_refund and dispute check nothing but RULES. Make each op {access, idempotent, handler}; add a test that fails for an op without access, as for API_ROUTES.
  Declared {access, idempotent, handler} on every op in LedgerDO OPS using OP_ACCESS and enforced both once in LedgerDO.call() (including processor_fee, external_refund and dispute). Added src/durable-objects/ledger-do.test.js checking every op declares known access/idempotent/handler and rejects unauthorized principals. 474 tests, lint and size checks pass.
- [x] Move domain logic out of the OPS table into src/ledger/ ^ops-logic-to-ledger needs:js after:ops-access-table who:claude done:2026-12-20
  service_credit, opening and recharge_paid are written inline in OPS; the account_exists check is repeated in signup_context and prepare_signup. Each op should be one call into a ledger module.
  Moved inline domain logic out of LedgerDO OPS into src/ledger/: serviceCredit and recordOpening (services.js), recordRechargePaid (recharge.js), topupContext/signupContext/prepareSignup with shared assertNewAccount (checkouts.js), settleBatch and nextWithdrawalDue (allowances.js), freezeAccount (transfers.js), reverseTxn (spend-only.js), requireTxn and loss-budget option in trialBalance (queries.js), and account-ensure inside statement/exportAccount/accountSummary. Every OPS handler is now a single ledger call. 474 tests, lint and size checks pass.
- [x] Keep raw SQL behind Book and named state modules ^book-sql-boundary needs:js after:ops-logic-to-ledger who:claude done:2026-12-20
  About ten modules call book.sql.exec on tables defined in schema.js. Give each table one owning module, and fail a test or lint rule when book.sql is used anywhere else.
  Declared TABLE_OWNERS in src/ledger/schema.js assigning every schema table to one owning module; added Book.exec(), Book.holdServices() and Book.idempotencyResponse(); replaced all book.sql.exec calls across the 8 state modules with book.exec() and routed cross-module state reads through each table's owning module. Added src/ledger/sql-boundary.test.js enforcing zero book.sql usage, single-module writes, and single-module reads for operational state tables. 478 tests, lint and size checks pass.
- [x] Declare account types once, in an ACCOUNT_TYPES table in src/ledger/accounts.js ^account-types-table needs:js who:claude done:2026-12-20
  Types are spread across the header comment, CONSTRAINED, parseAccount's if chain and about 56 string literals in src/ledger. Derive parseAccount, CONSTRAINED and the type names from one table; rules.js uses the names.
  Added ACCOUNT_TYPES table in src/ledger/accounts.js deriving ACCOUNT_TYPE, CONSTRAINED and parseAccount; updated rules.js, book.js, schema.js, queries.js and books.js to use ACCOUNT_TYPE/CONSTRAINED; added src/ledger/accounts.test.js. 470 tests, lint and size checks pass.
- [x] Confine the payments:/stripe: id aliases to the storage boundary ^payment-compat-boundary needs:js after:account-types-table who:claude done:2026-12-20
  payment-compat.js helpers are called from book.js, schema.js, accounts.js, rules.js and ledger-do.js. Translate once where ids are stored and read, so rules and ops see only logical names. Stored ids never change (append-only).
  Confined payment-compat.js alias translation (payments:/stripe:, system:payments/system:stripe) solely to Book (src/ledger/book.js). Moved logical PAYMENT_PRINCIPAL to accounts.js and logical isPaymentPrincipal to rules.js; schema.js, accounts.js, rules.js, payment-provider.js and ledger-do.js see logical names only while stored append-only ids stay unchanged. Boundary test enforces book.js as sole importer. 471 tests, lint and size checks pass.
- [x] One definition each for the day length, the top-ups-open gate and amount validation ^shared-constants needs:js who:claude done:2026-12-20
  86_400_000 is defined in six files; env.LAUNCH_APPROVED === 'true' is tested in five places; api/user.js has its own int() beside assertAmount. Export DAY_MS, a topupsOpen(env) helper and use assertAmount everywhere.
  Exported DAY_MS and topupsOpen(env) from src/config.js and replaced local int() checks in api/user.js, payments/topups.js, api/operator.js and ledger/recharge.js with assertAmount/assertNonNegative. 468 tests, lint and size checks pass.
- [x] Bring the AGENTS.md repository map up to date, and test it against src/ ^agents-map-check needs:js,docs who:claude done:2026-12-20
  The map omits about half of src/ledger and most of src/payments (provider.js, events.js, stripe-provider.js, topups.js). Add a check that every source directory and top-level module is named in the map.
  Updated AGENTS.md Repository map to include every top-level src/ module and every non-vendor module in src/api, src/auth, src/durable-objects, src/ledger, src/payments and src/archive. Added test/agents-map.test.js checking coverage and flagging stale module names. 480 tests, lint and size checks pass.
- [x] Identify tools that would have flagged these issues, and recommend which to adopt ^arch-tooling-survey needs:js who:claude done:2026-12-20
  Try each against this repo and report what it finds: import-boundary rules (dependency-cruiser, eslint-plugin-boundaries or no-restricted-imports/no-restricted-syntax), duplicate code and repeated literals (jscpd, eslint-plugin-sonarjs no-duplicate-string), magic numbers, unused exports (knip), complexity limits, and repo-specific fitness tests (OPS access, book.sql use, docs map). Prefer few dev dependencies; tally ships none in production.
  Evaluated built-in ESLint 10 rules, Vitest fitness tests, jscpd, dependency-cruiser, knip, eslint-plugin-sonarjs and eslint-plugin-boundaries against both 969cb3a and dd5b72d. Report and recommendations in docs/ARCH_TOOLING_SURVEY.md: recommend zero-new-dep core (ESLint no-restricted-imports/no-restricted-syntax/complexity ratchet + Vitest fitness & import-cycle tests), with jscpd (+9 pkgs) or dependency-cruiser (+43 pkgs) as optional add-ons; skip sonarjs, boundaries, global no-magic-numbers and knip-in-CI. Owner to pick for ^arch-tooling-ci.
- [x] Add the chosen architecture checks to npm scripts, the pre-push hook and CI, so a failing check blocks deploy ^arch-tooling-ci needs:js,review after:arch-tooling-survey who:claude done:2026-12-20
  Owner picks from ^arch-tooling-survey. Wire into npm run lint or its own script, the pre-push hook and the deploy workflow; record a baseline that may only shrink, as with the file-size check.
  Owner picked 2026-12-20: zero-new-dep core (ESLint boundary/syntax/max-depth rules + complexity ratchet + Vitest fitness & import-cycle tests).
  Implemented owner-selected zero-new-dep architecture checks: non-overlapping ESLint layer/syntax/max-depth rules (eslint.config.js), ratcheting complexity baseline and static import-cycle check (scripts/check-arch.mjs, scripts/arch-baseline.json, scripts/check-arch.test.js), flattened index.js handleApi nesting, wired npm run check:arch into .githooks/pre-push, ci.yml, deploy.yml and deploy-preview.yml. 485 tests, lint, check:file-sizes and check:arch pass.
- [x] Add the architecture checks to the client release and the docs, and say how to handle a finding ^arch-tooling-release needs:js,docs after:arch-tooling-ci who:claude done:2026-12-20
  Run the same checks in npm run client:release for packages/client; document them in AGENTS.md (Commands and Conventions): fix the structure rather than suppress a finding, and never raise a baseline.
  Added verifyClientArchitecture() in scripts/client-release.mjs (ESLint + check-arch.mjs --client on distributed packages/client/src files, with regression test in scripts/client-release.test.js), updated packages/client/README.md and AGENTS.md (Commands and Conventions: fix structure rather than suppress findings, never raise a baseline). 486 tests, lint, check:file-sizes, check:arch, client:release and test:e2e pass.
- [x] Simplify Stripe adapter and client complexity baselines ^simplify-stripe-provider needs:js who:claude done:2026-12-20
  Decomposed stripe-provider.js (readWebhook 44, recharge 12) into per-event translators and stripe.js (stripeRequest 18, createCheckoutSession 15) into request/checkout helpers; baseline 23 → 19. 486 tests, lint, check:file-sizes and check:arch pass.
- [x] Simplify payment event booking and recharge complexity baselines ^simplify-payment-flows needs:js who:claude done:2026-12-20
  Decomposed events.js::bookPaymentEvent (21) into per-kind handlers and extracted executeRecharge from recharge.js::runRecharges (11); baseline 19 → 17. 486 tests, lint, check:file-sizes and check:arch pass.
- [x] Simplify auth and API routing complexity baselines ^simplify-auth-and-routing needs:js who:claude done:2026-12-20
  Decomposed dba.js (authenticateDba 19, dbaIssuer 14), agents.js::agentOf (11) and index.js::handleApi (14); baseline 17 → 13. 486 tests, lint, check:file-sizes and check:arch pass.
- [x] Simplify core ledger posting and service complexity baselines ^simplify-ledger-core needs:js who:claude done:2026-12-20
  Decomposed services.js::registerService (17), rules.js::checkPosting (16), payments.js::recordTopup (14), allowances.js::runWithdrawals (13) and book.js::post (11); baseline 13 → 8. 486 tests, lint, check:file-sizes and check:arch pass.
- [x] Simplify ledger exports, archive and books complexity baselines ^simplify-ledger-exports needs:js who:claude done:2026-12-20
  Decomposed archive.js::recordArchive (14), recharge.js::claimRecharges (12), r2.js::archiveReport (12), books.js::buildBooks (11), export.js::exportBook (11) and user-export.js::exportAccount (11); baseline 8 → 2 (only packages/client remains). 486 tests, 46 user / 20 signup / 24 client vectors, lint, check:file-sizes, check:arch, client:release and test:e2e pass.
- [x] @tally/client 0.1.2: stop refresh() from counting an in-flight settlement twice in the allowance view ^client-inflight-view needs:tests who:claude done:2026-12-21
  Found from subetha ^invite-hold-flake: flush() sends settlements without the account lock, so refresh() applies tally's already-reduced hold while state.inflight still holds the same amount; the allowance (and available()) reads that amount low until the result is applied.
  client-v0.1.2: flush() holds each account's lock from sending a settlement until its result is applied, so refresh() and lease renewals no longer subtract it twice. New meter tests reproduce it on the real Worker (1,990,000 vs 1,995,000 before). npm test (492), 24/24 conformance, lint, file sizes, check:arch (send 14 -> 13), test:e2e pass.
