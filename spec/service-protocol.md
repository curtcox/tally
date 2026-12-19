# The service protocol, version 1

How a service spends a user's prepaid money through a ledger. Any ledger and any service that
follow this document work together. [`vectors/service-protocol.json`](vectors/service-protocol.json)
holds the conformance tests; where this text and the vectors disagree, it is a bug in one of them.

MUST, MUST NOT and MAY have their usual meanings (RFC 2119).

## Terms

- **Account**: a user, named by their devicebasedauth.org account id.
- **Hold** (an allowance): money a user set aside for one service.
- **Lease**: the part of a hold the service may spend without asking again.
- **Settlement**: the service reporting what it spent, which moves that much to its revenue.

Amounts are integers in micro-dollars (1 USD = 1,000,000). A ledger MUST refuse anything else with
`400 invalid_amount`.

## Requests

Service requests carry `Authorization: Service <key>`. The key names the service; a request body
never does. A missing or wrong key is `401`.

Writes other than settlements carry an `Idempotency-Key` of 1–255 characters. The ledger MUST
answer the same key and body with its first answer, and the same key with another body with `409`.
Without a key it answers `400 idempotency_key_required`.

Errors are `{ error, code, ... }`. Receivers MUST ignore fields they do not know.

## `POST /v1/service/leases`

`{ account, want_microdollars }` gives the account state:

```json
{ "account": "…", "held_microdollars": 0, "leased_microdollars": 0, "lease_expires_at": 0,
  "withdrawal_pending": false,
  "policy": { "settle_count": 1000, "settle_amount_microdollars": 10000, "settle_max_age_ms": 86400000 } }
```

- The lease becomes the larger of the current lease and `want`, and never more than the hold less
  what the user is waiting to withdraw.
- An account with no hold gets a lease of 0, not an error.
- `lease_expires_at` is in milliseconds since 1970. After it a service MUST NOT spend against the
  lease until it has renewed it. It may still settle what it spent before.
- A service SHOULD settle when it reaches any limit in `policy`.

## `POST /v1/service/settlements`

`{ items: [{ settlement_id, account, amount_microdollars, lease_want_microdollars?, ack_withdrawal? }] }`,
1–500 items, gives `{ results }` in the same order. Each item stands alone: a refused one carries
`status` and `code` and does not affect the others.

- `settlement_id` is the item's idempotency key. A service MUST store it before sending, and send
  the same item again after a lost answer. An id reused for a different item gets status 409.
- The ledger accepts at most the lease. `accepted_microdollars` moved; `rejected_microdollars` did
  not, and the user never owes it.
- `lease_want_microdollars` renews the lease as above, after settling.
- `ack_withdrawal: true` says the service has settled everything it spent. The ledger then ends
  the lease and lets waiting withdrawals run. A service SHOULD send it when it sees
  `withdrawal_pending`.

## `POST /v1/service/credits`

`{ account, amount_microdollars, reason?, into?, spend_only? }` pays a user from the service's own revenue, into
their balance or, with `into: "allowance"`, their hold for this service. More than the service has
earned is `402`.

`spend_only: true` marks credit the user can spend at this service but never take out. It needs
`into: "allowance"`; without it the request is `400`. The ledger MUST refuse any withdrawal or move
that would reach it (`402`), MUST settle it before the user's other money, and MUST mark it again
when the service gives it back as ordinary credit into the allowance. A view of the hold has
`spend_only_microdollars` while there is any.

## `GET /v1/service/accounts/{account}`

The hold, lease and pending withdrawal for this service's own user.
`topups_12mo_microdollars` is the user's nonnegative rolling 365-day top-up total, supplied only
while this service's `held_microdollars` is positive. At zero the field MUST be absent, including
for a historical hold or an unfunded refill rule. A funded hold waiting on withdrawal remains
eligible until its money leaves. A successful response omitting the field revokes sharing:
services caching it MUST clear the total and use their base tier. A temporary request failure
does not itself mean revocation.

`holds_money` (boolean) says whether the account holds any money at all: its balance, or an
allowance for any service. Only the service that issues the ledger's identities (`dba`) gets it,
so that it never closes an account that still holds money; for every other service the field MUST
be absent. It gives no amount and names no service.

## Related protocols

Paid sign-ups (`POST /v1/service/signups`) have a separate [protocol](paid-signups.md) and
[portable vectors](vectors/paid-signups.json), with isolated fake payments.
The client's behavior between requests has a separate [meter specification](client-meter.md)
and [vectors](vectors/client-meter.json).
The account owner's HTTP routes have a separate [user protocol](user-protocol.md).

## Running the vectors

Each vector is a list of requests and what must come back; `expect.body` lists fields that must
match, and others are ignored. Names starting with `$` are placeholders: the runner replaces each
with a fresh value per vector. `as` is `user:<account>`, `service:<id>` or `none`.
An optional step-level `absent` array lists dotted paths that MUST NOT exist in the response
(for example `body.topups_12mo_microdollars`); a present zero is not an absent field.

`test/conformance.test.js` runs them in `npm test`. `npm run test:e2e` runs the same file against a
real local Worker.
