/** A book is bound to one processor; changing configuration is not a payment-data migration. */
import { assert } from './errors.js';
import { PAYMENT_PRINCIPAL } from './accounts.js';
import { hasPayments } from './payments.js';
import { hasRechargeState } from './recharge.js';
import { hasUnmarkedCheckout } from './checkouts.js';

/** Records a stable provider once, preserving legacy Stripe books and refusing silent switches. */
export function bindPaymentProvider(book, { principal, provider }) {
  assert(principal?.type === 'system' && principal.id === PAYMENT_PRINCIPAL.id, 403, 'forbidden', 'Only the payment adapter binds its provider');
  assert(typeof provider === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(provider), 400, 'invalid_provider', 'Invalid payment provider');
  const owner = { type: 'system', id: 'payment-provider' };
  const prior = book.idempotencyResponse(owner, 'provider');
  if (prior) {
    assert(prior.provider === provider, 503, 'payment_provider_conflict', 'This book uses a different payment provider; an explicit migration is required');
    return prior;
  }
  // Unmarked payment/card/recharge state and old Checkout preparations belong to Stripe.
  const legacy = hasPayments(book) || hasRechargeState(book) || hasUnmarkedCheckout(book);
  assert(!legacy || provider === 'stripe', 503, 'payment_provider_conflict', 'Unmarked payment state belongs to the legacy provider; an explicit migration is required');
  return book.idempotent(owner, 'provider', provider, () => ({ provider }));
}
