# Paid signups, version 1

`POST /v1/service/signups` lets a service reserve a new DBA account id and start payment before
its payer has a DBA credential (DECISIONS T14). The service activates the account only after its
allowance appears. This contract supplements the [service protocol](service-protocol.md).
[`vectors/paid-signups.json`](vectors/paid-signups.json) contains 20 portable scenarios. MUST and
MUST NOT express requirements; disagreement between text and vectors is a bug in one of them.

## Request and response

The request MUST carry a valid, active `Authorization: Service <key>` and a 1–255-character
`Idempotency-Key`. Missing, invalid or suspended service authentication is `401`; a missing or
oversized idempotency key is `400 idempotency_key_required`. User credentials and local-development
service credentials MUST NOT authorize this route. Errors use the standard `{ error, code, ... }`
envelope. Responses MUST be JSON with `Cache-Control: no-store`.

```json
{ "account": "reserved-account-id", "credit_microdollars": 10000000,
  "return_url": "https://registered-service.example/after-payment" }
```

The account id uses the ledger's account-id syntax. On the first preparation, the account MUST
not exist in tally; even an empty account opened by reading its statement returns
`409 account_exists`. A service MUST reserve the id before opening Checkout and retain its
request key until the outcome is known.

Credit MUST be a safe integer, positive and in whole cents. Default deposit limits are
5,000,000–1,000,000,000 micro-dollars, with the new-account cap reducing this route's maximum to
20,000,000. Out-of-range values return `400 invalid_amount` with the configured minimum/maximum.
The card cost and any top-up fee are added using the [published price rule](../src/prices.js),
without reducing credit. An instance that charges no fee answers `topup_fee_microdollars: 0`.
The optional return URL defaults to tally's root; its origin MUST be tally or an allowed
`RETURN_ORIGINS` origin, otherwise `400 invalid_return_url`.

The server MUST choose the allowance destination from the authenticated service, ignoring body
fields that claim another service. This route MUST NOT save a card or create a saved-card
customer, even when the caller supplies `save_card`. Opening Checkout MUST NOT post any credit
or allowance. Closed launch approval returns `503 topups_closed` without contacting the
processor; the loss-budget cutoff also applies before preparation.

Success is `200`:

```json
{ "checkout_url": "https://checkout.example/session", "session_id": "opaque-session-id",
  "account": "reserved-account-id", "credit_microdollars": 10000000,
  "card_cost_microdollars": 610000, "topup_fee_microdollars": 0 }
```

The URL and id are opaque processor values. A processor failure returns `502 payments_unavailable`
and MUST NOT create money.

## Durable retries

The ledger MUST bind the original raw request hash, recipient and normalized Checkout parameters
to the caller's key before contacting the processor. The key is scoped to the authenticated
service, shared with its other idempotent routes. Reusing it with another body or path returns
`409 idempotency_key_reused`, including after a processor failure. The service's namespace MUST
not alias the personal namespace of a user whose account id happens to match the service id.

An identical retry MUST use the stored parameters and, once available, return the first successful
reply without contacting the processor again. That reply survives Worker/object restart,
processor-key eviction and subsequent account opening or payment. Account eligibility is checked
only when preparing a new intent. Concurrent identical requests MUST share one processor session
and retain one request for the recipient.

If the processor accepted a request but its reply was lost, an identical retry within the pending
window uses the same processor key. An unresolved preparation aged 23 hours or more returns
`503 checkout_outcome_unknown` before contacting the processor: callers must reconcile the
outcome rather than blindly create another payment. Completed replies continue replaying after
this boundary. Launch, authentication and configured request validation still apply to retries.

For compatibility with previously opened signup sessions, the processor key remains
`signup:<service>:<account>:<credit-in-cents>`. Different caller keys for the same tuple can
therefore refer to the same session, and incompatible parameters can be refused by the processor.
Callers MUST NOT assume a fresh key creates a fresh session. Durable replay applies to requests
prepared after this implementation was introduced; old unstored replies are not reconstructed.

## Payment and activation

Only a verified paid callback may credit the account. An unpaid Checkout completion MUST NOT
post money; a later `checkout.session.async_payment_succeeded` may do so. A paid callback MUST
credit the user and allocate the whole credit to the authenticated signup service in one SQLite
transaction. Repeated callbacks for the session MUST NOT post again. If allocation fails, the
payment and all postings MUST roll back together so the callback can safely retry.

If the service was suspended after opening Checkout, payment still credits the payer's free
balance, without allocating it to that service. The service MUST NOT activate from an unpaid
Checkout or an absent allowance. It checks `GET /v1/service/accounts/{account}`; the payer can
also see the result in their statement.

## Retention and export

Preparations and successful replies are append-only records, including unpaid attempts. They
MUST appear only in the recipient's `state.checkout_requests`, with `requested_by: "service:<id>"`
and `allocate_service`. The service owner's personal export and other users' exports MUST NOT
contain them. A recipient lookup record in the existing idempotency store locates these records
without scanning every service settlement. See [the export contract](../docs/EXPORT.md) and
[privacy notice](../frontend/privacy.html).

## Running the vectors

```sh
npm run signup:conformance
npm run signup:conformance -- /absolute/path/to/independent-adapter.mjs
npm test -- --maxWorkers=1
```

The suite uses the [portable HTTP vector format and adapter contract](user-protocol.md#portable-vector-format-and-adapters).
The runner imports no ledger, provider or authentication implementation. Each scenario gets
isolated storage and fake payments; expected balances and statuses are fixed in the JSON.
The built-in adapter uses real route authentication, signed test DBA credentials, verified
test callbacks and the real SQLite schema. It never contacts production or a real processor.

In addition to the user-suite controls, adapters implement:

- `service_status { service, status }`: change the service's status through the operator API,
  preserving its existing key. The vectors use `active` and `suspended`.
- `checkout_event { session_id, type, paid }`: deliver a verified test callback with the named
  event type and paid/unpaid status, returning its HTTP status/body.

The 20 cases cover authentication, empty/existing accounts, deposit validation, allowed redirects,
server-selected service, paid/unpaid/async/duplicate callbacks, suspension, closed launch,
processor failure, shared-key conflicts, long keys, durable/concurrent/lost-reply recovery and
recipient export isolation. Separate SQLite tests inject an allowance-posting failure to verify
atomic rollback. The full user suite also runs as a regression check; its 19 local cases and the
service protocol run over a real local Worker with `npm run test:e2e`. Fake-payment signup cases
run in the isolated adapter, rather than being represented as live payment acceptance.
