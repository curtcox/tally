/**
 * Top-ups an agent browser starts (task B7): at most AGENT_TOPUP_DAILY_MICRODOLLARS of credit in
 * any 24 hours per account. A started top-up counts whether or not it is paid, as on DBA, so an
 * agent cannot open checkout after checkout. Each is keyed by the request's Idempotency-Key, so a
 * retry counts once. These rows are a limit, not money: they are not append-only, and nothing in
 * the book depends on them.
 */
import { DAY_MS } from '../config.js';
import { assert } from './errors.js';
import { assertAcct } from './accounts.js';
import { assertAmount } from './money.js';

export const AGENT_TOPUP_WINDOW_MS = DAY_MS;

/** Credit agent browsers started for `acct` in the window ending `now`, in µ$. */
export function agentTopupsUsed(book, acct, now = book.now()) {
  return book.row('SELECT COALESCE(SUM(credit), 0) AS used FROM agent_topups WHERE account = ? AND started_at > ?', acct, now - AGENT_TOPUP_WINDOW_MS).used;
}

/** The window's agent top-ups, newest first, for the statement. */
export function recentAgentTopups(book, acct, now = book.now()) {
  return book.rows('SELECT credit, agent, started_at FROM agent_topups WHERE account = ? AND started_at > ? ORDER BY started_at DESC', acct, now - AGENT_TOPUP_WINDOW_MS)
    .map(r => ({ credit_microdollars: r.credit, agent: r.agent, started_at: new Date(r.started_at).toISOString() }));
}

/** All agent-started top-ups for `acct`, oldest first, for the user export. */
export function allAgentTopups(book, acct) {
  return book.rows('SELECT credit, agent, started_at FROM agent_topups WHERE account = ? ORDER BY started_at, key', acct);
}

/**
 * Counts a top-up an agent is starting, or refuses it (403 `agent_topup_cap`). A key seen before
 * is a retry: it is allowed again without counting twice.
 */
export function startAgentTopup(book, { account, key, credit_microdollars: credit, agent, cap }) {
  assertAcct(account); assertAmount(credit);
  assert(typeof key === 'string' && key.length > 0, 400, 'idempotency_key_required', 'An agent top-up needs its Idempotency-Key');
  const now = book.now();
  if (book.row('SELECT 1 AS seen FROM agent_topups WHERE account = ? AND key = ?', account, key)) return { used_microdollars: agentTopupsUsed(book, account, now), cap_microdollars: cap };
  const used = agentTopupsUsed(book, account, now);
  assert(used + credit <= cap, 403, 'agent_topup_cap',
    'Top-ups started by an agent browser have reached their daily cap; add the rest yourself', { used_microdollars: used, cap_microdollars: cap });
  book.exec('INSERT INTO agent_topups (account, key, credit, agent, started_at) VALUES (?, ?, ?, ?, ?)', account, key, credit, agent, now);
  return { used_microdollars: used + credit, cap_microdollars: cap };
}
