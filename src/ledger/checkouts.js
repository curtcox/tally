/** Durable Checkout request binding and results. These records never post or modify money. */
import { assert } from './errors.js';
import { principalKey } from './rules.js';
import { assertAmount, assertNonNegative } from './money.js';
import { startAgentTopup } from './agent-topups.js';
import { assertAcct, userAccount } from './accounts.js';
import { assertWithinBudget } from './loss-budget.js';
import { savedCustomer } from './recharge.js';

// Stripe retains keys for at least 24 hours. Leave an hour for clock/transport uncertainty.
export const CHECKOUT_RETRY_MS = 23 * 3600_000;
const completedOwner = principal => ({ type: 'system', id: `checkout:${principalKey(principal)}` });
const storedResult = (book, principal, key) => book.row('SELECT response FROM idempotency WHERE principal = ? AND key = ?', principalKey(completedOwner(principal)), key);

const assertNewAccount = (book, account) => {
  assert(!book.account(userAccount(account)), 409, 'account_exists', 'That account already exists; it adds money with a top-up');
};

/** Context for starting a user top-up: checks the loss budget, ensures the account, and reads any saved card. */
export function topupContext(book, acct, limits) {
  assertWithinBudget(book, limits);
  return { account_created_at: book.ensureAccount(userAccount(acct)).created_at, saved_customer: savedCustomer(book, acct) };
}

/** Checks paid sign-up eligibility (T14): loss budget open and account does not yet exist. */
export function signupContext(book, account, limits) {
  assertAcct(account); assertWithinBudget(book, limits);
  assertNewAccount(book, account);
  return { ok: true };
}

/** Prepares a paid sign-up Checkout (T14), enforcing loss budget and new-account eligibility atomically. */
export function prepareSignup(book, args, limits) {
  assertAcct(args.account); assertWithinBudget(book, limits);
  return prepareCheckout(book, { ...args, agent: null, checkout: { ...args.checkout, allocate_service: args.principal.id } }, limits, () => {
    assertNewAccount(book, args.account);
  });
}

/** Binds the caller's key and recipient atomically with any agent cap, before the processor. */
export function prepareCheckout(book, args, limits, admit = () => {}) {
  const { principal, idempotency_key: key, request_hash: hash, checkout, agent } = args;
  const prepared = book.idempotent(principal, key, hash, () => {
    admit();
    assertAmount(checkout.credit_microdollars);
    assertNonNegative(checkout.card_cost_microdollars);
    assertNonNegative(checkout.topup_fee_microdollars ?? 0);
    const account = principal.type === 'user' ? principal.id : assertAcct(args.account);
    const cap = agent ? startAgentTopup(book, {
      account: principal.id, key, credit_microdollars: checkout.credit_microdollars,
      agent: agent.agent ?? agent.name, cap: limits.AGENT_TOPUP_DAILY_MICRODOLLARS
    }) : null;
    if (principal.type === 'service') {
      // A recipient's export finds service-opened requests by primary key, without scanning
      // every service settlement's idempotency record or adding an index to all money writes.
      book.idempotent({ type: 'system', id: `checkout-owner:${account}` }, args.export_key, hash,
        () => ({ principal: principalKey(principal), key }));
    }
    return { checkout_plan: { ...checkout, account },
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
  const rows = book.rows(`SELECT i.principal, i.key, i.response, i.created_at, r.response AS completed
    FROM idempotency i LEFT JOIN idempotency r ON r.principal = ? AND r.key = i.key
    WHERE i.principal = ? AND json_type(i.response, '$.checkout_plan') = 'object'
    ORDER BY i.created_at, i.key`, `system:checkout:user:${acct}`, `user:${acct}`);
  rows.push(...book.rows(`SELECT i.principal, i.key, i.response, i.created_at, r.response AS completed
    FROM idempotency p JOIN idempotency i
      ON i.principal = json_extract(p.response, '$.principal') AND i.key = json_extract(p.response, '$.key')
    LEFT JOIN idempotency r ON r.principal = 'system:checkout:' || i.principal AND r.key = i.key
    WHERE p.principal = ?`, `system:checkout-owner:${acct}`));
  return rows.sort((a, b) => a.created_at - b.created_at || a.principal.localeCompare(b.principal) || a.key.localeCompare(b.key)).map(row => {
    const plan = JSON.parse(row.response);
    return { idempotency_key: row.key, requested_by: row.principal === `user:${acct}` ? 'you' : row.principal,
      ...plan.checkout_plan, agent_topups: plan.agent_topups,
      prepared_at: new Date(row.created_at).toISOString(), response: row.completed ? JSON.parse(row.completed) : null };
  });
}

/** Whether any legacy Checkout preparation without an explicit `provider_id` exists in the book. */
export const hasUnmarkedCheckout = book => Boolean(
  book.row("SELECT 1 AS found FROM idempotency WHERE json_type(response, '$.checkout_plan') = 'object' AND json_extract(response, '$.checkout_plan.provider_id') IS NULL LIMIT 1")
);
