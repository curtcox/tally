/**
 * Auto-recharge from a saved card (task B1, T12). A user who saved a card at a top-up may set a
 * rule: when the free balance falls below `below`, charge `amount` of credit (plus the card cost,
 * T3) to that card off-session. The Worker's scheduled run claims due recharges here, charges them
 * through the processor outside any transaction, and books the payment like any other top-up.
 *
 * Limits: at most RECHARGE_DAILY_COUNT attempts per account in any 24 hours, paid or not, one at a
 * time. A refused charge pauses the rule until the user saves it again, so a declined card is not
 * charged again and again. A frozen account (a chargeback, T18) is never charged.
 *
 * These tables are settings and an attempt log, not money: they are not append-only. The money
 * moves only in the `topup` posting the processor's answer books.
 */
import { DAY_MS } from '../config.js';
import { assert } from './errors.js';
import { assertAcct, userAccount } from './accounts.js';
import { MICRO_PER_CENT, assertAmount, assertNonNegative, centsToMicro, floorDiv, topupCharges } from './money.js';
import { lossBudget } from './loss-budget.js';
import { recordTopup } from './payments.js';
import { frozen } from './transfers.js';

export const RECHARGE_WINDOW_MS = DAY_MS;
/** A pending attempt is sent again (same id, so the processor makes one charge) after this long. */
export const RECHARGE_RETRY_MS = 60_000;

/** Saves (or replaces) the processor customer whose card `acct` saved at a top-up. */
export function saveCard(book, { account, customer }) {
  assertAcct(account);
  assert(typeof customer === 'string' && /^[A-Za-z0-9][A-Za-z0-9_:-]{0,254}$/.test(customer), 400, 'invalid_customer', 'A saved card needs its processor customer reference');
  book.ensureAccount(userAccount(account));
  book.exec('INSERT INTO saved_cards (account, customer, saved_at) VALUES (?, ?, ?) ON CONFLICT (account) DO UPDATE SET customer = excluded.customer, saved_at = excluded.saved_at', account, customer, book.now());
  return { card_saved: true };
}

/** The processor customer holding `acct`'s saved card, or null. */
export const savedCustomer = (book, acct) => book.row('SELECT customer FROM saved_cards WHERE account = ?', acct)?.customer ?? null;

/** The saved card row for `acct`, or null. */
export const savedCard = (book, acct) => book.row('SELECT customer, saved_at FROM saved_cards WHERE account = ?', acct);

/** The recharge rule row for `acct`, or null. */
export const rechargeRule = (book, acct) => book.row('SELECT below, amount, status, reason, updated_at FROM recharge_rules WHERE account = ?', acct);

/** All recharge attempts for `acct`, oldest first. */
export const rechargeAttempts = (book, acct) => book.rows('SELECT id, credit, card_cost, topup_fee, status, code, started_at, finished_at FROM recharge_attempts WHERE account = ? ORDER BY started_at, id', acct);

/** Whether any saved card or recharge attempt exists on this book. */
export const hasRechargeState = book => Boolean(
  book.row('SELECT 1 AS found FROM saved_cards LIMIT 1') || book.row('SELECT 1 AS found FROM recharge_attempts LIMIT 1')
);

/**
 * Sets `acct`'s rule. `amount` is whole cents within the deposit limits (`limits`, cents), and
 * within the first-week cap while the account is new, as a top-up would be; `below` is any
 * non-negative µ$ amount. Saving it (again) makes a paused rule active.
 */
