/**
 * A user's own export (PRINCIPLES.md §3.1.1, task B9): everything tally holds for one account,
 * without the operator. The format is docs/EXPORT.md. Pages share one `as_of_seq`, like the
 * operator's export (export.js):
 *
 * - the first page has `state`, the account as it is now: balances, holds with their leases and
 *   rules, payments, refunds, withdrawals, the saved card and recharge log, agent top-ups;
 * - every page has `history`, the transactions that touched the account's balance or holds, oldest
 *   first, with the entries on those accounts only.
 *
 * Other people's account ids stay out: an incoming transfer does not name its sender (the
 * statement does not either), and the operator is only "operator".
 */
import { assert } from './errors.js';
import { assertAcct, userAccount } from './accounts.js';
import { holdState, withdrawalsOf } from './allowances.js';
import { allAgentTopups } from './agent-topups.js';
import { lastSeq, readCursor } from './export.js';
import { payments, refundable, refundsOf } from './payments.js';
import { rechargeAttempts, rechargeRule, savedCard } from './recharge.js';
import { frozen } from './transfers.js';
import { checkoutRequests } from './checkouts.js';

export const USER_EXPORT_FORMAT = 'tally-user-export';
export const USER_EXPORT_VERSION = 1;
export const USER_EXPORT_PAGE = Object.freeze({ size: 500, max: 2000 });

/**
 * Where every table that holds a user's data appears in the export. A test compares this with the
 * schema, so a new table has to be exported (or excused here) before it can ship.
 */
export const EXPORTED_TABLES = Object.freeze({
  accounts: 'state.balance_microdollars and state.holds',
  entries: 'history[].entries',
  txns: 'history',
  payments: 'state.payments',
  refunds: 'state.refunds',
  leases: 'state.holds',
  spend_only: 'state.holds[].spend_only_microdollars (what is left of it; spent credit is in history)',
  withdrawals: 'state.withdrawals',
  allowance_rules: 'state.holds[].rule',
  agent_topups: 'state.agent_topups',
  saved_cards: 'state.saved_card',
  recharge_rules: 'state.recharge_rule',
  recharge_attempts: 'state.recharge_attempts',
  account_flags: 'state.frozen',
  idempotency: 'state.checkout_requests (Checkout plans and results; other cached replies are described in docs/EXPORT.md)'
});

/** Tables with no user data of their own. */
export const NOT_EXPORTED = Object.freeze({
  services: 'the services on the ledger, not a user\'s data',
  archives: 'the hash chain of the monthly copies'
});

/** The parts of a transaction's `meta` that are about this user. `loss` is tally's own. */
const META = ['payment', 'refund', 'stripe_refund', 'dispute', 'withdrawal', 'local_ref', 'reverses_kind', 'spend_only'];

const iso = ms => (ms === null || ms === undefined ? null : new Date(ms).toISOString());

function readMeta(text) {
  const meta = text ? JSON.parse(text) : {};
  return { meta, shown: Object.fromEntries(META.filter(k => meta[k] !== undefined && meta[k] !== null).map(k => [k, meta[k]])) };
}

/** Who posted it, without anyone else's account id. */
function postedBy(principal, acct) {
  if (principal === `user:${acct}`) return 'you';
  if (principal.startsWith('user:')) return 'another user';
  return principal.startsWith('operator:') ? 'operator' : principal;
}

