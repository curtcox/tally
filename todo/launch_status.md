# Launch blocker logs

Moved verbatim from `STATUS.md` (Launch blockers) when it became [`TASKS.md`](../TASKS.md) on 2026-12-12.

## L1: Enable deployment

Status: ✅. Owner: `ops`

First production deploy passed 2026-12-11 ([run](https://github.com/curtcox/tally/actions/runs/48919951405), `2e849cc`). Initial public checks verified the expected build with top-ups closed, local auth/writes disabled and unsigned webhooks refused. All five secrets and three variables are stored; operator id comes unchanged from the credential's `acct` claim. Private archive and main-only GitHub environment exist. Owner approved and verified `TALLY_DEPLOY_ENABLED=true`; production was held at `TALLY_LAUNCH_APPROVED=false` through acceptance, then opened under L5. Owner's operator key is in macOS Keychain (`org.tally.operator`, `production`). Authenticated books checks passed 2026-12-12. Steps: [`docs/LAUNCH.md`](docs/LAUNCH.md)

## L2: Register tally as a DBA first-party audience

Status: ✅. Owner: `dba`

Audience live in production (DBA 7f16d69, 2026-12-11). Owner approved `tally-operator` enrollment with hourly Account owner confirmation; key in macOS Keychain, account configured in GitHub. Authenticated books checks passed 2026-12-12 (docs/LAUNCH.md §4). DBA 458c652 adds the ledger to explicit joined consent, with its summary URL and only `tally:account:read` enabled for service tokens; public production catalog/discovery verified. Tally stays outside the MCP connector catalog because it has no MCP server. The DBA service key, opening credit and allowance are provisioned; owner approved tally-only joined consent on 2026-12-12, and the fresh live summary is active with shared/held credit matching reconciliation; other service sharing stays off. DBA 5e61617 adds resumable enrollment and approval windows defaulting to 15 minutes, with preferences up to 96 hours; agent launch work explicitly requests 96 hours. PLAN §8.0 lists the tally actions

## L3: Stripe products and webhook

Status: ✅. Owner: `ops`

Live setup completed 2026-12-12: separate credit/card-cost products, restricted `tally production` key with six approved permissions, active production webhook with nine events and snapshot `2025-02-24.acacia`. Live key and signing secret saved in GitHub production, live product ids configured; closed deployment [passed](https://github.com/curtcox/tally/actions/runs/49015943881). Preview retains separate `TALLY_STRIPE_TEST_*` settings and its accepted test setup (L4). Preflight refuses opening production with a test key. Owner declined rotation of the previously exposed test key; it remains unchanged

## L4: Live test-mode check

Status: ✅. Owner: `ops`

Passed 2026-12-12 on isolated preview: authenticated books before/after each stage, $5 credit top-up, $5 refund, separate disputed payment and account freeze, late fee recovery, automatic and manual webhook retries without duplicate postings. Final journal: 2 top-ups, 2 processing fees, 1 refund, 1 dispute; all invariant checks pass. Same-zone issuer routing and asynchronous fee bugs fixed; refund/dispute event-ordering regression also covered. Production books checks pass, top-ups closed. Evidence: [`docs/LAUNCH_ACCEPTANCE.md`](docs/LAUNCH_ACCEPTANCE.md)

## L5: `LAUNCH_APPROVED=true`

Status: ✅. Owner: `ops`

Owner explicitly approved opening on 2026-12-12. GitHub production `TALLY_LAUNCH_APPROVED=true`; production [deployment passed](https://github.com/curtcox/tally/actions/runs/49053586176). Live build/config show top-ups open, card controls are enabled, authenticated books sum to zero and deep invariants have no problems; the loss budget is clear. Local-dev access, unauthenticated top-ups and unsigned Stripe webhooks remain refused. No payment was started by final checks
