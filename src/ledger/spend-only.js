/**
 * Spend-only credit (docs/DECISIONS.md T30): credit a service paid into a user's allowance for it
 * that can be spent there and nowhere else. The user cannot withdraw it, move it to another
 * service or have it refunded. SubEtha pays the proceeds of a topic-name sale this way.
 *
 * The money is ordinary hold money in the book. This table says how much of each hold is
 * spend-only, the way `leases` says how much is leased, and `Book.post` refuses any debit but a
 * settlement that would leave less than that.
 *
 * - A settlement spends spend-only credit first, so the user keeps the money they can take back.
 * - A service may settle a reservation and give back what it did not use as ordinary credit into
 *   the allowance. That returns what was spent last first: the user's own money, then spend-only
 *   credit, which is spend-only again. Otherwise reserving and cancelling would turn it into money
 *   the user could withdraw.
 */
import { holdAccount } from './accounts.js';

/** The spend-only state of (acct, service), or null if it never had any. */
function state(book, acct, service) {
  return book.row('SELECT locked, locked_spent, own_spent FROM spend_only WHERE account = ? AND service = ?', acct, service);
}

function save(book, acct, service, { locked, locked_spent, own_spent }) {
  book.sql.exec(
    'INSERT INTO spend_only (account, service, locked, locked_spent, own_spent) VALUES (?, ?, ?, ?, ?) ON CONFLICT (account, service) DO UPDATE SET locked = excluded.locked, locked_spent = excluded.locked_spent, own_spent = excluded.own_spent',
    acct, service, locked, locked_spent, own_spent
  );
}

/** How much of the hold can only be spent, never taken out. */
export function spendOnly(book, acct, service) {
  return state(book, acct, service)?.locked ?? 0;
}

/** `amount` of spend-only credit was posted into the hold. */
export function addSpendOnly(book, acct, service, amount) {
  const s = state(book, acct, service) ?? { locked: 0, locked_spent: 0, own_spent: 0 };
  save(book, acct, service, { ...s, locked: s.locked + amount });
}

/** A settlement took `amount` from the hold: spend-only credit first. */
export function settledFrom(book, acct, service, amount) {
  const s = state(book, acct, service);
  if (!s) return;
  const part = Math.min(s.locked, amount); const own = amount - part;
  save(book, acct, service, { locked: s.locked - part, locked_spent: s.locked_spent + part, own_spent: part > 0 ? own : s.own_spent + own });
}

/** The service gave `amount` back into the hold: what was spent last comes back first. */
export function returnedTo(book, acct, service, amount) {
  const s = state(book, acct, service);
  if (!s) return;
  const own = Math.min(amount, s.own_spent); const part = Math.min(amount - own, s.locked_spent);
  save(book, acct, service, { locked: s.locked + part, locked_spent: s.locked_spent - part, own_spent: s.own_spent - own });
}

/**
 * The operator is about to reverse transaction `id`. Undoing spend-only credit lifts its mark, so
 * the posting may take it out; undoing a settlement gives its money back.
 */
export function beforeReversal(book, id) {
  const txn = book.txn(id);
  const leg = txn?.entries.find(e => e.account.startsWith('hold:'));
  if (!leg) return;
  const { owner, service } = book.account(leg.account);
  if (txn.kind === 'settle') returnedTo(book, owner, service, -leg.amount);
  if (txn.kind === 'service_credit' && txn.meta?.spend_only) {
    const s = state(book, owner, service);
    save(book, owner, service, { ...s, locked: Math.max(s.locked - leg.amount, 0) });
  }
}

/** Updates spend-only state for a reversal and posts the reversing transaction. */
export function reverseTxn(book, principal, txnId, memo) {
  beforeReversal(book, txnId);
  return book.reverse(txnId, principal, memo);
}

/** Problems for `checkBooks`: no hold may hold less than its spend-only credit. */
export function spendOnlyProblems(book) {
  return book.rows('SELECT account, service, locked FROM spend_only WHERE locked > 0')
    .filter(s => s.locked > book.balance(holdAccount(s.account, s.service)))
    .map(s => `spend-only ${s.account}/${s.service} ${s.locked} exceeds its hold`);
}