/** Everything but the history, as it is now. */
function accountState(book, acct) {
  const holds = book.holdServices(acct);
  const card = savedCard(book, acct);
  const rule = rechargeRule(book, acct);
  return {
    checkout_requests: checkoutRequests(book, acct),
    opened_at: iso(book.account(userAccount(acct))?.created_at),
    balance_microdollars: book.balance(userAccount(acct)),
    refundable_microdollars: refundable(book, acct),
    frozen: frozen(book, acct),
    holds: holds.map(service => {
      const h = holdState(book, acct, service);
      return {
        ...h, lease_expires_at: iso(h.lease_expires_at),
        rule: h.rule ? { refill_to_microdollars: h.rule.refill_to, when_below_microdollars: h.rule.when_below, max_per_month_microdollars: h.rule.max_per_month, updated_at: iso(h.rule.updated_at) } : null
      };
    }),
    payments: payments(book, acct).map(p => ({
      id: p.id, payment_intent: p.payment_intent, credit_microdollars: p.credit, card_cost_microdollars: p.card_cost, topup_fee_microdollars: p.topup_fee,
      unrefunded_microdollars: p.refundable, created_at: iso(p.created_at)
    })),
    refunds: refundsOf(book, acct)
      .map(r => ({ id: r.id, payment_id: r.payment_id, amount_microdollars: r.amount, stripe_refund_id: r.stripe_refund_id, txn_id: r.txn_id, reversed: r.reversed === 1, created_at: iso(r.created_at) })),
    withdrawals: withdrawalsOf(book, acct)
      .map(w => ({ id: w.id, from: w.service, to: w.target === 'user' ? 'balance' : w.target.split(':')[2], remaining_microdollars: w.remaining, status: w.status, requested_at: iso(w.requested_at), due_at: iso(w.due_at) })),
    saved_card: card ? { stripe_customer: card.customer, saved_at: iso(card.saved_at) } : null,
    recharge_rule: rule ? { below_microdollars: rule.below, amount_microdollars: rule.amount, status: rule.status, paused_reason: rule.reason, updated_at: iso(rule.updated_at) } : null,
    recharge_attempts: rechargeAttempts(book, acct)
      .map(a => ({ id: a.id, credit_microdollars: a.credit, card_cost_microdollars: a.card_cost, topup_fee_microdollars: a.topup_fee, status: a.status, code: a.code, started_at: iso(a.started_at), finished_at: iso(a.finished_at) })),
    agent_topups: allAgentTopups(book, acct)
      .map(a => ({ credit_microdollars: a.credit, agent: a.agent, started_at: iso(a.started_at) }))
  };
}

function historyPage(book, acct, asOf, after, size) {
  const own = [userAccount(acct), `hold:${acct}:`, `hold:${acct};`];
  const OWN = '(e.account_id = ? OR (e.account_id >= ? AND e.account_id < ?))';
  const txns = book.rows(
    `SELECT seq, id, kind, principal, reverses, memo, meta, created_at FROM txns
      WHERE seq IN (SELECT e.seq FROM entries e WHERE ${OWN} AND e.seq > ? AND e.seq <= ?) ORDER BY seq LIMIT ?`, ...own, after, asOf, size + 1);
  const page = txns.slice(0, size);
  const entries = new Map(page.map(t => [t.seq, []]));
  if (page.length) {
    for (const e of book.rows(`SELECT e.seq, e.account_id, e.amount, e.balance_after FROM entries e WHERE ${OWN} AND e.seq >= ? AND e.seq <= ? ORDER BY e.seq, e.account_id`, ...own, page[0].seq, page[page.length - 1].seq)) {
      entries.get(e.seq).push({ account: e.account_id, amount_microdollars: e.amount, balance_after_microdollars: e.balance_after });
    }
  }
  return {
    history: page.map(t => {
      const { meta, shown } = readMeta(t.meta);
      return {
        seq: t.seq, txn_id: t.id, kind: t.kind, posted_by: postedBy(t.principal, acct), reverses: t.reverses, memo: t.memo,
        // Only the sender, who named the recipient, sees the other account.
        ...(t.kind === 'transfer' && meta.from === acct ? { to: meta.to } : {}),
        meta: shown, created_at: iso(t.created_at), entries: entries.get(t.seq)
      };
    }),
    next_cursor: txns.length > size ? `${asOf}.${page[page.length - 1].seq}` : null
  };
}

function pageSize(limit) {
  if (limit === undefined || limit === null) return USER_EXPORT_PAGE.size;
  assert(Number.isSafeInteger(limit) && limit > 0, 400, 'invalid_limit', 'limit must be a positive integer');
  return Math.min(limit, USER_EXPORT_PAGE.max);
}

/**
 * One page of `acct`'s export; `cursor` is the previous page's `next_cursor`.
 * @param {import('./book.js').Book} book
 * @param {string} acct
 * @param {{ cursor?: string|null, limit?: number }} [options]
 */
export function exportAccount(book, acct, { cursor = null, limit } = {}) {
  assertAcct(acct);
  book.ensureAccount(userAccount(acct));
  const size = pageSize(limit);
  const at = readCursor(cursor);
  const after = at ? Number(at.position) : 0;
  assert(Number.isSafeInteger(after) && after >= 0, 400, 'invalid_cursor', 'Use the next_cursor of the previous page');
  const last = lastSeq(book);
  const asOf = at ? Math.min(at.asOf, last) : last;
  return {
    format: USER_EXPORT_FORMAT, version: USER_EXPORT_VERSION, account: acct, as_of_seq: asOf,
    ...(at ? {} : { exported_at: iso(book.now()), state: accountState(book, acct) }),
    ...historyPage(book, acct, asOf, after, size)
  };
}
