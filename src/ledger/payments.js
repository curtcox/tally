/**
 * Payment bookkeeping (docs/PLAN.md §4.5): what tally posts when the processor reports a payment, a fee,
 * a refund or a dispute. The provider calls are behind src/payments/provider.js and run in
 * the Worker. These functions only post, synchronously, inside LedgerDO's transaction.
 *
 * Refunds go only to the original payment, at most its unrefunded credit and at most the user's
 * free balance (T6). Opening balances have no payment, so they are never refundable (T16).
 */
import { assert } from './errors.js';
import { assertAcct, CLEARING, FEES, PAYMENT_PRINCIPAL, TOPUP_FEES, userAccount } from './accounts.js';
import { assertAmount, assertNonNegative } from './money.js';
import { setFrozen } from './transfers.js';
import { allocate } from './allowances.js';
import { isActiveService } from './services.js';

const AUTO = Object.freeze({ type: 'system', id: 'auto' });

/** The payment row with its unrefunded credit, or null. */
export function payment(book, id) {
  const row = book.row('SELECT id, owner, payment_intent, credit, card_cost, topup_fee, created_at FROM payments WHERE id = ?', id);
  return row ? { ...row, refunded: refundedOn(book, id) } : null;
}

/** Credit refunded against payment `id`, not counting refunds that were reversed. */
function refundedOn(book, id) {
  return book.row(
    'SELECT COALESCE(SUM(r.amount), 0) AS total FROM refunds r JOIN txns t ON t.seq = r.txn_seq WHERE r.payment_id = ? AND NOT EXISTS (SELECT 1 FROM txns x WHERE x.reverses = t.id)', id
  ).total;
}

/** A user's payments, newest first, each with what is left to refund. */
export function payments(book, acct) {
  return book.rows('SELECT id, payment_intent, credit, card_cost, topup_fee, created_at FROM payments WHERE owner = ? ORDER BY created_at DESC', acct)
    .map(p => ({ ...p, refundable: Math.max(p.credit - refundedOn(book, p.id), 0) }));
}

/** Whether any payment has been recorded on this book. */
export const hasPayments = book => Boolean(book.row('SELECT 1 AS found FROM payments LIMIT 1'));

/** A user's refunds, oldest first, for the user export. */
export function refundsOf(book, acct) {
  return book.rows(
    `SELECT r.id, r.payment_id, r.amount, r.stripe_refund_id, r.created_at, t.id AS txn_id,
            EXISTS (SELECT 1 FROM txns x WHERE x.reverses = t.id) AS reversed
       FROM refunds r JOIN txns t ON t.seq = r.txn_seq WHERE r.owner = ? ORDER BY r.txn_seq`, acct
  );
}

/** What could be refunded to `acct`'s cards now: unrefunded credit, capped by the free balance. */
export function refundable(book, acct) {
  const total = payments(book, acct).reduce((n, p) => n + p.refundable, 0);
  return Math.max(Math.min(total, book.balance(userAccount(acct))), 0);
}

function assertPaymentId(sessionId) {
  assert(typeof sessionId === 'string' && sessionId.length > 0 && sessionId.length <= 255, 400, 'invalid_payment', 'A top-up needs its payment id');
}

function topupMemo(startedBy, stated) {
  // A top-up an agent browser started says so in the history (task B7).
  if (typeof startedBy === 'string' && startedBy.length > 0) return `started by ${startedBy.slice(0, 80)}`;
  return stated ?? undefined;
}

/**
 * Books a paid Checkout Session: credit to the user, the card cost (paid on top) to fees, tally's
 * top-up fee (T27) to its revenue, and the gross to clearing. It is idempotent on the session id: a repeat returns `duplicate: true`.
 * `principal` is Stripe's verified webhook, or `system:local` for the local dev route.
 */
