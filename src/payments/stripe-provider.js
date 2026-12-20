/** Stripe-specific amounts, metadata, event shapes and compatibility fields stay in this adapter. */
import * as stripe from './stripe.js';
import { MICRO_PER_CENT, centsToMicro, floorDiv } from '../ledger/money.js';

const cents = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
const micros = n => centsToMicro(cents(n));

function positiveSafeInt(raw) {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function recharge(intent) {
  const obj = intent ?? {};
  const meta = obj.metadata;
  return {
    id: obj.id, status: obj.status,
    amount_microdollars: micros(obj.amount_received ?? obj.amount),
    recharge_id: meta?.product === 'tally' ? meta.recharge_id : null,
    failure_code: obj.last_payment_error?.code ?? 'payment_failed'
  };
}

function refundAction(refund) {
  const obj = refund ?? {};
  return {
    kind: 'refund', id: obj.id, payment_id: obj.payment_intent ?? null,
    local_refund_id: obj.metadata?.tally_refund_id ?? null, status: obj.status,
    amount_microdollars: micros(obj.amount)
  };
}

function checkoutSessionActions(session) {
  if (!session || session.payment_status !== 'paid' || session.metadata?.product !== 'tally') {
    return [{ kind: 'ignored', reason: 'not_a_paid_tally_session' }];
  }
  const meta = session.metadata;
  const paid = micros(session.amount_total);
  const credit = Math.min(positiveSafeInt(meta.credit_microdollars), paid);
  if (credit <= 0) return [{ kind: 'ignored', reason: 'no_credit' }];
  // Sessions opened before the fee (T27), or without one, state none.
  const fee = Math.min(cents(Number(meta.topup_fee_microdollars)), paid - credit);
  const savedCustomer = meta.save_card === '1' && typeof session.customer === 'string' ? session.customer : null;
  return [{
    kind: 'checkout_paid', id: session.id, payment_id: session.payment_intent ?? null, account: meta.account,
    credit_microdollars: credit, card_cost_microdollars: paid - credit - fee, topup_fee_microdollars: fee,
    allocate_service: meta.allocate_service, started_by: meta.started_by, saved_customer: savedCustomer
  }];
}

function chargeRefundedActions(charge) {
  return (charge?.refunds?.data ?? []).map(r => ({ ...refundAction(r), payment_id: charge.payment_intent }));
}

function failedRefundActions(refund) {
  return refund?.id && ['failed', 'canceled'].includes(refund.status)
    ? [refundAction(refund)] : [{ kind: 'ignored', reason: 'not_a_failed_refund' }];
}

function rechargeActions(intent, type) {
  return [{ kind: 'recharge', ...recharge(intent), succeeded: type === 'payment_intent.succeeded' }];
}

function disputeActions(dispute) {
  const obj = dispute ?? {};
  const fees = (obj.balance_transactions ?? []).reduce((n, t) => n + cents(t?.fee), 0);
  return [{
    kind: 'dispute', id: obj.id, payment_id: obj.payment_intent,
    amount_microdollars: micros(obj.amount), fee_microdollars: micros(fees)
  }];
}

const WEBHOOK_HANDLERS = {
  'checkout.session.completed': checkoutSessionActions,
  'checkout.session.async_payment_succeeded': checkoutSessionActions,
  'charge.refunded': chargeRefundedActions,
  'refund.created': obj => [refundAction(obj)],
  'refund.updated': obj => [refundAction(obj)],
  'refund.failed': failedRefundActions,
  'payment_intent.succeeded': rechargeActions,
  'payment_intent.payment_failed': rechargeActions,
  'charge.dispute.created': disputeActions
};

/** Returns a neutral, Worker-side adapter. It never posts to or reads the ledger. */
export function stripeProvider(env) {
  const call = async fn => {
    try { return await fn(); } catch (error) {
      if (error.details?.stripe_code !== undefined) error.details = { ...error.details,
        processor_code: error.details.stripe_code, processor_status: error.details.stripe_status };
      throw error;
    }
  };
  return {
    id: 'stripe',
    checkout: plan => call(() => stripe.createCheckoutSession(env, { account: plan.account,
      creditCents: floorDiv(plan.credit_microdollars, MICRO_PER_CENT), cardCostCents: floorDiv(plan.card_cost_microdollars, MICRO_PER_CENT),
      feeCents: floorDiv(plan.topup_fee_microdollars ?? 0, MICRO_PER_CENT), returnUrl: plan.return_url, idempotencyKey: plan.processor_key, saveCard: plan.save_card,
      customer: plan.customer, startedBy: plan.started_by, allocateService: plan.allocate_service })),
    charge: plan => call(async () => recharge(await stripe.chargeSavedCard(env, { rechargeId: plan.id,
      account: plan.account, customer: plan.customer, creditCents: floorDiv(plan.credit_microdollars, MICRO_PER_CENT),
      cardCostCents: floorDiv(plan.card_cost_microdollars, MICRO_PER_CENT), feeCents: floorDiv(plan.topup_fee_microdollars ?? 0, MICRO_PER_CENT) }))),
    forgetCustomer: customer => call(() => stripe.deleteCustomer(env, customer)),
    processingFee: paymentId => call(async () => {
      const fee = await stripe.processorFee(env, paymentId);
      return fee ? { id: fee.id, amount_microdollars: centsToMicro(fee.fee_cents) } : null;
    }),
    refund: args => call(async () => {
      const r = await stripe.createStripeRefund(env, { paymentIntent: args.payment_id,
        cents: floorDiv(args.amount_microdollars, MICRO_PER_CENT), refundId: args.refund_id });
      return { id: r.id, status: r.status };
    }),
    ownsPayment: paymentId => call(async () => (await stripe.stripeRequest(env, 'GET', `/payment_intents/${encodeURIComponent(paymentId)}`)).metadata?.product === 'tally'),
    legacyRefund: r => ({ stripe_refund_id: r.id, stripe_status: r.status }),
    legacyFailure: error => ({ stripe_code: error.details?.processor_code ?? null }),
    async readWebhook(request) {
      const raw = await request.text();
      const event = await stripe.verifyWebhook(env, raw, request.headers.get('Stripe-Signature'));
      const type = event?.type ?? null;
      const handler = type && WEBHOOK_HANDLERS[type];
      const actions = handler ? handler(event.data?.object, type) : [{ kind: 'ignored', reason: 'event_type' }];
      return { type, actions, collection: type === 'charge.refunded' ? 'refunds' : null };
    }
  };
}
