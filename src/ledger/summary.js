/**
 * The account summary devicebasedauth.org's joined view reads (task B5; DBA
 * todo/joined_accounts.md §5.2), from `GET /v1/dba/summary`. It is in the same shape the four
 * services give, so DBA shows tally beside them: the free balance, what is held in allowances,
 * and what the services settled from those allowances today and this month (UTC). tally sets no
 * spending caps of its own, so `caps` is null; each service keeps its own.
 */
import { DAY_MS } from '../config.js';
import { assertAcct, userAccount } from './accounts.js';
import { holdState } from './allowances.js';
import { refundable } from './payments.js';
import { frozen } from './transfers.js';

/** µ$ the services settled from `acct`'s allowances since `since` (ms). */
function settledSince(book, acct, since) {
  return book.row(
    `SELECT COALESCE(SUM(e.amount), 0) AS total FROM entries e JOIN txns t ON t.seq = e.seq
      WHERE e.account_id >= ? AND e.account_id < ? AND t.kind = 'settle' AND t.created_at >= ?`,
    `hold:${acct}:`, `hold:${acct};`, since
  ).total * -1;
}

/**
 * The summary for `acct`, with links to `origin` (the statement page).
 * @param {import('./book.js').Book} book
 * @param {string} acct
 * @param {{ site: string, origin: string }} options
 */
export function accountSummary(book, acct, { site, origin }) {
  assertAcct(acct);
  book.ensureAccount(userAccount(acct));
  const now = book.now(); const today = new Date(now);
  const holds = book.rows('SELECT service FROM accounts WHERE id >= ? AND id < ? ORDER BY id', `hold:${acct}:`, `hold:${acct};`)
    .map(row => holdState(book, acct, row.service));
  const back = refundable(book, acct);
  return {
    site, account: acct, handle: null,
    status: frozen(book, acct) !== null ? 'frozen' : 'active',
    balance_microdollars: book.balance(userAccount(acct)),
    held_microdollars: holds.reduce((n, h) => n + h.held_microdollars, 0),
    spent_today_microdollars: settledSince(book, acct, now - (now % DAY_MS)),
    spent_month_microdollars: settledSince(book, acct, Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)),
    caps: { daily_microdollars: null, monthly_microdollars: null },
    refundable: back > 0, refundable_microdollars: back,
    // tally's own addition: each service's allowance, so the joined view can show where money sits.
    allowances: holds.map(h => ({ service: h.service, held_microdollars: h.held_microdollars, leased_microdollars: h.leased_microdollars })),
    links: { dashboard: `${origin}/`, deposit: `${origin}/?topup=1` },
    as_of: today.toISOString()
  };
}