export function recordTopup(book, { session_id, payment_intent = null, account, credit_microdollars, card_cost_microdollars, topup_fee_microdollars = 0, allocate_service, started_by = null, memo: stated = null }, principal = PAYMENT_PRINCIPAL) {
  assertAcct(account); assertAmount(credit_microdollars, 'credit_microdollars'); assertNonNegative(card_cost_microdollars, 'card_cost_microdollars');
  assertNonNegative(topup_fee_microdollars, 'topup_fee_microdollars');
  assertPaymentId(session_id);
  const existing = book.row('SELECT txn_seq FROM payments WHERE id = ?', session_id);
  if (existing) return { duplicate: true, txn_id: `txn_${existing.txn_seq}` };
  book.ensureAccount(userAccount(account));
  const memo = topupMemo(started_by, stated);
  const posted = book.post({ kind: 'topup', principal, memo, meta: { payment: session_id }, legs: [
    { account: CLEARING, amount: -(credit_microdollars + card_cost_microdollars + topup_fee_microdollars) },
    { account: userAccount(account), amount: credit_microdollars },
    { account: FEES, amount: card_cost_microdollars },
    { account: TOPUP_FEES, amount: topup_fee_microdollars }
  ] });
  book.exec('INSERT INTO payments (id, owner, payment_intent, credit, card_cost, topup_fee, txn_seq, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    session_id, account, payment_intent, credit_microdollars, card_cost_microdollars, topup_fee_microdollars, posted.seq, book.now());
  // A paid sign-up (T14): the whole credit becomes the new account's allowance for the service
  // that opened it, as an automatic allowance in the same transaction. A service that has since
  // been paused leaves it in the balance instead of failing the webhook.
  if (allocate_service && isActiveService(book, allocate_service)) {
    allocate(book, AUTO, account, allocate_service, credit_microdollars);
  }
  return { duplicate: false, txn_id: posted.txn_id, balance_microdollars: book.balance(userAccount(account)) };
}

/** Books Stripe's actual processing fee for a balance transaction, once per `fee_id`. */
export function recordProcessorFee(book, { fee_id, fee_microdollars }, principal = PAYMENT_PRINCIPAL) {
  assertAmount(fee_microdollars, 'fee_microdollars');
  return book.idempotent(principal, `fee:${fee_id}`, `fee:${fee_microdollars}`, () => {
    const posted = book.post({ kind: 'processor_fee', principal, meta: { fee: fee_id },
      legs: [{ account: FEES, amount: -fee_microdollars }, { account: CLEARING, amount: fee_microdollars }] });
    return { txn_id: posted.txn_id };
  });
}

/**
 * Books a refund that tally starts (operator, T6): from the user's free balance back to clearing,
 * against one payment. The Worker then asks Stripe to refund it, using `refund_id` as Stripe's
 * idempotency key, and reverses this posting if Stripe definitively refuses.
 */
export function createRefund(book, principal, { refund_id, payment_id, amount_microdollars }) {
  assertAmount(amount_microdollars);
  const paid = payment(book, payment_id);
  assert(paid, 404, 'unknown_payment', 'No such payment');
  assert(amount_microdollars <= paid.credit - paid.refunded, 400, 'exceeds_payment', 'A refund cannot exceed the payment\'s unrefunded credit', { refundable_microdollars: paid.credit - paid.refunded });
  assert(!book.row('SELECT 1 AS x FROM refunds WHERE id = ?', refund_id), 409, 'duplicate_refund', 'Refund id already used');
  const posted = book.post({ kind: 'refund', principal, meta: { payment: payment_id, refund: refund_id },
    legs: [{ account: userAccount(paid.owner), amount: -amount_microdollars }, { account: CLEARING, amount: amount_microdollars }] });
  book.exec('INSERT INTO refunds (id, payment_id, owner, amount, stripe_refund_id, txn_seq, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?)',
    refund_id, payment_id, paid.owner, amount_microdollars, posted.seq, book.now());
  return { refund_id, txn_id: posted.txn_id, payment_intent: paid.payment_intent, account: paid.owner, balance_microdollars: book.balance(userAccount(paid.owner)) };
}

/**
 * Books a refund made outside tally (Stripe's dashboard), from `charge.refunded`. Once per
 * Stripe refund id. It takes what it can from the user's balance and books the rest as a loss.
 */
export function recordExternalRefund(book, { stripe_refund_id, payment_intent, amount_microdollars }) {
  assertAmount(amount_microdollars);
  const paid = book.row('SELECT id, owner FROM payments WHERE payment_intent = ?', payment_intent);
  assert(paid, 503, 'payment_pending', 'The payment webhook has not been booked yet');
  if (book.row('SELECT 1 AS x FROM refunds WHERE stripe_refund_id = ?', stripe_refund_id)) return { duplicate: true };
  const recovered = Math.min(amount_microdollars, Math.max(book.balance(userAccount(paid.owner)), 0));
  const posted = book.post({ kind: 'refund', principal: PAYMENT_PRINCIPAL, meta: { payment: paid.id, stripe_refund: stripe_refund_id, loss: amount_microdollars - recovered }, legs: [
    { account: userAccount(paid.owner), amount: -recovered }, { account: FEES, amount: -(amount_microdollars - recovered) }, { account: CLEARING, amount: amount_microdollars }
  ] });
  book.exec('INSERT INTO refunds (id, payment_id, owner, amount, stripe_refund_id, txn_seq, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    `rf_${stripe_refund_id}`, paid.id, paid.owner, amount_microdollars, stripe_refund_id, posted.seq, book.now());
  return { txn_id: posted.txn_id, recovered_microdollars: recovered, loss_microdollars: amount_microdollars - recovered };
}

/**
 * A refund Stripe failed or cancelled after it was booked (task B3, T25): `refund.failed`, or
 * `refund.updated` with status `failed` or `canceled`. tally books its own refunds when it makes
 * them and dashboard refunds once they succeed, so either may be booked and then fail. The booking
 * is reversed once, which puts the money back in the user's balance (and takes back any loss
 * booked for it). A refund tally never booked is ignored.
 */
export function recordFailedRefund(book, { tally_refund_id = null, stripe_refund_id = null, status = 'failed' }) {
  const row = tally_refund_id
    ? book.row('SELECT id, owner, txn_seq FROM refunds WHERE id = ?', String(tally_refund_id))
    : stripe_refund_id ? book.row('SELECT id, owner, txn_seq FROM refunds WHERE stripe_refund_id = ?', String(stripe_refund_id)) : null;
  if (!row) return { ignored: 'unknown_refund' };
  const original = book.row('SELECT id FROM txns WHERE seq = ?', row.txn_seq).id;
  const done = book.row('SELECT id FROM txns WHERE reverses = ?', original);
  if (done) return { duplicate: true, refund_id: row.id, txn_id: done.id };
  const reversed = book.reverse(original, PAYMENT_PRINCIPAL, `Payment processor ${status === 'canceled' ? 'cancelled' : 'failed'} refund ${row.id}; the money is back in the balance`);
  return { refund_id: row.id, reverses: original, txn_id: reversed.txn_id, balance_microdollars: book.balance(userAccount(row.owner)) };
}

/**
 * Books a chargeback (`charge.dispute.created`, T18), once per dispute id. Stripe takes the disputed
 * amount plus its fee. The user's free balance covers what it can, the rest is a loss, and the
 * account is frozen for transfers until the operator unfreezes it.
 */
export function recordDispute(book, { dispute_id, payment_intent, amount_microdollars, fee_microdollars }) {
  assertAmount(amount_microdollars); assertNonNegative(fee_microdollars, 'fee_microdollars');
  return book.idempotent(PAYMENT_PRINCIPAL, `dispute:${dispute_id}`, `dispute:${amount_microdollars}:${fee_microdollars}`, () => {
    const paid = book.row('SELECT id, owner FROM payments WHERE payment_intent = ?', payment_intent);
    assert(paid, 503, 'payment_pending', 'The payment webhook has not been booked yet');
    const recovered = Math.min(amount_microdollars, Math.max(book.balance(userAccount(paid.owner)), 0));
    const loss = amount_microdollars - recovered + fee_microdollars;
    const posted = book.post({ kind: 'dispute', principal: PAYMENT_PRINCIPAL, meta: { payment: paid.id, dispute: dispute_id, loss }, legs: [
      { account: userAccount(paid.owner), amount: -recovered }, { account: FEES, amount: -loss }, { account: CLEARING, amount: amount_microdollars + fee_microdollars }
    ] });
    setFrozen(book, paid.owner, true, `dispute ${dispute_id}`);
    return { txn_id: posted.txn_id, account: paid.owner, recovered_microdollars: recovered, loss_microdollars: loss };
  });
}
