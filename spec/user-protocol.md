# User HTTP protocol, version 1

The account owner's HTTP interface to tally. This complements the
[service protocol](service-protocol.md) and [client meter](client-meter.md). The portable examples
are [`user-accounts.json`](vectors/user-accounts.json),
[`user-payments.json`](vectors/user-payments.json) and [`user-reads.json`](vectors/user-reads.json).
Disagreement between text and vectors is a bug in one of them. MUST, MUST NOT and MAY express
requirements, prohibitions and permitted choices.

## Identity and envelope

The authenticated DBA account is the owner. A body or query `account` MUST NOT select another
owner. Account ids are opaque, case-sensitive strings; this deployment accepts 1–128 ASCII
letters, digits, `_` or `-`. Services are registered ids of 2–32 lowercase letters, digits and
hyphens, beginning with a letter.

Requests use a DBA device credential with request-bound DPoP, or a DBA bearer access token,
issued for the instance's audience and allowing the action below. Signature, proof, status and
grant evaluation follow DBA's [credential specification](https://github.com/curtcox/device-based-auth/blob/main/spec/credential.md).
Invalid/missing authentication is 401; an authenticated grant missing the action is
`403 forbidden` with `action`. A grant requiring an online decision is refused with
`403 online_decision_required`. Service keys and production `LocalDev` credentials do not act
as users. In an isolated local deployment, `LocalDev <account>` is a development substitute.

All responses are JSON and include `Cache-Control: no-store`. Errors have nonempty `error` and
`code` strings. Every 402 includes `topup_url`, the configured application origin plus
`/?topup=1`, and balance refusals include the relevant required/available micro-dollar amounts.
Clients ignore extra object fields; they MUST NOT interpret a refusal as successful spending.

All writes require a JSON object and an `Idempotency-Key` of 1–255 characters. Keys share one
namespace per principal across routes. A valid request using an existing key with a different
method, path or raw JSON body receives `409 idempotency_key_reused`. The hash excludes the query
string; these write routes do not use query parameters. Object key order and JSON whitespace
are part of the raw body. Same-request retries preserve the first result and do not post again;
ledger-backed writes MAY add `replayed: true`. Authentication, validation and launch/risk policy
can refuse a request before idempotent execution.

Money is a safe integer number of micro-dollars: 1 USD is 1,000,000. Allocation, withdrawal, move
and transfer amounts must be positive. No route accepts floating point, numeric strings or unsafe
integers as money.

| Route | DBA action |
|---|---|
| `GET /v1/statement`, `GET /v1/export` | `tally:statement:read` |
| `GET /v1/dba/summary` | `tally:account:read` |
| `POST /v1/topups`, `PUT /v1/recharge`, `DELETE /v1/recharge` | `tally:topup` |
| `POST /v1/allowances/{service}`, `POST /v1/allowances/{service}/withdraw`, `POST /v1/allowances/move`, `PUT /v1/allowances/{service}/rule` | `tally:allowance:write` |
| `POST /v1/transfers` | `tally:transfer:write` |

## Statement, export and summary

`GET /v1/statement` opens a new account if necessary and returns `account`, free
`balance_microdollars`, refundable and transferable amounts, `frozen`, `holds`, recent `payments`,
`agent_topups`, `recharge`, `history` and `next_cursor`. Empty accounts have zero balances and
empty history. Holds are ordered by service. `limit` defaults to 50 and is clamped to 1–200;
noninteger values use the default. History is newest first, with entries on the same transaction
ordered by account id. Return `next_cursor` as `cursor` to continue, including when a page splits
one transaction's entries. Statement pages are live views; they are not the export snapshot.

`GET /v1/export` follows [the export format](../docs/EXPORT.md), version 1. History is oldest
first and contains only the owner's entries. The first page also has `state` and `exported_at`.
All pages preserve the first page's `as_of_seq`, excluding later postings. `limit` must be positive
and integral (default 500, maximum 2,000); invalid limits/cursors receive 400. Cursors are returned
by the server; clients treat them as opaque. Incoming transfers do not disclose the sender's id,
and an operator is identified only as `operator`. The sender sees their chosen recipient.
Retained Checkout requests, including unpaid ones, are in `state.checkout_requests`.
Each identifies `requested_by` as `you` or `service:<name>`. Service-started signup requests for
this account also identify their destination `allocate_service`; see [paid signups](paid-signups.md).

