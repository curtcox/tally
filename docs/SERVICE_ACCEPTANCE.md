# Production service acceptance — 2026-12-13

## Hashbin live paid settlement

The owner approved spending $1 of the existing hashbin allowance on a one-year global alias
claim. Its target is an inline CID containing a short, public acceptance note. Auto-renew is
off. This uses hashbin's normal purchase route, which settles immediately, rather than waiting
for its weekly batch. No card payment or artificial operator posting was used.

| Check | Observed result |
|-------|-----------------|
| Before purchase | Authenticated operator books balanced and passed all invariants; a consistent journal export replayed to the exported balances |
| Purchase | The live browser reported the alias owned, its one-year paid term, and one ownership record |
| Immediate settlement | Exactly one new `settle` transaction by `service:hashbin`, with a $1 debit to the user's hashbin hold and an equal credit to `revenue:hashbin` |
| Reconciliation | All previous journal transactions unchanged; no other account balance changed; every transaction balanced and every running balance replayed |
| Hashbin balance display | A fresh authenticated page showed exactly the approved $1 reduction |
| Renewal | The new alias offered “Enable auto-renew”, confirming renewal remained off |
| Public resolution | HTTP 302 with a relative Location resolving to the exact CID; retrieving that CID returned the acceptance note |
| Launch switch | Tally production continued to report `topups_open: true` |

Private before/after exports and reconciliation results are mode 0600 under `/private/tmp`,
outside this public repository. No production account identifiers, transaction identifiers or
balances are recorded here. Operator access used the existing Keychain credential and an
owner-approved recent confirmation; its pending approval used the owner's 96-hour preference.

Hashbin's live paid settlement check passed. Its separate legacy Stripe retirement evidence
is in [LEGACY_STRIPE_RETIREMENT.md](LEGACY_STRIPE_RETIREMENT.md). The owner approved the completed
checks on 2026-12-13 and explicitly requested closing the corresponding sign-offs in
[TASKS.md](../TASKS.md).

## Cronly live paid settlement

The owner approved moving one cent from the existing hashbin allowance to cronly and spending
up to that amount on acceptance. The move completed immediately with no pending withdrawal.
The new four-day statement/allowance credential keeps its key in macOS Keychain; its approval
window was 96 hours. No card payment was started.

The live account was not yet linked to DBA. Acceptance exposed a billing deadlock: starting
that link required an already linked payer. The owner approved the fix and its bounded
bootstrap exception. [Cronly commit ee2a1e1](https://github.com/curtcox/cronly/commit/ee2a1e1b13cd980fddbd6db954421434cc9c2c41)
charges the verified payer 100 µ$ in the same transaction that activates a first link. Failed
funding or verification leaves it inactive. Later links remain prepaid. Approval windows
default to 15 minutes and support the owner's 96-hour preference.

Validation passed: 1,296 unit tests, 41 browser checks, lint, file-size and strict task checks.
[CI](https://github.com/curtcox/cronly/actions/runs/49133971397) and the
[production deployment](https://github.com/curtcox/cronly/actions/runs/49133971462) passed,
including public build and signed-out browser verification.

| Check | Observed result |
|-------|-----------------|
| Account link | Owner-approved DBA consent shared only the account id; the confirmed link charged exactly 100 µ$ |
| Paid execution | Existing HTTP action, GET to `https://example.com`, empty headers/body; maximum reservation 84 µ$; one successful attempt, HTTP 200, actual charge 84 µ$ |
| Settlement | Exactly two new `settle` transactions by `service:cronly`, separately matching the 100 µ$ link charge and 84 µ$ execution charge |
| Reconciliation | Exactly one allowance move and those two settlements; prior journal unchanged; only the approved holds and cronly revenue changed; all books and running balances replay |
| Acceptance policy | Temporarily settled each action with a one-minute lease; automatic restoration guard was armed; all five normal settings restored and the short lease confirmed expired |
| Budget | Total acceptance spending 184 µ$ ($0.000184), within the approved one cent |
| Launch switch | Tally production top-ups stayed open |

No scheduled job was created, adopted or enabled. The existing scheduled job remains paused
for its separate creator-authority reason. The test used the normal on-demand action path.
Private exports and reconciliation evidence remain mode 0600 outside the repository. The
owner approved the completed migration and retirement checks on 2026-12-13; their corresponding
sign-off tasks are complete in TASKS.md.

The owner also approved the corresponding payment disclosures in cronly's Terms and Privacy.
[Policy commit 80e2649](https://github.com/curtcox/cronly/commit/80e2649) identifies tally as the
shared ledger and payment service, names the account/lease/settlement data exchanged, and
explains allowance withdrawals, refunds and the approved first-link bootstrap exception.
