# tally: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/82743030a7407ae35a89abcde853a261e8251a09134b2a2c74a07f55ff42eede/docs/formats/tasklines.md):
the only record of what is being done and what is left. Completed work is in
[TASKS-done.md](TASKS-done.md). Agents: see "Work tracking" in
[AGENTS.md](AGENTS.md). It replaced `STATUS.md` on 2026-12-12; old row IDs are task names
(`^L2`, `^B11`). `T…` decisions stay in [`docs/DECISIONS.md`](docs/DECISIONS.md).

Production: first deployed 2026-12-11 (`2e849cc`); top-ups opened 2026-12-12 after the owner
authorized it (`^L5`). Design: [`docs/PLAN.md`](docs/PLAN.md).

- @curt Owner can:decide,review,ops,secrets,release
- @claude Coding agent can:js,tests,docs
- @subetha subetha.us, in ../subetha

## Phase 2: services onto tally (PLAN §8)

All four service migrations and their owner sign-offs are complete. On 2026-12-13 the owner
approved the completed checks and explicitly instructed marking the corresponding tasks done.
Historical progress logs are in [`todo/phase2_status.md`](todo/phase2_status.md).



## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit.

- [ ] Check the books after the first paid top-up with the fee ^first-topup-check who:claude
  The fee's posting from a real webhook is covered only by tests so far. Compare Stripe's actual fee with the card cost charged, and the fee with revenue:tally.
  Owner 2026-12-31 (asked in session): agents may run this as a guided session with the owner present, using the owner's signed-in Chrome. Limits: the owner starts the session, signs in and approves; agents never type passwords or add money; it shares the $25 total agreed for live checks. Prepare everything first. If no paid top-up has happened yet, wait for one.
- [ ] Monthly reconciliation of metered costs against the Cloudflare invoice ^invoice-reconcile who:claude start:2027-01-25
  §4.1.7. Per-operation costs are measured into `src/costs.js` by row counts on the real schema, but have not been checked against a bill.
  Cloudflare's October and November 2026 invoices were the $5.00 plan with no usage charge. Steps: docs/business/reserve.md; record usage in USAGE_COSTS (src/books.js). December 2026 is tally's first month.
  Owner 2026-12-31 (asked in session): agents do the monthly bookkeeping from one bill the owner downloads (tally ^monthly-bills, from 2027-01-25). Ask the owner before any price changes. Never commit the bill itself.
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
  - [ ] Keep a review log ^review-log who:claude after:reserve-model start:2027-01-25
    - [x] Document the approved reserve model and initialize its review log ^reserve-review-setup who:claude needs:docs done:2026-12-15
      Model and monthly/quarterly procedures in docs/business/reserve.md; log opened in docs/business/reviews.md. Cash held and service obligations are still unverified.
    Log opened 2026-12-15 (docs/business/reviews.md). Owner: confirm the operator-owned reserve cash, and hold the first review in January 2027.
    Owner confirmed 2026-12-15 that nothing is set aside yet: reserve held is published as $0. Left: hold the first review in January 2027.
    Owner 2026-12-31 (asked in session): agents do the monthly bookkeeping from one bill the owner downloads (tally ^monthly-bills, from 2027-01-25). Ask the owner before any price changes. Never commit the bill itself.
  - [x] Collect each service's outstanding prepaid obligations for the reserve target ^service-obligations who:claude needs:docs done:2026-12-15
    Owner chose the upper bound 2026-12-15: 78.2% of settled revenue, from closed months (docs/business/reserve.md). Null until the first month closes; excludes prepaid work sold before 2026-12-12.
- [ ] Draft December's invoice reconciliation and the January price review for the owner ^january-review-draft who:claude needs:docs start:2027-01-26
  Owner asked for this 2026-12-16. From /v1/books and Cloudflare's December invoice (out around January 25): fill USAGE_COSTS, the reconciliation row and a draft review in docs/business/reviews.md, following docs/business/reserve.md. The owner decides prices and funding; invoice-reconcile and review-log stay the owner's to tick.