`GET /v1/dba/summary` returns the configured `site`, `account`, status, free and held balances,
service spend today/month (UTC), refundable amounts, per-service allowances, dashboard/deposit
links and an ISO UTC `as_of`. Empty accounts have zeros and no allowances. The special
`joined-view` service bearer token is accepted only here, for at most 300 seconds, with only
`tally:account:read` effective access. Another service name, an overlong lifetime or additional
effective write/read privileges are `403 invalid_credential`; such a token cannot read a statement.

## Allowances and transfers

`POST /v1/allowances/{service}` with `{ amount_microdollars }` moves free balance into that
service's hold. The response has `txn_id` and the hold view: `service`, held and leased amounts,
lease expiry, pending-withdrawal amounts and the rule. An unknown active service is
`404 unknown_service`; an unaffordable allocation is `402 insufficient_funds`.

`POST /v1/allowances/{service}/withdraw` moves credit back to the owner's free balance.
`POST /v1/allowances/move` takes `{ from, to, amount_microdollars }` and moves it between holds
(or to `balance`). The source's unleased portion moves immediately; leased credit waits for
service acknowledgement or expiry plus grace. Responses include an opaque `withdrawal_id`,
`moved_microdollars`, `pending_microdollars`, `due_at` and the source hold view. `due_at` is null
when everything moved. Pending amounts cannot be withdrawn twice. Moving into the same hold
is `400 invalid_target`. The user's own free balance is not needed for a hold-to-hold move.

`PUT /v1/allowances/{service}/rule` uses the existing wire fields
`{ refill_to, when_below, max_per_month }`, all in micro-dollars. A positive target requires
`0 <= when_below <= refill_to` and a positive monthly cap. Setting `refill_to: 0` removes the
rule. Saving a rule itself moves no money. When the service requests a lease, auto-allocation
can refill toward the target from free balance, bounded by the monthly cap and available balance.
The response is `{ rule }`, with null when removed.

`POST /v1/transfers` takes `{ to, amount_microdollars, memo? }`. It spends only the sender's free
balance. The recipient must already exist (`404 unknown_recipient`); a statement read creates
an empty account. Transfers to self are `400 invalid_transfer`; invalid ids are
`400 invalid_account`; below-minimum transfers are `400 transfer_too_small`. Frozen senders are
`403 account_frozen`. Recent paid top-ups are held back from transfers, and a per-sender UTC
daily limit applies. Refusal is `402 transfer_limit`; success has `txn_id` and the sender's new
balance. The default minimum is 1,000,000, daily limit 500,000,000 and hold seven days. At the
exact hold boundary, that top-up is no longer recent.

## Checkout and saved-card settings

`POST /v1/topups` takes `{ credit_microdollars, return_url?, save_card? }`. Credit must be whole
cents within the configured deposit bounds. Defaults are 5,000,000–1,000,000,000, with a
20,000,000 maximum per payment during the first seven days. `return_url` must be on the
application origin or its configured return-origin allowlist. Success returns `checkout_url`,
`session_id`, `credit_microdollars`, `card_cost_microdollars` and `topup_fee_microdollars` (0 where
the instance charges no top-up fee). The card cost and fee are added on top using the instance's
published price rule (`GET /v1/prices`); neither is deducted from credit. Creating Checkout MUST NOT credit money.
Only a verified paid webhook posts credit, once per session.

The request is durably bound before a processor call. The first normalized parameters include
the selected customer, return URL, amounts, card-saving choice and agent attribution; retries
do not recompute them from subsequently changed state. The first successful reply is persisted
and replays without another processor call, including after restart or expiry of the processor's
own keys. No ledger financial history is updated or deleted to achieve this.