export function setRecharge(book, acct, { below_microdollars: below, amount_microdollars: amount }, limits) {
  assertAcct(acct);
  assert(savedCustomer(book, acct), 409, 'no_saved_card', 'Save a card first: tick "save this card" on a top-up');
  assertNonNegative(below, 'below_microdollars');
  assertAmount(amount, 'amount_microdollars');
  const opened = book.account(userAccount(acct))?.created_at ?? book.now();
  const newAccount = book.now() - opened < limits.NEW_ACCOUNT_DAYS * DAY_MS;
  const min = centsToMicro(limits.DEPOSIT_MIN_CENTS);
  const max = centsToMicro(newAccount ? Math.min(limits.DEPOSIT_MAX_CENTS, limits.NEW_ACCOUNT_DEPOSIT_CAP_CENTS) : limits.DEPOSIT_MAX_CENTS);
  assert(amount % MICRO_PER_CENT === 0 && amount >= min && amount <= max, 400, 'invalid_amount', 'amount_microdollars must be whole cents within the deposit limits', { minimum_microdollars: min, maximum_microdollars: max });
  book.exec(`INSERT INTO recharge_rules (account, below, amount, status, reason, updated_at) VALUES (?, ?, ?, 'active', NULL, ?)
    ON CONFLICT (account) DO UPDATE SET below = excluded.below, amount = excluded.amount, status = 'active', reason = NULL, updated_at = excluded.updated_at`, acct, below, amount, book.now());
  return rechargeState(book, acct, limits);
}

/** Turns auto-recharge off and forgets the saved card. Returns the customer, so the Worker can delete it at the processor. */
export function clearRecharge(book, acct) {
  assertAcct(acct);
  const customer = savedCustomer(book, acct);
  book.exec('DELETE FROM recharge_rules WHERE account = ?', acct);
  book.exec('DELETE FROM saved_cards WHERE account = ?', acct);
  return { card_saved: false, forgotten_customer: customer };
}

const attemptsSince = (book, acct, since) => book.row('SELECT COUNT(*) AS n FROM recharge_attempts WHERE account = ? AND started_at > ?', acct, since).n;

/** What the statement shows: the rule, whether a card is saved, and today's attempts. */
export function rechargeState(book, acct, limits) {
  const rule = book.row('SELECT below, amount, status, reason FROM recharge_rules WHERE account = ?', acct);
  const last = book.row('SELECT status, code, started_at FROM recharge_attempts WHERE account = ? ORDER BY started_at DESC LIMIT 1', acct);
  return {
    card_saved: savedCustomer(book, acct) !== null,
    rule: rule ? { below_microdollars: rule.below, amount_microdollars: rule.amount, status: rule.status, paused_reason: rule.reason } : null,
    attempts_today: attemptsSince(book, acct, book.now() - RECHARGE_WINDOW_MS), max_per_day: limits.RECHARGE_DAILY_COUNT,
    last_attempt: last ? { status: last.status, code: last.code, started_at: new Date(last.started_at).toISOString() } : null
  };
}

const charge = (row, customer) => ({ id: row.id, account: row.account, customer, credit_microdollars: row.credit, card_cost_microdollars: row.card_cost, topup_fee_microdollars: row.topup_fee });

function collectPendingRecharges(book, now) {
  const out = [];
  const rows = book.rows("SELECT a.id, a.account, a.credit, a.card_cost, a.topup_fee, a.started_at, c.customer FROM recharge_attempts a LEFT JOIN saved_cards c ON c.account = a.account WHERE a.status = 'pending' ORDER BY a.started_at");
  for (const row of rows) {
    if (!row.customer || now - row.started_at > RECHARGE_WINDOW_MS) {
      finishRecharge(book, { id: row.id, status: 'failed', code: row.customer ? 'abandoned' : 'no_saved_card' });
    } else if (now - row.started_at >= RECHARGE_RETRY_MS) {
      out.push(charge(row, row.customer));
    }
  }
  return out;
}