- [ ] Download last month's Cloudflare bill, with Anthropic's and Twilio's if they were used, and give Claude the files ^monthly-bills needs:ops who:curt start:2027-01-25 every:1m
  Owner 2026-12-31 (asked in session): one bill a month serves cronly, hashbin.org, subetha, device-based-auth, tally and todospace..

## Launch blockers

All five passed. Their progress logs, as `STATUS.md` had them, are in
[`todo/launch_status.md`](todo/launch_status.md).

## Backlog

- [x] Leave the domains out of deployments, and give secrets only to the steps that use them ^narrow-deploy who:claude needs:ops,tests done:2027-01-01
  Wrangler 4.173.1 touches custom domains only when the settings name some, and removes none. So the deploy token needs no right to the devicebasedauth.org zone. Before, npm ci and the tests ran with the live Stripe key and the operator key too. Left: a token that edits only the two Workers.
- [x] SubEtha releases its diagnostics client (its ^diag-client) ^diag-ready who:subetha #external done:2026-12-28
  SubEtha's client is on its main and live, 2026-12-23
  Finished in subetha as ^diag-client on 2026-12-23 (tasklines audit --fix)
- [x] "Report a problem": send a diagnostic log through SubEtha ^diagnostics needs:tests who:claude after:diag-ready done:2026-12-23
  Owner decisions 2026-12-22. An app sends a log only when the person agrees: they press "Report a problem", or accept the offer made after an error. They see exactly what will be sent first. Tokens, keys and message contents are always removed. Reports are encrypted on the sender's device; only the topic's owner, and agents the owner gives a read-only key, can read them. Everyone can report, signed in or not. An unpaid user can send 5 reports an hour and 20 a day from one device; a report sent in parts counts once.
  Use SubEtha's diagnostics client, with this app's topic in its configuration (none in a fork until its owner sets one), and record this app's own steps and errors. Cover statements, top-ups and transfers, by request id. Never record payment details or amounts the person hasn't chosen to include. Test that reporting works signed out, that planted secrets are removed, and that nothing is sent without agreement. Disclose it where the app says what it sends.
  Claimed with --force: SubEtha's client is on its main and live (see ^diag-ready), which is what this waited for
  Done 2026-12-23: SubEtha's client (fda618b) is vendored and pinned; the statement page records its steps, failed requests and errors and shows a button and an offer, all off without the PROBLEM_REPORTS variable. Tests plant amounts, card details, keys, account ids and notes and open the sealed report (frontend/js/problem-reports.test.js, and in Chrome test/browser/problem-reports.test.js, in CI). The owner still has to make the topic with 'subetha reports init @you/tally-reports' and put its line in the repository variable TALLY_PROBLEM_REPORTS
- [-] Consider letting people transfer balance to each other, after legal advice ^balance-transfers needs:decide who:curt !low
  Owner 2026-12-16 (asked in session): moved here from hashbin.org B5. Stolen cards, chargebacks and money-transmission rules are the open questions
  Curt chose “Close the proposal for now.”
- [ ] Operator tools over MCP: list_services and register_service, so a service's owner setup needs no hand-made request ^operator-mcp who:claude needs:js,tests #feature
  Found 2026-12-25 while scripting todospace's setup: /mcp has no operator tools, so only POST /v1/admin/services registers a service, and it answers the service key in plain text, which must not pass through a model's context. Have the caller send a one-time public key (seal_to) and get the key sealed to it, as devicebasedauth.org's create_api_key does (secrets sealed, never in the tool's answer), on the route and the tool both. Keep today's rules: the operator's account, a recent confirmation, and X-Operator-Key as a header, never an argument. Also say when a service was already registered and no key was made: today the answer just lacks service_key.

## Architecture cleanup

Found in the review of 2026-12-20: where the code states one thing in several places, or reaches past a module boundary, and the tools that could have caught it.
