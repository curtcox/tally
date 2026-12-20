/**
 * User-to-user transfers (docs/DECISIONS.md T7). They come only from the sender's free balance,
 * never from holds. The rules:
 *
 * - at least TRANSFER_MIN;
 * - at most TRANSFER_DAILY per sender per UTC day;
 * - not out of credit topped up in the last TRANSFER_HOLD_DAYS;
 * - only to an account that already exists on the ledger, so a typo cannot strand money;
 * - never from a frozen account (T18).
 */
import { DAY_MS } from '../config.js';
import { assert } from './errors.js';
import { assertAcct, userAccount } from './accounts.js';
import { assertAmount } from './money.js';

/** Whether the account is frozen (an unresolved dispute) and why. */
export function frozen(book, acct) {
  const row = book.row('SELECT frozen, reason FROM account_flags WHERE account = ?', acct);
  return row?.frozen ? row.reason || 'frozen' : null;
}

/** Freezes or unfreezes an account (Stripe disputes; the operator). */
export function setFrozen(book, acct, isFrozen, reason = null) {
  book.sql.exec('INSERT INTO account_flags (account, frozen, reason, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (account) DO UPDATE SET frozen = excluded.frozen, reason = excluded.reason, updated_at = excluded.updated_at',
    assertAcct(acct), isFrozen ? 1 : 0, reason, book.now());
}

/** Updates an account's freeze flag and returns its new state. */
export function freezeAccount(book, { account, frozen: isFrozen, reason = null }) {
  setFrozen(book, account, isFrozen, reason);
  return { account, frozen: !!isFrozen };
}

/** Credit topped up into `acct` after `since` (ms), net of any reversal. */
export function recentTopups(book, acct, since) {
  return book.row(
    "SELECT COALESCE(SUM(e.amount), 0) AS total FROM entries e JOIN txns t ON t.seq = e.seq WHERE e.account_id = ? AND t.created_at > ? AND (t.kind = 'topup' OR (t.kind = 'reversal' AND json_extract(t.meta, '$.reverses_kind') = 'topup'))",
    userAccount(acct), since
  ).total;
}

/** What `acct` sent by transfer since `since` (ms). */
export function transferredOut(book, acct, since) {
  return -book.row("SELECT COALESCE(SUM(e.amount), 0) AS total FROM entries e JOIN txns t ON t.seq = e.seq WHERE e.account_id = ? AND e.amount < 0 AND t.kind = 'transfer' AND t.created_at >= ?", userAccount(acct), since).total;
}

/** How much `acct` may transfer right now. */
export function transferable(book, acct, limits) {
  const now = book.now();
  const balance = book.balance(userAccount(acct));
  const held = Math.max(recentTopups(book, acct, now - limits.TRANSFER_HOLD_DAYS * DAY_MS), 0);
  const today = now - (now % DAY_MS);
  const room = limits.TRANSFER_DAILY_MICRODOLLARS - transferredOut(book, acct, today);
  return Math.max(Math.min(balance - held, room), 0);
}

/**
 * Posts a transfer from the principal's balance to `to`.
 * @param {import('./book.js').Book} book
 * @param {import('./rules.js').Principal} principal a user (or the operator acting for `from`)
 */
export function transfer(book, principal, { from, to, amount_microdollars, memo }, limits) {
  assertAcct(from, 'from'); assertAcct(to, 'to'); assertAmount(amount_microdollars);
  assert(from !== to, 400, 'invalid_transfer', 'Cannot transfer to yourself');
  assert(amount_microdollars >= limits.TRANSFER_MIN_MICRODOLLARS, 400, 'transfer_too_small', 'Transfer is below the minimum', { minimum_microdollars: limits.TRANSFER_MIN_MICRODOLLARS });
  const reason = frozen(book, from);
  assert(!reason, 403, 'account_frozen', 'Transfers are paused on this account', { reason });
  assert(book.account(userAccount(to)), 404, 'unknown_recipient', 'The recipient has no tally account yet; ask them to open their statement once');
  book.ensureAccount(userAccount(from));
  const allowed = transferable(book, from, limits);
  assert(amount_microdollars <= allowed, 402, 'transfer_limit', 'That is more than you can transfer now (recent top-ups and the daily limit count)', {
    required_microdollars: amount_microdollars, available_microdollars: allowed
  });
  const posted = book.post({ kind: 'transfer', principal, memo, meta: { from, to },
    legs: [{ account: userAccount(from), amount: -amount_microdollars }, { account: userAccount(to), amount: amount_microdollars }] });
  return { txn_id: posted.txn_id, balance_microdollars: book.balance(userAccount(from)) };
}
