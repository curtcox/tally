# Stripe test-mode acceptance — 2026-12-12

L4 passed on the isolated `tally-preview` Worker at
`https://tally-preview.devicebasedauth.org`, with local authentication disabled. Every dollar
amount below is simulated Stripe test money in preview. No account ids or credentials are recorded.
Production top-ups stayed closed during this acceptance; authenticated production books checks
passed before and after. The separately authorized opening is recorded below.

| Check | Observed result |
|-------|-----------------|
| DBA user authentication | Approved one-hour, statement/top-up-only credential worked after the same-zone issuer routing fix (`5a70c0c`) |
| Operator authentication | DBA device credential, Keychain operator key and owner-approved recent confirmation accepted on both deployments |
| Initial books | Invariant checks passed on both deployments before payment testing |
| Successful payment | Hosted Stripe sandbox Checkout charged $5.46: $5 credit plus $0.46 card cost; signed Checkout delivery credited exactly $5 |
| Refund | Operator refund returned $5 to the original test payment, Stripe status `succeeded`; user credit returned to zero; refund deliveries returned HTTP 200 |
| Dispute | Separate $5.46 Checkout with Stripe's asynchronous dispute test card; signed `charge.dispute.created` returned HTTP 200, recovered $5 credit, booked the remaining withdrawal and dispute fee as loss, and froze the account |
| Late processing fee | Found and fixed silent omission of an unavailable `automatic_async` balance transaction (`b0a2d35`). Second Checkout delivery returned `503 processor_fee_pending`; Stripe retried automatically and received HTTP 200 |
| Payment redelivery | Resent the first Checkout event after the fee fix: HTTP 200 with `duplicate: true`; its previously missing processing fee was booked |
| Final preview journal | Exactly 2 top-ups, 2 processing fees, 1 refund and 1 dispute. No duplicate postings. User credit zero and account frozen |
| Books after each stage | Grand total zero and `check.ok: true`, with no invariant problems after payment, refund, dispute and fee recovery |

Deployment and CI for `b0a2d35` passed:
[preview](https://github.com/curtcox/tally/actions/runs/48985928721),
[production, closed during test-mode acceptance](https://github.com/curtcox/tally/actions/runs/48985929033),
[CI](https://github.com/curtcox/tally/actions/runs/48985929116).

The event-ordering review also found that acknowledging a dispute before its payment would lose
the dispute, including caching the ignored result. Refunds and disputes for tally now return
retryable `payment_pending` until the payment is booked. The Worker checks Stripe metadata only
on this missing-payment path so unrelated Stripe payments are still acknowledged and ignored.
Regression tests deliver both event types before their payments, then replay them after payment:
each posts exactly once and leaves balanced books. Ledger transactions still contain no network calls.

Validation: 306 tests passed (30 files, `npm test -- --maxWorkers=2`), lint, file-size checks and
local Worker end-to-end acceptance passed. The initial full-concurrency test runs hit existing
property-test timing limits on this Mac; reducing worker concurrency passed without changing tests
or their timeouts.

This completes test-mode acceptance. Live Stripe products, restricted key and webhook, all four
service keys, opening balances and matching allowances were provisioned on 2026-12-12; see
[`LAUNCH.md`](LAUNCH.md). Owner-approved tally-only joined consent and live summary acceptance also passed. The owner's
separate production opening approval remains. Production top-ups are closed. Test payment records remain permanently
in preview.

## Production statement page (2026-12-12)

The owner approved a four-day, read-only browser credential, limited to `tally:statement:read`,
with a 96-hour approval window. Live sign-in, balances and funded allowances matching private
reconciliation, all nine opening/allocation history rows, reload persistence, visibly disabled
card top-ups and sign-out followed by another reload passed. No credit moved or payment began.
The authenticated JSON download was validated after the owner copied it into `/private/tmp`.
It matches the owner, shared balance, funded service allowances and private reconciled journal.
Exactly six unique transactions (three openings and three allocations) replay to every recorded
running balance and exported balance. There are no production card payments, refunds, saved
cards, recharge rules or agent top-up attempts. The private export is mode 0600 and remains
outside the repository. The test browser key was cleared by sign-out.

Statement-page and export acceptance are complete. All setup and acceptance steps in LAUNCH.md
have passed. The separately authorized production opening is recorded below.

## Production opening (2026-12-12)

The owner explicitly approved `TALLY_LAUNCH_APPROVED=true` after setup and acceptance. The
[production deployment](https://github.com/curtcox/tally/actions/runs/49053586176) passed, including
preflight requiring a live Stripe key. Live build/config checks report the expected commit,
production audience and issuer, local mode off, and top-ups open. The signed-in statement page
has enabled card payment controls and no closed-top-ups notice.

Final authenticated operator books sum to zero and pass all invariants with no problems. The
independent deep health check passes and the loss budget is clear. Local-dev authentication and
writes, unauthenticated statement/top-up requests and unsigned Stripe webhooks are refused.
No payment was started or credit moved by these checks. Operator confirmation was refreshed
with the existing credential; its pending request used the owner's 96-hour preference.
