/**
 * User routes (DBA credential). The account is always the caller's own: no route takes an account
 * id for the user it acts on.
 */
import { ledger } from '../ledger-client.js';
import { LedgerError, assert } from '../ledger/errors.js';
import { MICRO_PER_CENT, cardCostCents, centsToMicro, floorDiv } from '../ledger/money.js';
import { limits } from '../config.js';
import { createCheckoutSession } from '../payments/stripe.js';

const DAY = 86_400_000;
const int = (value, name) => {
  assert(Number.isSafeInteger(value), 400, 'invalid_amount', `${name} must be an integer number of micro-dollars`);
  return value;
};

export function statement({ env, principal, url }) {
  const limit = url.searchParams.get('limit');
  return ledger(env, 'statement', { principal, cursor: url.searchParams.get('cursor'), limit: limit === null ? undefined : Number(limit) });
}

/** The origins a Checkout return may go to: tally itself and any in RETURN_ORIGINS. */
function returnOrigins(env) {
  return new Set([env.APP_ORIGIN, ...String(env.RETURN_ORIGINS ?? '').split(',').map(s => s.trim())].filter(Boolean));
}

/**
 * Starts a top-up: a Stripe Checkout Session for the credit plus the card cost on top (T3). The
 * balance moves only when Stripe's webhook confirms the payment.
 */
export async function topup({ env, principal, body, idempotency }) {
  assert(env.LAUNCH_APPROVED === 'true', 503, 'topups_closed', 'Top-ups are not open yet');
  const credit = int(body.credit_microdollars, 'credit_microdollars');
  assert(credit > 0 && credit % MICRO_PER_CENT === 0, 400, 'invalid_amount', 'credit_microdollars must be a positive whole number of cents');
  const cents = floorDiv(credit, MICRO_PER_CENT);
  const lim = limits(env);
  const { account_created_at } = await ledger(env, 'topup_context', { principal });
  const newAccount = Date.now() - account_created_at < lim.NEW_ACCOUNT_DAYS * DAY;
  const max = newAccount ? Math.min(lim.DEPOSIT_MAX_CENTS, lim.NEW_ACCOUNT_DEPOSIT_CAP_CENTS) : lim.DEPOSIT_MAX_CENTS;
  if (cents < lim.DEPOSIT_MIN_CENTS || cents > max) {
    throw new LedgerError(400, 'invalid_amount', newAccount ? 'New accounts can add at most the first-week limit per payment' : 'That top-up is outside the allowed range', {
      minimum_microdollars: centsToMicro(lim.DEPOSIT_MIN_CENTS), maximum_microdollars: centsToMicro(max)
    });
  }
  let returnUrl;
  try { returnUrl = new URL(body.return_url ?? `${env.APP_ORIGIN}/`); } catch { returnUrl = null; }
  assert(returnUrl && returnOrigins(env).has(returnUrl.origin), 400, 'invalid_return_url', 'return_url must be on tally or a registered service');
  const card = cardCostCents(cents);
  const session = await createCheckoutSession(env, {
    account: principal.id, creditCents: cents, cardCostCents: card, returnUrl: returnUrl.href,
    idempotencyKey: `topup:${principal.id}:${idempotency.idempotency_key}`
  });
  return { checkout_url: session.url, session_id: session.id, credit_microdollars: credit, card_cost_microdollars: centsToMicro(card) };
}

export const allocate = ({ env, principal, params, body, idempotency }) =>
  ledger(env, 'allocate', { principal, service: params.service, amount_microdollars: int(body.amount_microdollars, 'amount_microdollars'), ...idempotency });

export const withdraw = ({ env, principal, params, body, idempotency }) =>
  ledger(env, 'withdraw', { principal, service: params.service, amount_microdollars: int(body.amount_microdollars, 'amount_microdollars'), ...idempotency });

export const move = ({ env, principal, body, idempotency }) =>
  ledger(env, 'move', { principal, from: body.from, to: body.to, amount_microdollars: int(body.amount_microdollars, 'amount_microdollars'), ...idempotency });

export const setRule = ({ env, principal, params, body, idempotency }) =>
  ledger(env, 'set_rule', { principal, service: params.service, refill_to: body.refill_to, when_below: body.when_below, max_per_month: body.max_per_month, ...idempotency });

export const transfer = ({ env, principal, body, idempotency }) =>
  ledger(env, 'transfer', { principal, to: body.to, amount_microdollars: int(body.amount_microdollars, 'amount_microdollars'), memo: typeof body.memo === 'string' ? body.memo : undefined, ...idempotency });
