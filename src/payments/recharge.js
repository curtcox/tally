/**
 * The Worker's side of auto-recharge (task B1), run by the cron trigger. LedgerDO claims what is
 * due (src/ledger/recharge.js); each charge goes to Stripe here, outside any transaction, and its
 * answer is booked. A charge Stripe has not answered definitively stays pending and is sent again
 * with the same id on a later run. Stripe's `payment_intent.*` webhooks book the same answers, so
 * whichever arrives first wins and the other is a duplicate.
 */
import { topupsOpen } from '../config.js';
import { ledger } from '../ledger-client.js';
import { paymentProvider } from './provider.js';
import { paymentLedger } from './ledger.js';
import { PAYMENT_PRINCIPAL } from '../ledger/accounts.js';

const RECHARGE = Object.freeze({ type: 'system', id: 'recharge' });


/** Books a PaymentIntent that succeeded for recharge `id`, and its processing fee. */
export async function bookRecharge(env, id, intent) {
  const booked = await paymentLedger(env, 'recharge_paid', { principal: PAYMENT_PRINCIPAL, recharge_id: id, processor_payment_id: intent.id, received_microdollars: intent.amount_microdollars });
  const fee = await paymentProvider(env).processingFee(intent.id);
  if (fee) await ledger(env, 'processor_fee', { principal: PAYMENT_PRINCIPAL, fee_id: fee.id, fee_microdollars: fee.amount_microdollars });
  return booked;
}

async function executeRecharge(env, provider, recharge) {
  try {
    const intent = await provider.charge(recharge);
    if (intent.status === 'succeeded') { await bookRecharge(env, recharge.id, intent); return 'succeeded'; }
    if (intent.status === 'processing') return 'processing';
    // No card, or one that needs the cardholder (`requires_action`): pause until they act.
    const outcome = intent.status === 'no_card' ? 'no_saved_card' : intent.status;
    await ledger(env, 'recharge_failed', { principal: RECHARGE, recharge_id: recharge.id, code: outcome });
    return outcome;
  } catch (error) {
    // Stripe refused (a 4xx: a declined card, a deleted customer). Anything else may have
    // charged, so the attempt stays pending and goes again with the same id.
    if (error?.details?.definitive !== true) return 'retry';
    const outcome = error.details.processor_code ?? 'refused';
    await ledger(env, 'recharge_failed', { principal: RECHARGE, recharge_id: recharge.id, code: outcome });
    return outcome;
  }
}

/** One scheduled run: charge every due recharge. Returns what happened to each, for logs and tests. */
export async function runRecharges(env) {
  // The launch switch also stops scheduled money, before claiming or retrying an attempt.
  // Stripe webhooks still book charges that were already sent while the switch was open.
  if (!topupsOpen(env)) return [];
  const provider = paymentProvider(env);
  await provider.ready();
  const { recharges } = await ledger(env, 'recharge_claim', { principal: RECHARGE });
  const results = [];
  for (const r of recharges) results.push({ id: r.id, outcome: await executeRecharge(env, provider, r) });
  return results;
}
