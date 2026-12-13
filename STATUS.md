# tally Project Status

**This file is the single source of truth for project status.** If another document disagrees
with it, this file wins and the other document is stale.

- **Last audited:** 2026-12-12
- **Production:** first deployed on 2026-12-11 (`2e849cc`), with top-ups closed. The public health,
  config and access checks and deployment workflow pass. All deployment settings are stored;
  automatic main deployments are enabled (L1). Authenticated operator books checks passed.
  Isolated Stripe preview payment, refund, dispute and retry acceptance passed (L4).
  Four service keys are provisioned and all four services redeployed. All three opening
  credits are reconciled and restored as their allowances; cronly remains
  at zero (owner choice). The journal has exactly three openings and three allocations, with
  no duplicates; books and service allowance checks pass. Owner-approved tally-only balance
  sharing and the live DBA joined summary passed (L2). Live statement sign-in, reload, history,
  export reconciliation and sign-out passed. Setup and acceptance in LAUNCH.md are complete;
  the owner authorized opening, and production top-ups are open (L5). Authenticated final books
  and deep invariant checks pass, with zero problems.
- **Overall:** Phase 1 (the ledger, its API, the client library and the statement page) is built
  and tested. Phase 2's code is done: cronly (282c137), devicebasedauth.org (1d47082), hashbin.org
  (874f87a) and subetha.us (9901e97) run on tally, pushed to their main branches. Service keys,
  opening balances and allowances are provisioned, and live joined consent and statement/export
  acceptance passed. Separate service rollout follow-ups are listed below.
  Production top-ups are open after owner authorization on 2026-12-12.

Design: [`docs/PLAN.md`](docs/PLAN.md). Decisions: [`docs/DECISIONS.md`](docs/DECISIONS.md).

---

## How this file works

| Symbol | Meaning |
|--------|---------|
| ✅ | Done and verified |
| 🚧 | In progress |
| 🟨 | Implemented; live acceptance or an owner step remains (see notes) |
| ⬜ | Not started |
| ❓ | Needs a decision or information from the project owner |

**Owner** says who can move an item forward:

- `code`: can be done entirely in this repo (by a contributor or an agent)
- `ops`: needs dashboard or credential access (Cloudflare, Stripe, DNS); project owner only
- `dba`: needs a change in the device-based-auth repo

IDs are stable. `T…` decisions are in `docs/DECISIONS.md`. `L…` are launch blockers and `B…` are
backlog items. Reference them in commits.

---

## Phase 1: the ledger

