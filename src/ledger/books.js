/**
 * The aggregate side of the published books (task published-books; PRINCIPLES §4.3.4): monthly
 * totals over the revenue and fee accounts, for closed months only. It reads no user or hold
 * account and returns no account, transaction or payment id, so the public route can use it.
 *
 * Closed months only, because a running total for the current month would show single payments as
 * they happen. History is append-only, so a closed month never changes and is computed once.
 */
import { ACCOUNT_TYPE } from './accounts.js';

const MONTHS = 12;
/** A month is shown once it has been closed this long, as for the archive (archive.js). */
const GRACE_MS = 3_600_000;

const monthStart = (ms, offset = 0) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1); };
const monthName = ms => new Date(ms).toISOString().slice(0, 7);

/** The last computed months per book, keyed by the month they run up to. */
const computed = new WeakMap();

/**
 * Up to twelve closed months (UTC), oldest first, starting at the book's first transaction. A
 * reversal counts under the kind it reverses, in the month it was posted.
 */
export function monthlyBooks(book) {
  const end = monthStart(book.now() - GRACE_MS);
  const known = computed.get(book);
  if (known?.end === end) return { months: known.months, settled_microdollars: known.settled };
  const first = book.row('SELECT created_at FROM txns ORDER BY seq LIMIT 1');
  const start = first ? Math.max(monthStart(first.created_at), monthStart(end, -MONTHS)) : end;
  const months = [];
  for (let from = start; from < end; from = monthStart(from, 1)) months.push(oneMonth(book, from, monthStart(from, 1)));
  // Everything ever settled in closed months, for the bound on prepaid work still owed. Credits a
  // service gave back don't lower it: the settled work may still be owed.
  const settled = book.row(
    "SELECT COALESCE(SUM(e.amount), 0) AS total FROM txns t JOIN entries e ON e.seq = t.seq JOIN accounts a ON a.id = e.account_id LEFT JOIN txns o ON o.id = t.reverses WHERE t.created_at < ? AND a.type = ? AND COALESCE(o.kind, t.kind) = 'settle'", end, ACCOUNT_TYPE.revenue
  ).total;
  computed.set(book, { end, months, settled });
  return { months, settled_microdollars: settled };
}

function oneMonth(book, from, to) {
  const totals = { service_revenue: 0, topup_fees: 0, card_processing: 0, payment_loss: 0 };
  const rows = book.rows(
    `SELECT a.type AS type, COALESCE(o.kind, t.kind) AS kind, SUM(e.amount) AS total
       FROM txns t JOIN entries e ON e.seq = t.seq JOIN accounts a ON a.id = e.account_id LEFT JOIN txns o ON o.id = t.reverses
      WHERE t.created_at >= ? AND t.created_at < ? AND a.type IN (?, ?)
      GROUP BY a.type, COALESCE(o.kind, t.kind)`, from, to, ACCOUNT_TYPE.revenue, ACCOUNT_TYPE.fees
  );
  for (const r of rows) {
    if (r.type === ACCOUNT_TYPE.revenue && r.kind === 'topup') totals.topup_fees += r.total;
    else if (r.type === ACCOUNT_TYPE.revenue) totals.service_revenue += r.total;
    else if (r.kind === 'refund' || r.kind === 'dispute') totals.payment_loss -= r.total;
    else totals.card_processing += r.total;
  }
  return {
    month: monthName(from),
    service_revenue_microdollars: totals.service_revenue,
    // What tally itself charged on top-ups (T27).
    topup_fees_microdollars: totals.topup_fees,
    // Card costs collected on top-ups, less what the processor charged.
    card_processing_net_microdollars: totals.card_processing,
    // Refunds and disputes that no user's balance covered, and dispute fees.
    payment_losses_microdollars: totals.payment_loss,
    revenue_kept_microdollars: totals.service_revenue + totals.topup_fees + totals.card_processing - totals.payment_loss
  };
}
