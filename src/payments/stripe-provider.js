/** Stripe-specific amounts, metadata, event shapes and compatibility fields stay in this adapter. */
import * as stripe from './stripe.js';
import { MICRO_PER_CENT, centsToMicro, floorDiv } from '../ledger/money.js';

const cents = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
const micros = n => centsToMicro(cents(n));
function recharge(intent) {
  return {
    id: intent?.id, status: intent?.status,
    amount_microdollars: micros(intent?.amount_received ?? intent?.amount),
    recharge_id: intent?.metadata?.product === 'tally' ? intent.metadata.recharge_id : null,
    failure_code: intent?.last_payment_error?.code ?? 'payment_failed'
  };
}

/** Returns a neutral, Worker-side adapter. It never posts to or reads the ledger. */
export function stripeProvider(env) {
  const call = async fn => {
    try { return await fn(); } catch (error) {
      if (error.details?.stripe_code !== undefined) error.details = { ...error.details,
        processor_code: error.details.stripe_code, processor_status: error.details.stripe_status };
      throw error;
    }
  };
  const refund = r => ({ kind: 'refund', id: r?.id, payment_id: r?.payment_intent ?? null,
    local_refund_id: r?.metadata?.tally_refund_id ?? null, status: r?.status,
    amount_microdollars: micros(r?.amount) });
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
      const o = event?.data?.object;
      let actions;
      switch (event?.type) {
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded': {
          const paid = micros(o?.amount_total); const stated = Number(o?.metadata?.credit_microdollars);
          const credit = Number.isSafeInteger(stated) && stated > 0 ? Math.min(stated, paid) : 0;
          // Sessions opened before the fee (T27), or without one, state none.
          const fee = Math.min(cents(Number(o?.metadata?.topup_fee_microdollars)), paid - credit);
          actions = o?.metadata?.product !== 'tally' || o?.payment_status !== 'paid'
            ? [{ kind: 'ignored', reason: 'not_a_paid_tally_session' }]
            : credit <= 0 ? [{ kind: 'ignored', reason: 'no_credit' }]
              : [{ kind: 'checkout_paid', id: o.id, payment_id: o.payment_intent ?? null, account: o.metadata.account,
                credit_microdollars: credit, card_cost_microdollars: paid - credit - fee, topup_fee_microdollars: fee,
                allocate_service: o.metadata.allocate_service, started_by: o.metadata.started_by,
                saved_customer: o.metadata.save_card === '1' && typeof o.customer === 'string' ? o.customer : null }];
          break;
        }
        case 'charge.refunded': actions = (o?.refunds?.data ?? []).map(r => ({ ...refund(r), payment_id: o.payment_intent })); break;
        case 'refund.created': case 'refund.updated': actions = [refund(o)]; break;
        case 'refund.failed': actions = o?.id && ['failed', 'canceled'].includes(o.status)
          ? [refund(o)] : [{ kind: 'ignored', reason: 'not_a_failed_refund' }]; break;
        case 'payment_intent.succeeded': case 'payment_intent.payment_failed':
          actions = [{ kind: 'recharge', ...recharge(o), succeeded: event.type === 'payment_intent.succeeded' }]; break;
        case 'charge.dispute.created': actions = [{ kind: 'dispute', id: o?.id, payment_id: o?.payment_intent,
          amount_microdollars: micros(o?.amount), fee_microdollars: micros((o?.balance_transactions ?? []).reduce((n, t) => n + cents(t?.fee), 0)) }]; break;
        default: actions = [{ kind: 'ignored', reason: 'event_type' }];
      }
      return { type: event?.type ?? null, actions, collection: event?.type === 'charge.refunded' ? 'refunds' : null };
    }
  };
}
