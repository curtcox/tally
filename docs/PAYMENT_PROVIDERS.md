# Payment provider interface

The owner approved a provider interface and compatibility mappings on 2026-12-14
(`payments-adapter`, implementation `provider-interface`). Stripe remains the production
provider. This change introduces no new payment recipient, credential or live fee.

`src/payments/provider.js` selects the adapter from deployment configuration. `PAYMENT_PROVIDER`
defaults to `stripe`; an unknown value returns `503 payments_unavailable`, without a fallback.
A trusted Worker binding `PAYMENTS_PROVIDER` may supply another implementation, as the isolated
bank-adapter integration test does. Requests cannot select a provider or inject an adapter.
The shipped implementation is `src/payments/stripe-provider.js`, using the existing Stripe REST
transport and signature verifier in `src/payments/stripe.js`.

## Adapter contract

An adapter has a stable `id` (1–32 lowercase letters, digits, `_` or `-`, starting with a letter)
and these asynchronous methods. Amounts at the interface are integer micro-dollars. Only the
Stripe adapter converts them to cents. IDs are opaque, stable, at most 255 characters and unique
within their kind; a replacement adapter must namespace IDs to avoid collisions with retained
records. Customer references use 1–255 letters, digits, `_`, `:`, or `-`, starting alphanumerically.

| Method | Input and result |
|--------|------------------|
| `checkout(plan)` | Retained account, credit/card-cost amounts, return URL, processor key, customer/save-card choice and optional agent or allowance destination; returns `{ id, url }` |
| `charge(attempt)` | Retained recharge attempt with its id, account, customer and amounts; returns `{ id, status, amount_microdollars }`. Status is `succeeded`, `processing`, `no_card` or a definitive refusal requiring user action |
| `forgetCustomer(id)` | Deletes the saved-card customer at the provider, preserving past payments |
| `processingFee(paymentId)` | Returns `{ id, amount_microdollars }` or `null` for a known zero fee. An unknown fee must throw a retryable error |
| `refund({ payment_id, amount_microdollars, refund_id })` | Refunds the original payment, idempotently on tally's refund id; returns `{ id, status }` |
| `ownsPayment(paymentId)` | True when an out-of-order event refers to this ledger's payment; false for unrelated account activity |
| `readWebhook(request)` | Verifies the raw callback before returning `{ type, actions, collection? }`; it must throw on an invalid signature |

The adapter must make Checkout keys safe for at least 24 hours and recharge/refund keys safe
for retries of the retained attempt. Checkout stops retrying unresolved outcomes after 23 hours;
completed replies remain durable. A transport error is an unknown outcome. A refusal may carry
`details.definitive: true` and `processor_code`; only a definitive refund refusal permits the
ledger's compensating reversal. The Stripe adapter also retains its legacy error fields.

## Normalized callbacks

`src/payments/events.js` accepts only actions produced by the configured adapter's authenticated
callback reader. The Worker performs provider calls outside every ledger transaction. Each
posting retains the existing ledger idempotency and posting rules.

- `checkout_paid`: session `id`, `payment_id`, `account`, credit/card-cost micro-dollars, optional
  `allocate_service`, `started_by` and `saved_customer`. The adapter checks paid status and
  application metadata, and caps credit at the amount actually paid.
- `refund`: external `id`, original `payment_id`, optional `local_refund_id`, `status` and
  `amount_microdollars`. Failed/canceled refunds reverse their booking; successful external
  refunds book once; pending and irrelevant events do nothing.
- `recharge`: `recharge_id`, payment `id`, `status`, `amount_microdollars`, `succeeded` and optional
  `failure_code`. Scheduler answers and callbacks converge on the same retained attempt.
- `dispute`: dispute `id`, `payment_id`, `amount_microdollars` and `fee_microdollars`. An
  unavailable dispute fee uses the configured conservative fallback.
- `ignored`: a stable `reason`, with no posting.

`type` preserves the provider's event label in the existing acknowledgment. `collection` groups
results for a provider event containing multiple refunds. The deployed `/webhooks/stripe` URL
remains the callback URL for compatibility; verification belongs to the configured adapter.
Switching a live provider requires an explicit migration, rather than changing that URL's name.

## Binding and append-only compatibility

The first provider operation binds the book to that provider in the existing append-only
idempotency store. Outbound operations bind before contacting the provider; callbacks verify
their signature before binding or posting. Existing unmarked payments, saved cards, recharge
attempts or old Checkout preparations are recognized as Stripe state. A different configured
provider returns `503 payment_provider_conflict`. This prevents sending old customer references
or pending attempts to another provider after a configuration mistake.

This is a single-provider book. Installing a replacement requires a reviewed migration for
outstanding payments, callbacks, saved cards, pending attempts, provider-key retention and
the book's binding. There is no automatic switch or binding-reset endpoint. Self-hosters must
also update their own cost model and published card-cost rule; an adapter does not change prices.

The application uses logical `payments:clearing`, `payments:fees` and `system:payments` names.
`src/ledger/payment-compat.js` resolves them to the deployed `stripe:clearing`, `stripe:fees` and
`system:stripe` identifiers at the book boundary. Old names still work. Mixed names are netted
before posting checks. Schema initialization reuses the same two physical accounts; exports,
archive hashes, historical postings, idempotency owners and balances keep their original values.
No migration postings or history edits are made.

`src/payments/ledger.js` similarly maps neutral processor references onto the retained
`payment_intent` and `stripe_refund_id` protocol/storage fields. Refund responses add
`processor_refund_id` and `processor_status`; the Stripe adapter retains `stripe_refund_id` and
`stripe_status` for existing callers. The export's legacy field names are format compatibility
names, not a requirement for a particular provider's ID syntax. New Checkout preparations also
retain `provider_id` in the recipient's existing export.

## Verification

`npm test` runs the full Stripe, user-route and signup suites through this interface. A second,
synthetic adapter with no Stripe credentials independently exercises Checkout, authenticated
paid callbacks, refunds, recharge, saved-card deletion, disputes and duplicate/out-of-order
events. Additional tests verify old/new account aliases, unchanged existing journal rows,
provider binding, signature-before-state ordering and refusal of unknown or mismatched providers.
No live payment is created by these tests.
