/**
 * Read-only views of the book: a user's statement, a service's view of one user, the trial balance
 * and the invariant check behind `GET /health?deep=1`.
 */
import { DAY_MS } from '../config.js';
import { LedgerError } from './errors.js';
import { ACCOUNT_TYPE, CONSTRAINED, assertAcct, userAccount, IDENTITY_SERVICE } from './accounts.js';
import { holdState } from './allowances.js';
import { lossBudget } from './loss-budget.js';
import { spendOnlyProblems } from './spend-only.js';
import { refundable, payments } from './payments.js';
import { frozen, transferable, recentTopups } from './transfers.js';
import { rechargeState } from './recharge.js';
import { recentAgentTopups } from './agent-topups.js';

const HISTORY_PAGE = 50;

/** A user's holds: one per hold account they have. */
function holdsOf(book, acct) {
  // Range scan on the primary key: 'hold:<acct>:' up to ';' (the character after ':'), so
  // `_` and `-` in account ids are matched literally.
  return book.rows('SELECT id, service FROM accounts WHERE id >= ? AND id < ? ORDER BY id', `hold:${acct}:`, `hold:${acct};`)
    .map(row => holdState(book, acct, row.service));
}

/**
 * The statement for `acct`: free balance, holds with their leases and rules, refundable and
 * transferable amounts, and history across the balance and every hold, newest first. `cursor` is
 * the `next_cursor` of the previous page.
 */
export function statement(book, acct, { cursor = null, limit = HISTORY_PAGE, limits } = {}) {
  assertAcct(acct);
  book.ensureAccount(userAccount(acct));
  // The cursor is "<seq>.<account>": entries are ordered by seq descending, then account id, and
  // one transaction has several entries, so a page may end in the middle of one.
  const [cursorSeq, cursorAccount] = cursor === null ? [Number.MAX_SAFE_INTEGER, ''] : [Number(String(cursor).split('.')[0]), String(cursor).split('.').slice(1).join('.')];
  const before = Number.isSafeInteger(cursorSeq) ? cursorSeq : 0;
  const size = Math.min(Math.max(Number.isSafeInteger(limit) ? limit : HISTORY_PAGE, 1), 200);
  const rows = book.rows(
    `SELECT e.seq, e.account_id AS account, e.amount, e.balance_after, t.id AS txn_id, t.kind, t.memo, t.created_at
       FROM entries e JOIN txns t ON t.seq = e.seq
      WHERE (e.account_id = ? OR (e.account_id >= ? AND e.account_id < ?))
        AND (e.seq < ? OR (e.seq = ? AND e.account_id > ?))
      ORDER BY e.seq DESC, e.account_id LIMIT ?`,
    userAccount(acct), `hold:${acct}:`, `hold:${acct};`, before, before, cursorAccount, size + 1
  );
  const page = rows.slice(0, size);
  return {
    account: acct,
    balance_microdollars: book.balance(userAccount(acct)),
    refundable_microdollars: refundable(book, acct),
    ...(limits ? { transferable_microdollars: transferable(book, acct, limits) } : {}),
    frozen: frozen(book, acct) !== null,
    holds: holdsOf(book, acct),
    payments: payments(book, acct).slice(0, 20),
    // Top-ups an agent browser started in the last 24 hours (task B7), so the page can show them.
    agent_topups: recentAgentTopups(book, acct),
    // Auto-recharge from a saved card (task B1).
    ...(limits ? { recharge: rechargeState(book, acct, limits) } : {}),
    history: page.map(r => ({
      txn_id: r.txn_id, kind: r.kind, account: r.account, amount_microdollars: r.amount,
      balance_after_microdollars: r.balance_after, memo: r.memo, created_at: new Date(r.created_at).toISOString()
    })),
    next_cursor: rows.length > size ? `${page[page.length - 1].seq}.${page[page.length - 1].account}` : null
  };
}

/** Whether an account holds any money: its free balance or an allowance for any service. */
function holdsMoney(book, acct) {
  return book.balance(userAccount(acct)) > 0 || holdsOf(book, acct).some(hold => hold.held_microdollars > 0);
}