An unresolved request is retryable for less than 23 hours. At the boundary, it returns
`503 checkout_outcome_unknown` without another processor attempt, requiring reconciliation.
This stays within [Stripe's documented minimum 24-hour key retention](https://docs.stripe.com/api/idempotent_requests).
Completed results remain replayable. Short processor keys keep their previous form for legacy
compatibility; long keys are hashed to remain within the processor's 255-character bound.
Preexisting requests without a retained preparation cannot have their historical intent
reconstructed. The durable guarantee applies to preparations recorded by this implementation.

A request identified as an agent browser still needs the user's authorization. Agent-started
Checkout requests count toward a per-account rolling 24-hour credit cap (default 50,000,000),
paid or not; key replay counts once. Above it, `403 agent_topup_cap` includes used/cap amounts.
The agent's name is reported in `agent_topups` and payment history. Agent identification is a
restriction, not an authentication grant. Agents cannot save a card (`agent_cannot_save_card`)
or enable recharge (`agent_cannot_set_recharge`). Invalid return URLs consume no cap.

`PUT /v1/recharge` takes `{ below_microdollars, amount_microdollars }`. It requires a saved card
(`409 no_saved_card`), a nonnegative threshold and whole-cent credit within the current deposit
bounds. The returned state includes `card_saved`, active `rule`, attempt count and daily maximum.
It configures future automatic charges; it does not charge on this request.
`DELETE /v1/recharge` disables the rule and forgets the saved card. Its
`card_deleted_at_processor` is true/false for the attempted deletion, or null when none was needed;
this best-effort processor outcome can change on a retry. Ledger state stays idempotent.

When launch approval is closed, new Checkout and recharge setup return `503 topups_closed`.
Reads, allowance operations and forgetting a card remain available. Processor failures do not
create credit. Scheduler charging, refunds/disputes, paid service sign-ups, cryptographic DBA
evaluation and infrastructure rate limiting have their own tests/specs and are outside this suite.

## Portable vector format and adapters

```sh
npm run user:conformance
npm run user:conformance -- /absolute/path/to/independent-adapter.mjs
npm run test:e2e
```

Each JSON suite has `format: "tally-http-v1"` and independent `vectors`. The standalone runner
imports no Worker, ledger model or authentication implementation. An adapter exports
`createScenario(setup)`, returning `{ origin, site, send, control, close? }`. The backend MUST use
its actual route/authentication stack and isolated test storage with fake payments. The adapter
must not fabricate response bodies or authorization decisions to satisfy expectations.

`setup` defines an optional millisecond `now` (default 2030-01-01 UTC), services (default `demo`
and `other`), opening-credit postings and configuration overrides. These are logical fixtures;
the built-in adapter creates services and openings through operator HTTP routes, without editing
the book. Supported overrides are `launch_approved`, `transfer_hold_days`,
`transfer_daily_microdollars`, `agent_topup_daily_microdollars` and `return_origins`.

Steps are one of:

- `request: { as, method, path, body?, raw?, key?, headers? }`: `as` is an account label, `none`,
  `service:<id>`, or `{ account, actions?, token?, service?, lifetime? }`. Default user grants cover
  the five user actions. `token: "access"` is an ordinary bearer; `"joined"` is a service bearer.
  The adapter provisions fresh signed test credentials/proofs for every call. Omitted write keys
  are generated per step; null explicitly omits the key. `raw` sends exact JSON bytes. Return
  `{ status, body, headers }` with lowercase header names.
- `parallel: [request, ...]`: concurrent requests with the same semantics, in result-list order.
- `control: { op, ... }`: isolated test orchestration, with deterministic clock advance, restart
  over retained durable storage, operator freeze, service lease/settlement, payment completion,
  a configured pre-execution processor failure, a lost Checkout reply after processor execution,
  processor-key expiry, or processor counters. Controls never contact a real payment service.

`expect` recursively matches specified object fields; arrays have exact length/order and primitive
values match exactly. `{ "$type": "string" }` requires a nonempty string; `integer` requires a
safe integer. `capture: { name: "body.path" }` saves an opaque id/cursor or snapshot integer.
`{{name}}` substitutes it later; `origin` and `site` are provided by the adapter. A whole placeholder
preserves its type. `absent` lists paths that must not exist. `forbid` rejects text anywhere in a
JSON response body. `save`/`same_as` compare responses, optionally narrowed by `same_fields`.
The runner always checks JSON/no-store headers, error envelopes and 402 top-up URLs.

Control arguments are `advance { ms }`, `freeze { account, frozen }`,
`lease { service, account, amount_microdollars }`,
`settle { service, account, amount_microdollars, id, ack? }`,
`complete_checkout { session_id }`, `processor_failure { failure: { path, status } | null }`,
and the argument-free `restart`, `lose_checkout_response`, `processor_forget_keys` and
`processor_state`. Processor counters are `checkouts_created`, `checkout_attempts`, `customers`
and `deletion_attempts`. HTTP-shaped controls return status/body; completion delivers a verified
paid callback and its result. Remaining controls return their declared fixture data.
The [paid-signup suite](paid-signups.md) adds service-status and callback-type controls to this
same adapter contract.

The built-in adapter controls the test clock until `close`; scenarios run sequentially and each
gets a fresh SQLite book and issuer. Its fake processor enforces parameter equality for repeated
Checkout keys. `npm test` runs all 46 cases, a route-coverage guard, and negative tests that reject
wrong balances, extra history, privacy leaks and invalid HTTP envelopes. `npm run test:e2e` also
runs the 19 explicitly `local: true` core cases over a real local Worker, with fresh account/service
aliases. Signed-auth, virtual-clock and fake-payment cases remain in the full adapter suite.
