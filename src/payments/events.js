/** Verified, normalized provider events are booked outside the synchronous ledger transaction. */
import { ledger } from '../ledger-client.js';
import { limits } from '../config.js';
import { PAYMENT_PRINCIPAL as principal } from '../ledger/accounts.js';
import { paymentLedger } from './ledger.js';
import { bookRecharge } from './recharge.js';

async function afterPayment(env, provider, method, args) {
  try { return await paymentLedger(env, method, args); } catch (error) {
    if (error.code !== 'payment_pending') throw error;
    if (!await provider.ownsPayment(args.processor_payment_id)) return { ignored: 'unknown_payment' };
    throw error;
  }
}

async function bookCheckoutPaid(env, provider, event) {
  const booked = await paymentLedger(env, 'topup', {
    principal, session_id: event.id, processor_payment_id: event.payment_id, account: event.account,
    credit_microdollars: event.credit_microdollars, card_cost_microdollars: event.card_cost_microdollars,
    topup_fee_microdollars: event.topup_fee_microdollars ?? 0,
    allocate_service: event.allocate_service, started_by: event.started_by
  });
  if (event.saved_customer) await ledger(env, 'save_card', { principal, account: event.account, customer: event.saved_customer });
  if (event.payment_id) {
    const fee = await provider.processingFee(event.payment_id);
    if (fee) await ledger(env, 'processor_fee', { principal, fee_id: fee.id, fee_microdollars: fee.amount_microdollars });
  }
  return booked;
}

function bookRefundEvent(env, provider, event) {
  if (event.id && ['failed', 'canceled'].includes(event.status)) {
    return paymentLedger(env, 'failed_refund', {
      principal, tally_refund_id: event.local_refund_id ?? null, processor_refund_id: event.id, status: event.status
    });
  }
  if (event.status !== 'succeeded' || event.local_refund_id || !event.payment_id) {
    return { ignored: 'not_an_external_refund' };
  }
  return afterPayment(env, provider, 'external_refund', {
    principal, processor_refund_id: event.id, processor_payment_id: event.payment_id,
    amount_microdollars: event.amount_microdollars
  });
}

function bookRechargeEvent(env, _provider, event) {
  if (typeof event.recharge_id !== 'string') return { ignored: 'not_a_recharge' };
  if (event.succeeded) return event.status === 'succeeded' ? bookRecharge(env, event.recharge_id, event) : { ignored: 'not_succeeded' };
  return ledger(env, 'recharge_failed', { principal, recharge_id: event.recharge_id, code: event.failure_code });
}

function bookDisputeEvent(env, provider, event) {
  if (!event.payment_id) return { ignored: 'no_payment_intent' };
  const fee = event.fee_microdollars > 0 ? event.fee_microdollars : limits(env).DISPUTE_FEE_MICRODOLLARS;
  return afterPayment(env, provider, 'dispute', {
    principal, dispute_id: event.id, processor_payment_id: event.payment_id,
    amount_microdollars: event.amount_microdollars, fee_microdollars: fee
  });
}

const EVENT_HANDLERS = {
  ignored: (_env, _provider, event) => ({ ignored: event.reason }),
  checkout_paid: bookCheckoutPaid,
  refund: bookRefundEvent,
  recharge: bookRechargeEvent,
  dispute: bookDisputeEvent
};

/** Dispatches one authenticated domain event. Unknown or irrelevant events post nothing. */
export async function bookPaymentEvent(env, provider, event) {
  const handler = EVENT_HANDLERS[event.kind];
  return handler ? handler(env, provider, event) : { ignored: 'event_type' };
}