| Item | Status | Notes |
|------|--------|-------|
| Double-entry, append-only book in one SQLite Durable Object (T1) | ✅ | `src/ledger/`, `src/durable-objects/ledger-do.js`; triggers refuse UPDATE and DELETE on history |
| Posting rules, one unit test each | ✅ | `src/ledger/rules.js`, `book.test.js` |
| Leases, withdrawals, auto-allowance rules (T8) | ✅ | A hold debit other than a settlement can never uncover a lease (found by the property tests) |
| Transfers with limits and new top-up hold (T7) | ✅ | |
| Payments: top-ups, fees, refunds, dashboard refunds, disputes (T3, T6, T16, T18) | ✅ | Fake Stripe in tests; live test-mode check is L4 |
| Property tests (fast-check, T22) | ✅ | `src/ledger/properties.test.js` |
| Concurrency tests | ✅ | `src/ledger/concurrency.test.js` (DO level); `scripts/e2e-local.mjs` (workerd) |
| No-floats scan | ✅ | `src/ledger/no-floats.test.js` |
| Worker routes, access table, idempotency at the edge | ✅ | `src/index.js` `API_ROUTES` |
| DBA auth (vendored verifier 05818ee), service keys (T9), operator | ✅ | `src/auth/` |
| Client library `@tally/client` (T19) | ✅ | `packages/client`; `npm run client:sync` |
| End-to-end test | ✅ | In process (`test/e2e.test.js`) and against `wrangler dev` (`npm run test:e2e`) |
| Statement page | ✅ | `frontend/`; live sign-in, shared balance and three funded allowances, all nine opening/allocation history rows, reload persistence, disabled card top-ups, export and sign-out passed 2026-12-12. The private export matches the owner and reconciled journal: exactly three openings and three allocations, no duplicates, every running balance replays, no production card payments. Read-only four-day test credential with a 96-hour approval window; browser key cleared on sign-out. Evidence: docs/LAUNCH_ACCEPTANCE.md |
| `/health`, `?deep=1`, `/.well-known/dba-site.json`, `/v1/config` | ✅ | |
| Agent-started top-up cap (was B7) | ✅ | `src/auth/agents.js`, `src/ledger/agent-topups.js`: a top-up an agent browser starts counts against $50 per account per 24 hours (`AGENT_TOPUP_DAILY_MICRODOLLARS`), paid or not, keyed by its Idempotency-Key; past it `403 agent_topup_cap`. The booked top-up's memo says which agent, and the statement page warns. It replaces DBA's cap (DBA OA §13.3), which went with DBA's Checkout. Tests: `src/api/agent-topups.test.js`. DBA's live check 1.2(c) now happens at tally |
| Operator export (was B4) | ✅ | `GET /v1/admin/export?part=balances\|journal` (`src/ledger/export.js`): the whole book in pages that make one snapshot at `as_of_seq`, even while postings arrive. Balances sum to zero, and the journal replays to them (`src/ledger/export.test.js`) |
| Refunds Stripe fails later (was B3) | ✅ | `refund.failed`, or `refund.updated` to `failed` or `canceled`: the webhook reverses the refund's booking once, whether tally made the refund or it came from the dashboard. The money goes back to the user's balance, and a dashboard refund's loss comes back off `stripe:fees` (T25, `recordFailedRefund` in `src/ledger/payments.js`). Tests: `src/payments/stripe.test.js` and a property-test command |
| Recent sign-in for operator routes (was B6) | ✅ | Operator routes also need a `DBA-Confirmation` approved within `OPERATOR_RECENT_SECONDS` (900) and not by timeout, checked offline (`requireRecentSignIn` in `src/auth/principal.js`). Bearer access tokens can't carry one, so the owner uses a device credential issued with `confirm` (DBA spec/credential.md §9) and confirms it before an operator session. LocalDev is unchanged. Tests: `src/index.test.js` |
| Joined-view summary for DBA (was B5) | ✅ | `GET /v1/dba/summary` (`src/ledger/summary.js`) in the shape of DBA's joined view (balance, held, settled today and this month, refundable, per-service allowances). It accepts DBA's `joined-view` service token only there, and only a 5-minute, read-only one, as the siblings do. Discovery now gives `summary_url` and `service_tokens: ["joined-view"]`. For DBA to show tally, DBA's `FIRST_PARTY` needs a tally entry with this `summary_url` and `tally:account:read` in `SERVICE_ACTIONS` (part of L2). Tests: `src/api/summary.test.js` |
| Saved-card auto-recharge (was B1, T12) | ✅ | `save_card` on a top-up keeps the card on a Stripe customer. `PUT`/`DELETE /v1/recharge` set the rule or forget the card. A cron run every minute (`src/payments/recharge.js`) charges due accounts off-session, idempotent on the attempt id, and books them as `topup`. At most 3 a day, within the deposit and first-week limits. A refusal pauses the rule; frozen accounts and agent browsers are excluded. The statement page shows it. Tests: `src/api/recharge.test.js` |
| Monthly archive to R2 (was B2, T20) | ✅ | A copy only. A daily cron run (`17 3 * * *`, `src/archive/r2.js`) writes each month an hour after it closes to the private `ARCHIVE` bucket as `journal/YYYY-MM.ndjson`: a header, then the export's journal lines. Each file names the SHA-256 of the one before; the chain's links are kept, append-only, in `archives`. `GET /v1/admin/archives?verify=1` reads every file back and checks hashes, headers and seq ranges. Nothing is deleted from the book. Tests: `src/archive/r2.test.js` |
| Users export their own data (B9; PRINCIPLES §3.1.1) | ✅ | `GET /v1/export` (`src/ledger/user-export.js`, format in [`docs/EXPORT.md`](docs/EXPORT.md)): everything tally holds for the caller, in pages that make one snapshot; the history replays to the balances. Action `tally:statement:read`. The statement page's "Download my data" saves it as one file. A test fails if a new table is left out. Tests: `src/ledger/user-export.test.js`, `src/api/export.test.js` |
| Disclosure page (B10; PRINCIPLES §10.1, §10.4) | ✅ | `/privacy` (`frontend/privacy.html`): what tally records, for how long, and who sees it. The statement page links it before sign-in, at the top-up form and in the footer. Tests: `frontend/js/privacy.test.js` |
| Loss budget (B11; PRINCIPLES §4.3.1) | 🟨 | Once `stripe:fees` is more than `LOSS_BUDGET_MICRODOLLARS` negative ($500, provisional until the owner sets it), top-ups and sign-ups answer `503 loss_budget_reached` and no new recharge starts. Everything else goes on. `GET /v1/admin/books` shows it. Tests: `src/ledger/loss-budget.test.js` |
| Service protocol spec and vectors (B13; PRINCIPLES §3.3.1) | ✅ | [`spec/`](spec/service-protocol.md): 14 vectors, run in `npm test` and, against workerd, in `npm run test:e2e` |
| Machine-readable prices (B14; PRINCIPLES §4.2.4) | ✅ | `GET /v1/prices`, from `src/prices.js` and `src/costs.js` |
| Launch, self-hosting and gaps guides (B15) | ✅ | [`docs/LAUNCH.md`](docs/LAUNCH.md), [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md), [`docs/GAPS.md`](docs/GAPS.md) |
| Measured `OPERATIONS` count for breakeven (PLAN §7) | ✅ | `src/costs.js`, checked exactly by `src/costs.test.js` (the test storage counts billed rows, indexes included). A settlement writes 16 rows and its replay 0, so S is 19 µ$, inside the 21 the services price against |

