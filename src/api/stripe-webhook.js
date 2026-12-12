/**
 * Stripe's webhook (`POST /webhooks/stripe`). The signature is verified over the raw body before
 * anything else. Every event is booked idempotently on Stripe's own object ids (session, fee
 * balance transaction, refund, dispute), so Stripe's retries post nothing twice. An answer other
 * than 2xx makes Stripe retry, which is what we want when the ledger or Stripe's API was briefly
 * unavailable.
 */
import { ledger } from '../ledger-client.js';
import { centsToMicro } from '../ledger/money.js';
import { limits } from '../config.js';
import { processorFee, stripeRequest, verifyWebhook } from '../payments/stripe.js';
import { bookRecharge } from '../payments/recharge.js';

const STRIPE = Object.freeze({ type: 'system', id: 'stripe' });
const cents = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

// Stripe does not order events. Retry a tally refund/dispute until its payment is booked;
// unrelated payments on the owner's Stripe account should still be acknowledged and ignored.
async function afterPayment(env, method, args) {
  try { return await ledger(env, method, args); } catch (error) {
    if (error.code !== 'payment_pending') throw error;
    const intent = await stripeRequest(env, 'GET', `/payment_intents/${encodeURIComponent(args.payment_intent)}`);
    if (intent.metadata?.product !== 'tally') return { ignored: 'unknown_payment' };
    throw error;
  }
}

/**
 * Books a paid Checkout Session. It books what Stripe says was paid: the credit from metadata
 * (never more than the total), and the rest of the total as card cost.
 */
async function paidSession(env, session) {
  if (session.metadata?.product !== 'tally' || session.payment_status !== 'paid') return { ignored: 'not_a_paid_tally_session' };
  const paid = centsToMicro(cents(session.amount_total));
  const stated = Number(session.metadata.credit_microdollars);
  const credit = Number.isSafeInteger(stated) && stated > 0 ? Math.min(stated, paid) : 0;
  if (credit <= 0) return { ignored: 'no_credit' };
  const booked = await ledger(env, 'topup', {
    principal: STRIPE, session_id: session.id, payment_intent: session.payment_intent ?? null,
    account: session.metadata.account, credit_microdollars: credit, card_cost_microdollars: paid - credit,
    ...(session.metadata.allocate_service ? { allocate_service: session.metadata.allocate_service } : {}),
    ...(session.metadata.started_by ? { started_by: session.metadata.started_by } : {})
  });
  // The user ticked "save this card" (STATUS B1): Stripe kept it on this customer.
  if (session.metadata.save_card === '1' && typeof session.customer === 'string') {
    await ledger(env, 'save_card', { principal: STRIPE, account: session.metadata.account, customer: session.customer });
  }
  if (session.payment_intent) {
    const fee = await processorFee(env, session.payment_intent);
    if (fee) await ledger(env, 'processor_fee', { principal: STRIPE, fee_id: fee.id, fee_microdollars: centsToMicro(fee.fee_cents) });
  }
  return booked;
}

/**
 * A refund made outside tally (Stripe's dashboard). Refunds tally started carry
 * `tally_refund_id` and were already booked when they were made.
 */
async function externalRefund(env, refund, paymentIntent) {
  if (!refund || refund.status !== 'succeeded' || refund.metadata?.tally_refund_id || !paymentIntent) return { ignored: 'not_an_external_refund' };
  return afterPayment(env, 'external_refund', { principal: STRIPE, stripe_refund_id: refund.id, payment_intent: paymentIntent, amount_microdollars: centsToMicro(cents(refund.amount)) });
}

/** Refund statuses after which Stripe returns nothing to the card (STATUS B3). */
const UNDONE = new Set(['failed', 'canceled']);

/** A refund Stripe failed or cancelled: reverse its booking, if tally booked it. */
async function failedRefund(env, refund) {
  if (!refund?.id || !UNDONE.has(refund.status)) return { ignored: 'not_a_failed_refund' };
  return ledger(env, 'failed_refund', { principal: STRIPE, tally_refund_id: refund.metadata?.tally_refund_id ?? null, stripe_refund_id: refund.id, status: refund.status });
}

/** Any refund event: a failed one is undone, a succeeded dashboard refund is booked. */
const refundEvent = (env, refund, paymentIntent) => (UNDONE.has(refund?.status) ? failedRefund(env, refund) : externalRefund(env, refund, paymentIntent));

/**
 * An auto-recharge's PaymentIntent (STATUS B1). The scheduled run usually books it from Stripe's
 * answer first; this books one that was still processing, or records a failure that came later.
 */
async function rechargeIntent(env, intent, succeeded) {
  const id = intent?.metadata?.recharge_id;
  if (intent?.metadata?.product !== 'tally' || typeof id !== 'string') return { ignored: 'not_a_recharge' };
  if (succeeded) return intent.status === 'succeeded' ? bookRecharge(env, id, intent) : { ignored: 'not_succeeded' };
  return ledger(env, 'recharge_failed', { principal: STRIPE, recharge_id: id, code: intent.last_payment_error?.code ?? 'payment_failed' });
}

async function dispute(env, d) {
  if (!d?.payment_intent) return { ignored: 'no_payment_intent' };
  const fees = (d.balance_transactions ?? []).reduce((total, t) => total + cents(t?.fee), 0);
  return afterPayment(env, 'dispute', {
    principal: STRIPE, dispute_id: d.id, payment_intent: d.payment_intent, amount_microdollars: centsToMicro(cents(d.amount)),
    fee_microdollars: fees > 0 ? centsToMicro(fees) : limits(env).DISPUTE_FEE_MICRODOLLARS
  });
}

export async function stripeWebhook({ request, env }) {
  const raw = await request.text();
  const event = await verifyWebhook(env, raw, request.headers.get('Stripe-Signature'));
  const object = event?.data?.object;
  let result;
  switch (event?.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      result = await paidSession(env, object); break;
    case 'charge.refunded': {
      const results = [];
      for (const refund of object?.refunds?.data ?? []) results.push(await refundEvent(env, refund, object.payment_intent));
      result = { refunds: results }; break;
    }
    case 'refund.created':
    case 'refund.updated':
      result = await refundEvent(env, object, object?.payment_intent); break;
    case 'refund.failed':
      result = await failedRefund(env, object); break;
    case 'payment_intent.succeeded':
      result = await rechargeIntent(env, object, true); break;
    case 'payment_intent.payment_failed':
      result = await rechargeIntent(env, object, false); break;
    case 'charge.dispute.created':
      result = await dispute(env, object); break;
    default:
      result = { ignored: 'event_type' };
  }
  return { received: true, type: event?.type ?? null, result };
}