function startDueRecharges(book, { now, limits, newId, feeRule }) {
  const out = [];
  const rules = book.rows("SELECT r.account, r.below, r.amount, c.customer FROM recharge_rules r JOIN saved_cards c ON c.account = r.account WHERE r.status = 'active' ORDER BY r.account");
  for (const rule of rules) {
    if (book.balance(userAccount(rule.account)) >= rule.below || frozen(book, rule.account) !== null) continue;
    if (book.row("SELECT 1 AS p FROM recharge_attempts WHERE account = ? AND status = 'pending'", rule.account)) continue;
    if (attemptsSince(book, rule.account, now - RECHARGE_WINDOW_MS) >= limits.RECHARGE_DAILY_COUNT) continue;
    const id = newId();
    const cents = topupCharges(floorDiv(rule.amount, MICRO_PER_CENT), feeRule);
    const card = centsToMicro(cents.card); const fee = centsToMicro(cents.fee);
    book.exec("INSERT INTO recharge_attempts (id, account, credit, card_cost, topup_fee, status, code, started_at, finished_at) VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)", id, rule.account, rule.amount, card, fee, now);
    out.push(charge({ id, account: rule.account, credit: rule.amount, card_cost: card, topup_fee: fee }, rule.customer));
  }
  return out;
}

/**
 * The recharges to send now: pending ones not yet answered (sent again with the same id), and a
 * new attempt for every active rule whose account is below its threshold, has a saved card, is
 * not frozen, has nothing pending and is under its daily count. `newId` names new attempts.
 */
export function claimRecharges(book, { limits, newId, feeRule }) {
  const now = book.now();
  const out = collectPendingRecharges(book, now);
  // Past the loss budget (task B11) no new charge starts; the ones above still finish.
  if (lossBudget(book, limits).reached) return { recharges: out };
  out.push(...startDueRecharges(book, { now, limits, newId, feeRule }));
  return { recharges: out };
}

/** The attempt `id`, or null. */
export const rechargeAttempt = (book, id) => book.row('SELECT id, account, credit, card_cost, topup_fee, status FROM recharge_attempts WHERE id = ?', id) ?? null;

/**
 * Records how attempt `id` ended. A failure pauses the account's rule with the processor's code (a
 * declined card, or one that needs the cardholder: `authentication_required`). Only the first
 * answer counts.
 */
export function finishRecharge(book, { id, status, code = null }) {
  assert(status === 'succeeded' || status === 'failed', 400, 'invalid_request', 'status is succeeded or failed');
  const attempt = rechargeAttempt(book, id);
  assert(attempt, 404, 'not_found', 'No such recharge');
  if (attempt.status !== 'pending') return { status: attempt.status, duplicate: true };
  const reason = status === 'failed' ? String(code ?? 'refused').slice(0, 64) : null;
  book.exec('UPDATE recharge_attempts SET status = ?, code = ?, finished_at = ? WHERE id = ?', status, reason, book.now(), id);
  if (status === 'failed') book.exec("UPDATE recharge_rules SET status = 'paused', reason = ?, updated_at = ? WHERE account = ? AND status = 'active'", reason, book.now(), attempt.account);
  return { status, duplicate: false };
}

/**
 * Books a paid auto-recharge attempt as a top-up and marks the attempt succeeded. Allocates what
 * the processor actually received first to credit (at most the attempt's credit), then top-up fee,
 * then card cost.
 */
export function recordRechargePaid(book, principal, { recharge_id, payment_intent, received_microdollars }) {
  const attempt = rechargeAttempt(book, recharge_id);
  assert(attempt, 404, 'not_found', 'No such recharge');
  assertAmount(received_microdollars, 'received_microdollars');
  const credit = Math.min(attempt.credit, received_microdollars);
  const fee = Math.min(attempt.topup_fee, received_microdollars - credit);
  const booked = recordTopup(book, {
    session_id: payment_intent, payment_intent, account: attempt.account,
    credit_microdollars: credit, card_cost_microdollars: received_microdollars - credit - fee, topup_fee_microdollars: fee, memo: 'auto-recharge'
  }, principal);
  finishRecharge(book, { id: attempt.id, status: 'succeeded' });
  return booked;
}
