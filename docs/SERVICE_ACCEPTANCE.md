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
is in [LEGACY_STRIPE_RETIREMENT.md](LEGACY_STRIPE_RETIREMENT.md). External owner sign-off remains
in [TASKS.md](../TASKS.md).
