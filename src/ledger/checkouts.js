/** Durable Checkout request binding and results. These records never post or modify money. */
import { assert } from './errors.js';
import { principalKey } from './rules.js';
import { assertAmount, assertNonNegative } from './money.js';
import { startAgentTopup } from './agent-topups.js';

// Stripe retains keys for at least 24 hours. Leave an hour for clock/transport uncertainty.
export const CHECKOUT_RETRY_MS = 23 * 3600_000;
const completedOwner = principal => ({ type: 'system', id: `checkout:${principalKey(principal)}` });
const storedResult = (book, principal, key) => book.row('SELECT response FROM idempotency WHERE principal = ? AND key = ?', principalKey(completedOwner(principal)), key);

/** Binds the public user key atomically with any agent cap, before contacting the processor. */
export function prepareCheckout(book, args, limits) {
  const { principal, idempotency_key: key, request_hash: hash, checkout, agent } = args;
  const prepared = book.idempotent(principal, key, hash, () => {
    assertAmount(checkout.credit_microdollars);
    assertNonNegative(checkout.card_cost_microdollars);
    const cap = agent ? startAgentTopup(book, {
      account: principal.id, key, credit_microdollars: checkout.credit_microdollars,
      agent: agent.agent ?? agent.name, cap: limits.AGENT_TOPUP_DAILY_MICRODOLLARS
    }) : null;
    return { checkout_plan: { ...checkout, account: principal.id },
      agent_topups: cap ? { started_by: agent.name, ...cap } : null, prepared_at: book.now() };
  });
  const stored = storedResult(book, principal, key);
  if (stored) return { response: JSON.parse(stored.response) };
  assert(book.now() - prepared.prepared_at < CHECKOUT_RETRY_MS, 503, 'checkout_outcome_unknown',
    'This Checkout request is too old to retry safely; reconcile its payment outcome before starting again');
  return prepared;
}

/** Saves the first successful reply under a separate internal owner; neither record is updated. */
export function completeCheckout(book, { principal, idempotency_key: key, request_hash: hash, response }) {
  const claim = book.row('SELECT request_hash, response FROM idempotency WHERE principal = ? AND key = ?', principalKey(principal), key);
  assert(claim?.request_hash === hash && JSON.parse(claim.response).checkout_plan, 409, 'idempotency_key_reused', 'No matching Checkout request');
  const { replayed: _replayed, ...result } = book.idempotent(completedOwner(principal), key, hash, () => response);
  return result;
}

/** Retained Checkout plans and successful replies belonging to this user, including unpaid ones. */
export function checkoutRequests(book, acct) {
  return book.rows(`SELECT i.key, i.response, i.created_at, r.response AS completed
    FROM idempotency i LEFT JOIN idempotency r ON r.principal = ? AND r.key = i.key
    WHERE i.principal = ? AND json_type(i.response, '$.checkout_plan') = 'object'
    ORDER BY i.created_at, i.key`, `system:checkout:user:${acct}`, `user:${acct}`).map(row => {
    const plan = JSON.parse(row.response);
    return { idempotency_key: row.key, ...plan.checkout_plan, agent_topups: plan.agent_topups,
      prepared_at: new Date(row.created_at).toISOString(), response: row.completed ? JSON.parse(row.completed) : null };
  });
}