/**
 * Top-up history is shared only while this service holds a funded allowance (T13). The service
 * that issues the identities also learns whether the account holds any money, yes or no, so it
 * never closes a dormant account whose owner would then lose the way to it (T29).
 */
export function serviceAccountView(book, service, acct) {
  assertAcct(acct);
  const hold = holdState(book, acct, service);
  const year = book.now() - 365 * DAY_MS;
  return { account: acct, ...hold, ...(service === IDENTITY_SERVICE ? { holds_money: holdsMoney(book, acct) } : {}), ...(hold.held_microdollars > 0
    ? { topups_12mo_microdollars: Math.max(recentTopups(book, acct, year), 0) } : {}) };
}

/** Every account with its balance, grouped by type, and the grand total (always 0). */
export function trialBalance(book, limits = null) {
  const accounts = book.rows(
    `SELECT a.id, a.type, COALESCE((SELECT balance_after FROM entries e WHERE e.account_id = a.id ORDER BY seq DESC LIMIT 1), 0) AS balance
       FROM accounts a ORDER BY a.type, a.id`
  );
  const by_type = {};
  for (const a of accounts) by_type[a.type] = (by_type[a.type] ?? 0) + a.balance;
  return {
    total_microdollars: accounts.reduce((n, a) => n + a.balance, 0),
    by_type,
    accounts: accounts.filter(a => a.type !== ACCOUNT_TYPE.user && a.type !== ACCOUNT_TYPE.hold),
    ...(limits ? { loss_budget: lossBudget(book, limits) } : {})
  };
}

/** One transaction with its entries, or 404 unknown_transaction. */
export function requireTxn(book, txnId) {
  const txn = book.txn(txnId);
  if (!txn) throw new LedgerError(404, 'unknown_transaction', 'No such transaction');
  return txn;
}

/**
 * Recomputes the invariants from the raw entries. Returns `{ ok, problems }`:
 * - the whole book and every transaction sum to zero;
 * - every account's latest `balance_after` equals the sum of its entries;
 * - no constrained account (`user`, `hold`, `revenue`) is negative;
 * - every lease, and all spend-only credit, is within its hold.
 */
export function checkBooks(book) {
  const problems = [];
  const total = book.row('SELECT COALESCE(SUM(amount), 0) AS total FROM entries').total;
  if (total !== 0) problems.push(`book sums to ${total}`);
  for (const t of book.rows('SELECT seq, SUM(amount) AS total FROM entries GROUP BY seq HAVING SUM(amount) <> 0')) problems.push(`txn seq ${t.seq} sums to ${t.total}`);
  for (const a of book.rows(
    `SELECT a.id, a.type, COALESCE(SUM(e.amount), 0) AS total,
            (SELECT balance_after FROM entries x WHERE x.account_id = a.id ORDER BY seq DESC LIMIT 1) AS latest
       FROM accounts a LEFT JOIN entries e ON e.account_id = a.id GROUP BY a.id`
  )) {
    if ((a.latest ?? 0) !== a.total) problems.push(`${a.id}: balance_after ${a.latest} != sum ${a.total}`);
    if (CONSTRAINED.has(a.type) && a.total < 0) problems.push(`${a.id} is negative (${a.total})`);
  }
  // Running balances must chain: each entry's balance_after = previous balance_after + amount.
  for (const bad of book.rows(
    `SELECT account_id, seq FROM (
       SELECT account_id, seq, amount, balance_after, LAG(balance_after, 1, 0) OVER (PARTITION BY account_id ORDER BY seq) AS prev FROM entries
     ) WHERE balance_after <> prev + amount LIMIT 20`
  )) problems.push(`${bad.account_id} seq ${bad.seq}: running balance breaks`);
  for (const l of book.rows(
    "SELECT l.account, l.service, l.leased, COALESCE((SELECT balance_after FROM entries e WHERE e.account_id = 'hold:' || l.account || ':' || l.service ORDER BY seq DESC LIMIT 1), 0) AS held FROM leases l WHERE l.leased > 0"
  )) if (l.leased > l.held) problems.push(`lease ${l.account}/${l.service} ${l.leased} exceeds hold ${l.held}`);
  problems.push(...spendOnlyProblems(book));
  return { ok: problems.length === 0, problems };
}
