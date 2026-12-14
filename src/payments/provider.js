/** Payment-provider selection is deployment configuration, never a request parameter. */
import { LedgerError } from '../ledger/errors.js';
import { stripeProvider } from './stripe-provider.js';
import { ledger } from '../ledger-client.js';
import { PAYMENT_PRINCIPAL } from '../ledger/payment-compat.js';

const METHODS = ['checkout', 'charge', 'forgetCustomer', 'processingFee', 'refund', 'ownsPayment', 'readWebhook'];

/** A trusted Worker binding may supply another adapter; Stripe is the shipped default. */
export function paymentProvider(env) {
  const adapter = env.PAYMENTS_PROVIDER ?? ((env.PAYMENT_PROVIDER ?? 'stripe') === 'stripe' ? stripeProvider(env) : null);
  if (!adapter || typeof adapter.id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(adapter.id) ||
    !METHODS.every(name => typeof adapter[name] === 'function')) {
    throw new LedgerError(503, 'payments_unavailable', 'The configured payment provider is unavailable');
  }
  const bind = () => ledger(env, 'bind_payment_provider', { principal: PAYMENT_PRINCIPAL, provider: adapter.id });
  return { ...adapter, ready: bind, ...Object.fromEntries(METHODS.map(name => [name, async (...args) => {
    // Callbacks authenticate before touching durable state. Outbound calls bind first, so
    // changing deployment configuration cannot resend pending payments to another processor.
    if (name === 'readWebhook') { const event = await adapter[name](...args); await bind(); return event; }
    await bind(); return adapter[name](...args);
  }])) };
}
