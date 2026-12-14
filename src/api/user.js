/**
 * User routes (DBA credential). The account is always the caller's own: no route takes an account
 * id for the user it acts on.
 */
import { ledger, sha256Hex } from '../ledger-client.js';
import { assert } from '../ledger/errors.js';
import { cardCostCents, centsToMicro, floorDiv, MICRO_PER_CENT } from '../ledger/money.js';
import { limits } from '../config.js';
import { createCheckoutSession, deleteCustomer } from '../payments/stripe.js';
import { checkReturnUrl, topupCents } from '../payments/topups.js';
import { agentOf } from '../auth/agents.js';

const DAY = 86_400_000;
const int = (value, name) => {
  assert(Number.isSafeInteger(value), 400, 'invalid_amount', `${name} must be an integer number of micro-dollars`);
  return value;
};

/** The account summary for DBA's joined view (task B5; DBA todo/joined_accounts.md §5.2). Reading it is free. */
export const summary = ({ env, principal }) => ledger(env, 'summary', { principal, site: env.TALLY_AUDIENCE ?? 'tally', origin: env.APP_ORIGIN });

export function statement({ env, principal, url }) {
  const limit = url.searchParams.get('limit');
  return ledger(env, 'statement', { principal, cursor: url.searchParams.get('cursor'), limit: limit === null ? undefined : Number(limit) });
}

/** One page of the caller's own export (task B9, docs/EXPORT.md). */
export function exportAccount({ env, principal, url }) {
  const limit = url.searchParams.get('limit');
  // Checked here: NaN would reach the ledger as null, which means "not given".
  assert(limit === null || Number.isSafeInteger(Number(limit)), 400, 'invalid_limit', 'limit must be an integer');
  return ledger(env, 'export_account', { principal, cursor: url.searchParams.get('cursor'), limit: limit === null ? undefined : Number(limit) });
}

/**
 * Starts a top-up: a Stripe Checkout Session for the credit plus the card cost on top (T3). The
 * balance moves only when Stripe's webhook confirms the payment. One an agent browser starts is
 * the user's own money, so it is allowed, but counted against a daily cap first (task B7).
 */
export async function topup({ request, env, principal, body, idempotency }) {
  assert(env.LAUNCH_APPROVED === 'true', 503, 'topups_closed', 'Top-ups are not open yet');
  const { account_created_at, saved_customer } = await ledger(env, 'topup_context', { principal });
  const cents = topupCents(env, body.credit_microdollars, Date.now() - account_created_at < limits(env).NEW_ACCOUNT_DAYS * DAY);
  const card = cardCostCents(cents);
  const agent = request ? agentOf(request) : null;
  const saveCard = body.save_card === true;
  // Saving a card is for auto-recharge, which only the user sets up (task B1).
  assert(!(saveCard && agent), 403, 'agent_cannot_save_card', 'An agent browser cannot save a card; save it yourself');
  const legacyKey = `topup:${principal.id}:${idempotency.idempotency_key}`;
  const prepared = await ledger(env, 'prepare_checkout', { principal, ...idempotency, agent,
    checkout: { credit_microdollars: centsToMicro(cents), card_cost_microdollars: centsToMicro(card),
      return_url: checkReturnUrl(env, body.return_url), save_card: saveCard, customer: saveCard ? saved_customer : null,
      started_by: agent?.name ?? null,
      processor_key: legacyKey.length <= 255 ? legacyKey : `topup:${await sha256Hex(legacyKey)}` } });
  if (prepared.response) return prepared.response;
  const plan = prepared.checkout_plan;
  const session = await createCheckoutSession(env, { account: plan.account,
    creditCents: floorDiv(plan.credit_microdollars, MICRO_PER_CENT), cardCostCents: floorDiv(plan.card_cost_microdollars, MICRO_PER_CENT),
    returnUrl: plan.return_url, idempotencyKey: plan.processor_key, saveCard: plan.save_card, customer: plan.customer,
    ...(plan.started_by ? { startedBy: plan.started_by } : {}) });
  return ledger(env, 'complete_checkout', { principal, ...idempotency, response: {
    checkout_url: session.url, session_id: session.id, credit_microdollars: plan.credit_microdollars, card_cost_microdollars: plan.card_cost_microdollars,
    ...(prepared.agent_topups ? { agent_topups: prepared.agent_topups } : {})
  } });
}

/**
 * Sets the auto-recharge rule (task B1): below `below_microdollars`, charge `amount_microdollars`
 * of credit (plus the card cost) to the saved card. Charging a card unattended is the user's own
 * decision, so an agent browser cannot set it.
 */
export function setRecharge({ request, env, principal, body, idempotency }) {
  assert(env.LAUNCH_APPROVED === 'true', 503, 'topups_closed', 'Top-ups are not open yet');
  assert(!(request && agentOf(request)), 403, 'agent_cannot_set_recharge', 'An agent browser cannot set up auto-recharge; set it yourself');
  return ledger(env, 'set_recharge', { principal, below_microdollars: body.below_microdollars, amount_microdollars: body.amount_microdollars, ...idempotency });
}

/** Turns auto-recharge off and forgets the saved card, deleting it at Stripe as far as it can. */
export async function clearRecharge({ env, principal, idempotency }) {
  const { forgotten_customer: customer, ...state } = await ledger(env, 'clear_recharge', { principal, ...idempotency });
  let deleted = null;
  if (customer) {
    try { await deleteCustomer(env, customer); deleted = true; } catch { deleted = false; }
  }
  return { ...state, card_deleted_at_processor: deleted };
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
