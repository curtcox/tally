/** The ledger's persisted/public field names predate the provider interface. No rows are renamed. */
import { ledger } from '../ledger-client.js';

/** Translates neutral provider references at the existing Durable Object protocol boundary. */
export function paymentLedger(env, method, { processor_payment_id, processor_refund_id, ...args }) {
  return ledger(env, method, { ...args,
    ...(processor_payment_id !== undefined ? { payment_intent: processor_payment_id } : {}),
    ...(processor_refund_id !== undefined ? { stripe_refund_id: processor_refund_id } : {}) });
}

/** Reads the stable payment-reference field returned by the existing book. */
export const paymentReference = record => record.payment_intent;
