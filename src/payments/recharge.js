/**
 * The Worker's side of auto-recharge (STATUS B1), run by the cron trigger. LedgerDO claims what is
 * due (src/ledger/recharge.js); each charge goes to Stripe here, outside any transaction, and its
 * answer is booked. A charge Stripe has not answered definitively stays pending and is sent again
 * with the same id on a later run. Stripe's `payment_intent.*` webhooks book the same answers, so
 * whichever arrives first wins and the other is a duplicate.
 */
import { ledger } from '../ledger-client.js';
import { MICRO_PER_CENT, centsToMicro, floorDiv } from '../ledger/money.js';
import { chargeSavedCard, processorFee } from './stripe.js';

const RECHARGE = Object.freeze({ type: 'system', id: 'recharge' });
const STRIPE = Object.freeze({ type: 'system', id: 'stripe' });

/** Books a PaymentIntent that succeeded for recharge `id`, and its processing fee. */
export async function bookRecharge(env, id, intent) {
  const booked = await ledger(env, 'recharge_paid', { principal: STRIPE, recharge_id: id, payment_intent: intent.id, received_microdollars: centsToMicro(intent.amount_received ?? intent.amount) });
  const fee = await processorFee(env, intent.id);
  if (fee) await ledger(env, 'processor_fee', { principal: STRIPE, fee_id: fee.id, fee_microdollars: centsToMicro(fee.fee_cents) });
  return booked;
}

/** One scheduled run: charge every due recharge. Returns what happened to each, for logs and tests. */
export async function runRecharges(env) {
  // The launch switch also stops scheduled money, before claiming or retrying an attempt.
  // Stripe webhooks still book charges that were already sent while the switch was open.
  if (env.LAUNCH_APPROVED !== 'true') return [];
  const { recharges } = await ledger(env, 'recharge_claim', { principal: RECHARGE });
  const results = [];
  for (const r of recharges) {
    let outcome;
    try {
      const intent = await chargeSavedCard(env, {
        rechargeId: r.id, account: r.account, customer: r.customer,
        creditCents: floorDiv(r.credit_microdollars, MICRO_PER_CENT), cardCostCents: floorDiv(r.card_cost_microdollars, MICRO_PER_CENT)
      });
      if (intent.status === 'succeeded') { await bookRecharge(env, r.id, intent); outcome = 'succeeded'; }
      else if (intent.status === 'processing') outcome = 'processing';
      else {
        // No card, or one that needs the cardholder (`requires_action`): pause until they act.
        outcome = intent.status === 'no_card' ? 'no_saved_card' : intent.status;
        await ledger(env, 'recharge_failed', { principal: RECHARGE, recharge_id: r.id, code: outcome });
      }
    } catch (error) {
      // Stripe refused (a 4xx: a declined card, a deleted customer). Anything else may have
      // charged, so the attempt stays pending and goes again with the same id.
      if (error?.details?.definitive === true) {
        outcome = error.details.stripe_code ?? 'refused';
        await ledger(env, 'recharge_failed', { principal: RECHARGE, recharge_id: r.id, code: outcome });
      } else outcome = 'retry';
    }
    results.push({ id: r.id, outcome });
  }
  return results;
}
