# Client meter conformance, version 1

This specifies the observable behavior of `@tally/client` between ledger requests. It complements
the [service protocol](service-protocol.md); it does not prescribe storage keys, record layouts,
random-id formats or an implementation language. The executable examples are in
[`vectors/client-meter.json`](vectors/client-meter.json). Disagreement between text and vectors
is a bug in one of them.

## Interface and ownership

A compatible adapter exports `createMeter(options)` and `localMeter(options)`. Their methods and
return fields follow [`index.d.ts`](../packages/client/src/index.d.ts). Options supply opaque
durable storage (`get`, `put`, `delete`, `list({ prefix })`), a millisecond clock, policy, and, for
the full meter, a service identity and ledger transport. Storage returns independent copies.
The transport accepts a standard `Request` and returns a `Response`.

The full meter serializes spending operations on each account. A service MUST serialize local
operations itself, normally inside its action's storage transaction. A local meter MUST NOT
call the ledger. The service commits or rolls back its action and the local charge together;
on `lease_short`, it leaves the transaction, calls `ensure`, and retries the transaction. One
meter instance owns the storage; separate instances MUST NOT concurrently mutate the same state.

Amounts MUST be nonnegative safe integers in micro-dollars. Invalid amounts throw before money
or network activity changes. Account identifiers are opaque and account state MUST remain isolated.

## Spending and reservations

Available credit is the unexpired lease minus unsettled consumption, running reservations and
settlements awaiting a final answer, bounded below by zero for public views. Expiry is exclusive:
at `now === lease_expires_at`, a lease cannot fund new work. A known pending withdrawal also
prevents new work. Already reserved work may finish and already consumed work may settle.

`authorize` consumes its price only when covered. A zero price adds no consumption, operation
count or settlement deadline. `ensure` obtains sufficient coverage without consuming it.
The full meter can renew first; if tally cannot answer it returns `ledger_unavailable`. If tally
answers but cannot cover the amount it returns `allowance_exhausted`. Local insufficiency is
`lease_short`. Refused work MUST NOT consume credit, including at expiry or during an outage.

`reserve` holds a maximum until `commit` charges an actual amount no greater than that maximum
and releases the rest. `release` commits zero. Repeating a still-held reservation id returns its
original amount with `duplicate: true`, including when the lease is now full, expired or offline;
it MUST NOT renew or hold more credit. Completing an unknown or already completed reservation
returns `unknown_reservation`. Reservation ids are scoped to an account.

`refund` returns only consumption that has not been staged for settlement. Any remainder is
reported for the caller to return through the service-credit protocol. It cannot refund another
account, a reservation or a settlement in flight. `state` reports consumption, reservations,
settling amounts, available lease and cached allowance; its allowance subtracts all three kinds
of locally committed spending from the last ledger hold. `refresh` observes a hold without
requesting a larger lease (`want_microdollars: 0`). A meter MUST NOT apply a ledger view to an account while one of its
settlements has been sent and its result not yet applied: tally's view already counts it, and
the meter would subtract it again as settling.

## Settlement and recovery

Positive authorizations and positive reservation commits count toward settlement. A settlement
is due when count, consumed amount or oldest consumption age reaches the ledger's policy limit
(inclusive). Ledger settings override local fallback limits. An ordinary `flush` stages due
accounts; an account argument or `{ all: true }` also stages younger consumption. A zero-only
account MUST NOT acquire an empty-consumption deadline. `nextFlushAt` returns the earliest
deadline or retry time, or null if neither exists.

Before dispatch, the meter MUST persist enough state to recover its pending settlement and
exclude the staged consumption from new spending. It MUST preserve the complete item across
retries and restart: id, account, amount, acknowledgement and lease-renewal request. In particular,
a settlement first sent during renewal MUST NOT change `lease_want_microdollars` when retried
by an alarm. Settled consumption is not charged again after a lost response.

Transport errors, invalid JSON, unavailable HTTP responses, missing results and transient item
errors retain the pending item for retry. The profile uses capped exponential backoff with
injected zero jitter: after failure number `n` (first is 1), wait
`min(maxMs, baseMs * 2 ** min(n, 20))`. Restart preserves retry deadlines. A valid accepted result
(including partial or zero acceptance) is final: apply its view once, release the corresponding
in-flight amount and discard the pending item. Rejected amounts never become user debt. A final
4xx item refusal is also removed; `flush.sent` counts final answers, while `failed` counts items
kept for retry. Results correspond to request order, as required by the service protocol.
Batch size is at most 500; a failed account MUST NOT undo another account's accepted result.

On observing `withdrawal_pending`, the meter settles consumption and acknowledges only after
all running reservations finish. Acknowledgement requests no renewed lease. Renewal may need
two settlements: one that discovers the withdrawal and a second that acknowledges it. The meter
then obtains a new view before allowing further work.

## Running an independent implementation

```sh
npm run client:conformance
npm run client:conformance -- /absolute/path/to/adapter.mjs
```

The standalone Node runner imports the adapter, not tally's client or Worker. Another language
can implement the same fixture format directly or expose a JavaScript bridge. `npm test` runs
the same vectors and checks that the harness detects unexpected and missing requests. Existing
ledger integration tests separately exercise real posting and idempotency, including a lost
renewal response followed by restart and retry.

The JSON format is `tally-client-meter-v1`, with suite `defaults` and named `vectors`. Each vector
starts with fresh storage and an independent virtual clock. Vector `config` overrides defaults;
policy fields are merged shallowly. Service keys and accounts in this suite are synthetic.

- `steps`: public `op` and positional `args`; `target: "local"` selects the local meter.
  `expect` matches specified fields (extra object fields are ignored); arrays have exact length
  and order. `expect_error: true` requires rejection.
- Strings starting with `$` capture a nonempty opaque identifier on first expectation and require
  the same identifier later. Arguments and replies substitute already captured identifiers.
- `advance` adds `ms` to the clock. `restart` recreates both meters over their existing storage.
  With `checkpoint`, it instead resumes the storage snapshot saved at a specified dispatch.
- `transaction` runs its `steps` on a private storage copy through the local meter; `commit`
  decides whether to publish that copy. This tests caller-owned rollback without knowing the
  meter's internal keys. `parallel` runs full-meter steps concurrently; `expect_counts` checks
  success/refusal counts without depending on scheduling order.
- `ledger`: an ordered script of expected `request.path`, `request.body` and optional headers,
  followed by `response.body`, `status`, `raw` or `transport_error`. Every request must be an
  authenticated JSON POST to the configured origin; lease writes need an idempotency key.
  Unexpected requests and unused frames fail even if the client catches a transport error.
- `request.body.items: { "$unorderedBy": "account", "items": [...] }` permits arbitrary batch
  order but requires exactly those unique accounts. `response.by_account` constructs results in
  actual request order. Frame `id` saves the sent body; `same_body_as` requires an exact replay,
  while `same_items_as` permits retrying a subset but requires each item's original body.
  Frame `checkpoint` saves opaque storage immediately before handing back the scripted response.

The vectors cover local metering, each settlement threshold, reservation replay and completion,
refund boundaries, expiry/outages, invalid amounts and responses, durable dispatch, capped
retry timing, renewal replay, partial/final refusal, account isolation, withdrawals, transactions,
concurrent spending, zero charges and refresh. They do not replace service-specific integration
tests or cover tally's user routes and paid signup flow.