## Launch blockers

| ID | Item | Status | Owner | Notes |
|----|------|--------|-------|-------|
| L1 | Enable deployment | ✅ | `ops` | First production deploy passed 2026-12-11 ([run](https://github.com/curtcox/tally/actions/runs/48919951405), `2e849cc`). Initial public checks verified the expected build with top-ups closed, local auth/writes disabled and unsigned webhooks refused. All five secrets and three variables are stored; operator id comes unchanged from the credential's `acct` claim. Private archive and main-only GitHub environment exist. Owner approved and verified `TALLY_DEPLOY_ENABLED=true`; production was held at `TALLY_LAUNCH_APPROVED=false` through acceptance, then opened under L5. Owner's operator key is in macOS Keychain (`org.tally.operator`, `production`). Authenticated books checks passed 2026-12-12. Steps: [`docs/LAUNCH.md`](docs/LAUNCH.md) |
| L2 | Register tally as a DBA first-party audience | ✅ | `dba` | Audience live in production (DBA 7f16d69, 2026-12-11). Owner approved `tally-operator` enrollment with hourly Account owner confirmation; key in macOS Keychain, account configured in GitHub. Authenticated books checks passed 2026-12-12 (docs/LAUNCH.md §4). DBA 458c652 adds the ledger to explicit joined consent, with its summary URL and only `tally:account:read` enabled for service tokens; public production catalog/discovery verified. Tally stays outside the MCP connector catalog because it has no MCP server. The DBA service key, opening credit and allowance are provisioned; owner approved tally-only joined consent on 2026-12-12, and the fresh live summary is active with shared/held credit matching reconciliation; other service sharing stays off. DBA 5e61617 adds resumable enrollment and approval windows defaulting to 15 minutes, with preferences up to 96 hours; agent launch work explicitly requests 96 hours. PLAN §8.0 lists the tally actions |
| L3 | Stripe products and webhook | ✅ | `ops` | Live setup completed 2026-12-12: separate credit/card-cost products, restricted `tally production` key with six approved permissions, active production webhook with nine events and snapshot `2025-02-24.acacia`. Live key and signing secret saved in GitHub production, live product ids configured; closed deployment [passed](https://github.com/curtcox/tally/actions/runs/49015943881). Preview retains separate `TALLY_STRIPE_TEST_*` settings and its accepted test setup (L4). Preflight refuses opening production with a test key. Owner declined rotation of the previously exposed test key; it remains unchanged |
| L4 | Live test-mode check | ✅ | `ops` | Passed 2026-12-12 on isolated preview: authenticated books before/after each stage, $5 credit top-up, $5 refund, separate disputed payment and account freeze, late fee recovery, automatic and manual webhook retries without duplicate postings. Final journal: 2 top-ups, 2 processing fees, 1 refund, 1 dispute; all invariant checks pass. Same-zone issuer routing and asynchronous fee bugs fixed; refund/dispute event-ordering regression also covered. Production books checks pass, top-ups closed. Evidence: [`docs/LAUNCH_ACCEPTANCE.md`](docs/LAUNCH_ACCEPTANCE.md) |
| L5 | `LAUNCH_APPROVED=true` | ✅ | `ops` | Owner explicitly approved opening on 2026-12-12. GitHub production `TALLY_LAUNCH_APPROVED=true`; production [deployment passed](https://github.com/curtcox/tally/actions/runs/49053586176). Live build/config show top-ups open, card controls are enabled, authenticated books sum to zero and deep invariants have no problems; the loss budget is clear. Local-dev access, unauthenticated top-ups and unsigned Stripe webhooks remain refused. No payment was started by final checks |

## Phase 2: services onto tally (PLAN §8)

| Service | Status | Notes |
|---------|--------|-------|
| cronly | 🟨 | Code done on cronly main (282c137, owner chose main over a PR; no real balances, so no freeze, drain or openings). Charges run through `localMeter` inside cronly's storage transactions; `meter.ensure` renews outside them. Stripe, deposits and the transactions API are gone. New prices are in PLAN §7. cronly's local acceptance (`npm run test:local`) passed against `wrangler dev` of tally: trial balance zero, `revenue:cronly` settled. Registered, key stored and production redeployed 2026-12-12. The owner chose a zero starting allowance; a live settlement awaits funding. |
| devicebasedauth.org | 🟨 | Code done on DBA main (1d47082, owner chose main). Charges run through `localMeter` in the account's storage transaction; a short lease leaves it, renews and runs it again; the alarm settles. Stripe Checkout, the webhook and the `stripe` dependency are gone. Paid sign-up uses T14 (`POST /v1/service/signups`). Only the owner's account held a balance: it shows as `pre_tally_balance_microdollars` for an opening entry. New prices are in PLAN §7. Registered with weekly settlement and 30-day leases; `DBA_TALLY_KEY` stored and production redeployed. Return origin configured. Opening credit and its allowance restored 2026-12-12. Owner-approved tally-only joined consent and live summary acceptance passed |
| hashbin.org | 🟨 | Code done on hashbin main (5611b97, 34397ad, 874f87a; owner chose main). Prices checked against tally's overhead (3f3d0f6, was B8): at most 0.23% of a charge, inside hashbin's 8% `revenueKept` margin; none changed. The UserProfile meters every charge (debits, the download float, personal aliases, site events) against the user's hashbin allowance, keyed by the linked DBA account (T10); `meter.refund` (new in the client) returns unsettled use, and settled money comes back by `service_credit`. Alias purchases settle at once so sale proceeds come from `revenue:hashbin`. The webhook and its double-credit gap are gone with Stripe; deposits and donations answer 410 with the top-up URL (T11). Prices unchanged (PLAN §7). Only the owner's balance is real: it shows as `pre_tally_balance_cents` for an opening entry. Registered with weekly settlement and 30-day leases; `HASHBIN_TALLY_KEY` stored. Production repair 40762be passed all deployment gates and the live build check. Verified opening credit and its allowance restored 2026-12-12; journal and scoped service account checks match the source exactly, with no duplicate postings. Follow-up 6f9c14d refreshes explicit balance reads; the live dashboard shows the restored allowance. Legacy Stripe retirement remains (hashbin L24). |
| subetha.us | 🟨 | Code done on subetha main (9901e97, owner chose main). Each AccountDO meters against the payer's subetha allowance. The payer is the linked DBA account (T10; a Clerk organisation account is paid by the identity linked to it). The AccountDO funds a small local pool before each action, so caps, reservations, topic leases and history are unchanged. What is left goes back by `meter.refund`, or by `service_credit` into the allowance (T24, new here; also funded-invite gifts and unclaimed credit). A credit keeps its idempotency key until tally answers. The alarm settles. Removed: Stripe Checkout, the webhook, auto-recharge (tally auto-allowance rules), reconciliation and the top-up fee. The checkout route answers 410 `money_moved`. Tiers come from `topups_12mo_microdollars` (T13). Only the owner's balance is real: each account's old balance shows once as `pre_tally_balance_usd_micros` for an opening entry. Prices: PLAN §7. Tests: 609 API tests against a fake tally, and 49 browser e2e tests against `e2e/mock-tally.mjs`. Registered with weekly settlement and 30-day leases; production `TALLY_KEY` stored and redeployed. Verified opening credit and its allowance restored 2026-12-12. Legacy Stripe retirement remains (subetha `infra/secrets.md`). |

## Backlog

| ID | Item | Owner | Notes |
|----|------|-------|-------|
| B12 | ✅ Launch deadlock: DBA charges for credentials, its charges need a tally key, and tally's operator needs a credential to make one | `dba` | Fixed and live (DBA 7f16d69; owner approved 2026-12-11): a credential for tally alone is free (5 a day, and only when a person approves), and so is confirming it |
| — | B1–B11 and B13–B15 are built (rows above). The other gaps against the ecosystem principles are listed, with plans, under "Deviations" in [`AGENTS.md`](AGENTS.md#deviations). New items take the next number, B16 | | |
