/**
 * Allowances: holds, leases, withdrawals and auto-allowance rules (docs/PLAN.md §4.4).
 *
 * A hold (`hold:<acct>:<service>`) is money the user has set aside for one service. A lease is
 * the part of the hold the service may spend without asking again. The service's client meters
 * actions locally against `leased` and settles in batches. A settlement can never exceed what is
 * leased, and leased never exceeds the hold, so a service is never owed money.
 *
 * Money leaves a hold in two ways:
 *
 * - A **settlement** moves it to the service's revenue and reduces `leased` by the same amount.
 * - A **withdrawal** or move, which the user asks for. The unleased part (`hold − leased`) moves at
 *   once. The leased part waits until the service acknowledges (it has settled everything it
 *   consumed, so `leased` drops to 0) or until the lease expires plus a grace period. At that
 *   point the lease is revoked and the withdrawal runs. A lease is never extended while a
 *   withdrawal waits, and new leases never cover money a withdrawal is waiting for.
 *
 * Every function here is synchronous and runs inside LedgerDO's transaction.
 */
import { LedgerError, assert } from './errors.js';
import { holdAccount, userAccount, assertServiceId, assertAcct } from './accounts.js';
import { assertAmount, assertNonNegative, sum } from './money.js';
import { getService } from './services.js';
import { settledFrom, spendOnly } from './spend-only.js';

const AUTO = Object.freeze({ type: 'system', id: 'auto' });

/** Start of the UTC month containing `ms`. */
export function monthStart(ms) {
  const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function activeService(book, service) {
  const row = getService(book, assertServiceId(service));
  assert(row?.status === 'active', 404, 'unknown_service', `${service} is not a service on this ledger`);
  return row;
}

/** The lease row (or an empty one) for (acct, service). */
export function getLease(book, acct, service) {
  return book.row('SELECT leased, expires_at FROM leases WHERE account = ? AND service = ?', acct, service) ?? { leased: 0, expires_at: 0 };
}

function setLease(book, acct, service, leased, expires_at) {
  book.exec(
    'INSERT INTO leases (account, service, leased, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (account, service) DO UPDATE SET leased = excluded.leased, expires_at = excluded.expires_at',
    acct, service, leased, expires_at
  );
}

function pendingWithdrawals(book, acct, service) {
  return book.rows("SELECT id, target, remaining, requested_at, due_at FROM withdrawals WHERE status = 'pending' AND account = ? AND service = ? ORDER BY requested_at, id", acct, service);
}

/** The allowance rule for (acct, service), or null. */
export function getRule(book, acct, service) {
  return book.row('SELECT refill_to, when_below, max_per_month, updated_at FROM allowance_rules WHERE account = ? AND service = ?', acct, service);
}

/**
 * A hold's state as both the user and the service see it: the hold balance, the outstanding lease
 * and its expiry, money waiting to be withdrawn, and the auto rule.
 */
export function holdState(book, acct, service) {
  const hold = book.balance(holdAccount(acct, service));
  const lease = getLease(book, acct, service);
  const pending = sum(pendingWithdrawals(book, acct, service).map(w => w.remaining));
  const locked = spendOnly(book, acct, service);
  return {
    service, held_microdollars: hold, leased_microdollars: lease.leased,
    lease_expires_at: lease.expires_at || null, withdrawal_pending: pending > 0,
    pending_withdrawal_microdollars: pending, rule: getRule(book, acct, service),
    ...(locked > 0 ? { spend_only_microdollars: locked } : {})
  };
}

/** Moves `amount` from the user's balance into their hold for `service` (user or operator). */
export function allocate(book, principal, acct, service, amount) {
  activeService(book, service); assertAmount(amount);
  book.ensureAccount(userAccount(acct)); book.ensureAccount(holdAccount(acct, service));
  const posted = book.post({ kind: 'allocate', principal, legs: [{ account: userAccount(acct), amount: -amount }, { account: holdAccount(acct, service), amount }] });
  return { txn_id: posted.txn_id, ...holdState(book, acct, service) };
}

/**
 * Sets (or with `refill_to: 0` removes) the auto-allowance rule for (acct, service). When the
 * service asks for a lease and the hold's free part is below `when_below` (or below what the
 * service asks for), the ledger tops the hold up to `refill_to` from the user's balance, at most
 * `max_per_month` per UTC month. A service never moves the user's balance into a hold any other
 * way; it can only pay a hold of its own from its own revenue (`service_credit` into the allowance).
 */
export function setRule(book, acct, service, { refill_to, when_below, max_per_month }) {
  activeService(book, service); assertAcct(acct);
  assertNonNegative(refill_to, 'refill_to');
  if (refill_to === 0) {
    book.exec('DELETE FROM allowance_rules WHERE account = ? AND service = ?', acct, service);
    return null;
  }
  assertNonNegative(when_below, 'when_below'); assertAmount(max_per_month, 'max_per_month');
  assert(when_below <= refill_to, 400, 'invalid_rule', 'when_below cannot exceed refill_to');
  book.exec(
    'INSERT INTO allowance_rules (account, service, refill_to, when_below, max_per_month, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (account, service) DO UPDATE SET refill_to = excluded.refill_to, when_below = excluded.when_below, max_per_month = excluded.max_per_month, updated_at = excluded.updated_at',
    acct, service, refill_to, when_below, max_per_month, book.now()
  );
  return getRule(book, acct, service);
}

/** Money the auto rule moved into this hold this UTC month. */
export function autoAllocatedThisMonth(book, acct, service) {
  return book.row(
    "SELECT COALESCE(SUM(e.amount), 0) AS total FROM entries e JOIN txns t ON t.seq = e.seq WHERE e.account_id = ? AND t.kind = 'allocate' AND t.principal = 'system:auto' AND t.created_at >= ?",
    holdAccount(acct, service), monthStart(book.now())
  ).total;
}

/** Applies the auto rule if the hold's free part is short of `need`. Returns the amount moved. */
function autoRefill(book, acct, service, need) {
  const rule = getRule(book, acct, service);
  if (!rule) return 0;
  const free = book.balance(holdAccount(acct, service)) - sum(pendingWithdrawals(book, acct, service).map(w => w.remaining));
  if (free >= Math.max(rule.when_below, need)) return 0;
  book.ensureAccount(userAccount(acct));
  const room = rule.max_per_month - autoAllocatedThisMonth(book, acct, service);
  const amount = Math.min(rule.refill_to - free, book.balance(userAccount(acct)), room);
  if (amount <= 0) return 0;
  book.post({ kind: 'allocate', principal: AUTO, memo: `auto-allowance for ${service}`, legs: [{ account: userAccount(acct), amount: -amount }, { account: holdAccount(acct, service), amount }] });
  return amount;
}

function postWithdrawalMove(book, acct, hold, withdrawal, amount) {
  const toHold = withdrawal.target !== 'user';
  if (toHold) book.ensureAccount(withdrawal.target);
  book.post({
    kind: toHold ? 'hold_move' : 'withdraw', principal: AUTO, memo: `withdrawal ${withdrawal.id}`, meta: { withdrawal: withdrawal.id },
    legs: [{ account: hold, amount: -amount }, { account: toHold ? withdrawal.target : userAccount(acct), amount }]
  });
}

function applyWithdrawal(book, acct, service, hold, locked, w) {
  const free = book.balance(hold) - Math.max(getLease(book, acct, service).leased, locked);
  const amount = Math.min(w.remaining, Math.max(free, 0));
  if (amount > 0) postWithdrawalMove(book, acct, hold, w, amount);
  // Whatever the hold cannot cover any more (it was settled away) is dropped, not owed.
  const remaining = book.balance(hold) <= locked ? 0 : w.remaining - amount;
  book.exec('UPDATE withdrawals SET remaining = ?, status = ? WHERE id = ?', remaining, remaining === 0 ? 'done' : 'pending', w.id);
  return amount;
}

/**
 * Runs the pending withdrawals of (acct, service) as far as the hold's unleased part allows. With
 * `revoke`, the lease is first set to 0: the service acknowledged, or its lease expired more than
 * the grace period ago. Spend-only credit never moves. Returns the amount moved.
 */
function runWithdrawals(book, acct, service, { revoke = false } = {}) {
  const pending = pendingWithdrawals(book, acct, service);
  if (!pending.length) return 0;
  const lease = getLease(book, acct, service);
  if (revoke && lease.leased > 0) setLease(book, acct, service, 0, lease.expires_at);
  const hold = holdAccount(acct, service);
  const locked = spendOnly(book, acct, service);
  let moved = 0;
  for (const w of pending) moved += applyWithdrawal(book, acct, service, hold, locked, w);
  return moved;
}

/**
 * Runs every withdrawal whose lease has expired past its grace period (LedgerDO's alarm, and every
 * touch of the hold). Returns the earliest due time still pending, or null.
 */
export function processDueWithdrawals(book, { account, service } = {}) {
  const now = book.now();
  const due = book.rows(
    `SELECT DISTINCT account, service FROM withdrawals WHERE status = 'pending' AND due_at <= ?${account ? ' AND account = ? AND service = ?' : ''}`,
    now, ...(account ? [account, service] : [])
  );
  for (const row of due) runWithdrawals(book, row.account, row.service, { revoke: true });
  return book.row("SELECT MIN(due_at) AS next FROM withdrawals WHERE status = 'pending'").next ?? null;
}

/**
 * The user asks to move `amount` out of their hold for `service`, either back to their balance
 * (`to: 'balance'`) or into another of their holds (`to: <service>`). The unleased part moves now
 * and the rest waits (see the file comment). Returns what moved and what is pending.
 */
export function requestWithdrawal(book, principal, acct, service, amount, to = 'balance') {
  activeService(book, service); assertAmount(amount);
  assert(principal.type !== 'user' || principal.id === acct, 403, 'not_your_account', 'You can only withdraw from your own allowances');
  const target = to === 'balance' ? 'user' : holdAccount(acct, activeService(book, to).id);
  assert(target !== holdAccount(acct, service), 400, 'invalid_target', 'Cannot move a hold into itself');
  const hold = book.balance(holdAccount(acct, service));
  const alreadyPending = sum(pendingWithdrawals(book, acct, service).map(w => w.remaining));
  const locked = spendOnly(book, acct, service); const available = Math.max(hold - alreadyPending - locked, 0);
  assert(amount <= available, 402, 'insufficient_funds', locked > 0 ? `The hold does not have that much left to withdraw; part of it is credit that can only be spent at ${service}` : 'The hold does not have that much left to withdraw', {
    required_microdollars: amount, available_microdollars: available, ...(locked > 0 ? { spend_only_microdollars: locked } : {})
  });
  const settings = getService(book, service); const lease = getLease(book, acct, service);
  const id = `wd_${book.row('SELECT COUNT(*) + 1 AS n FROM withdrawals').n}`;
  const due_at = Math.max(lease.expires_at, book.now()) + settings.withdrawal_grace_ms;
  book.exec("INSERT INTO withdrawals (id, account, service, target, remaining, requested_at, due_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')",
    id, acct, service, target, amount, book.now(), due_at);
  const before = book.balance(holdAccount(acct, service));
  runWithdrawals(book, acct, service);
  const moved = before - book.balance(holdAccount(acct, service));
  const state = holdState(book, acct, service);
  return { withdrawal_id: id, moved_microdollars: moved, pending_microdollars: amount - moved, due_at: amount > moved ? due_at : null, ...state };
}

/**
 * Grants or extends the service's lease. The new lease is the larger of the outstanding lease and
 * `want`, capped by the hold less any money waiting to be withdrawn. The expiry is extended only
 * while no withdrawal waits.
 */
function grant(book, settings, acct, service, want) {
  if (want > 0) autoRefill(book, acct, service, want);
  const hold = book.balance(holdAccount(acct, service));
  const pending = sum(pendingWithdrawals(book, acct, service).map(w => w.remaining));
  const lease = getLease(book, acct, service);
  const leased = Math.min(Math.max(lease.leased, Math.min(want, Math.max(hold - pending, 0))), hold);
  const expires_at = pending > 0 && lease.expires_at ? lease.expires_at : book.now() + settings.lease_ttl_ms;
  setLease(book, acct, service, leased, expires_at);
}

function serviceView(book, settings, acct) {
  const state = holdState(book, acct, settings.id);
  return {
    account: acct, held_microdollars: state.held_microdollars, leased_microdollars: state.leased_microdollars,
    lease_expires_at: state.lease_expires_at, withdrawal_pending: state.withdrawal_pending,
    policy: { settle_count: settings.settle_count, settle_amount_microdollars: settings.settle_amount, settle_max_age_ms: settings.settle_max_age_ms }
  };
}

/**
 * A service syncs one user's lease: due withdrawals run, the auto rule may refill the hold, and
 * the lease is granted or extended up to `want`.
 * @param {import('./book.js').Book} book
 * @param {{ id: string }} principalService the authenticated service row
 */
export function lease(book, principalService, acct, want) {
  const settings = activeService(book, principalService.id); assertAcct(acct); assertNonNegative(want, 'want_microdollars');
  book.ensureAccount(holdAccount(acct, settings.id));
  processDueWithdrawals(book, { account: acct, service: settings.id });
  runWithdrawals(book, acct, settings.id);
  grant(book, settings, acct, settings.id, want);
  return serviceView(book, settings, acct);
}

/**
 * Settles one user's consumption for the authenticated service. It accepts at most what is leased
 * (and so at most what is held). With `ack_withdrawal`, the client declares it has settled
 * everything it consumed, so the lease drops to 0 and waiting withdrawals run before a new lease
 * is granted. Returns the accepted amount and the user's new lease.
 */
export function settle(book, principalService, { account, amount_microdollars, lease_want_microdollars = 0, ack_withdrawal = false }) {
  const settings = activeService(book, principalService.id); assertAcct(account);
  assertNonNegative(amount_microdollars, 'amount_microdollars'); assertNonNegative(lease_want_microdollars, 'lease_want_microdollars');
  const service = settings.id; const hold = holdAccount(account, service);
  book.ensureAccount(hold);
  const lease = getLease(book, account, service);
  const accepted = Math.min(amount_microdollars, lease.leased, book.balance(hold));
  let txn_id = null;
  if (accepted > 0) {
    txn_id = book.post({ kind: 'settle', principal: { type: 'service', id: service }, legs: [{ account: hold, amount: -accepted }, { account: `revenue:${service}`, amount: accepted }] }).txn_id;
    settledFrom(book, account, service, accepted);
    setLease(book, account, service, lease.leased - accepted, lease.expires_at);
  }
  if (ack_withdrawal) runWithdrawals(book, account, service, { revoke: true });
  processDueWithdrawals(book, { account, service });
  runWithdrawals(book, account, service);
  grant(book, settings, account, service, lease_want_microdollars);
  return { txn_id, accepted_microdollars: accepted, rejected_microdollars: amount_microdollars - accepted, ...serviceView(book, settings, account) };
}

/**
 * Settles a batch of users for one service. Each item runs in its own transaction keyed by its
 * `settlement_id`, so one refused item never undoes another, and a retried batch posts nothing
 * twice.
 */
export function settleBatch(book, principal, items) {
  assert(Array.isArray(items) && items.length >= 1 && items.length <= 500, 400, 'invalid_batch', 'items must hold 1–500 settlements');
  return {
    results: items.map(item => {
      try {
        assert(typeof item?.settlement_id === 'string', 400, 'idempotency_key_required', 'Every settlement needs a settlement_id');
        return book.storageTransaction(() => book.idempotent(principal, `settle:${item.settlement_id}`, JSON.stringify(item), () => settle(book, { id: principal.id }, item)));
      } catch (error) {
        if (!(error instanceof LedgerError)) throw error;
        return { settlement_id: item?.settlement_id ?? null, account: item?.account ?? null, ...error.toJSON(), status: error.status };
      }
    })
  };
}

/** Earliest `due_at` among pending withdrawals, or null if none is scheduled. */
export function nextWithdrawalDue(book) {
  return book.row("SELECT MIN(due_at) AS next FROM withdrawals WHERE status = 'pending'")?.next ?? null;
}

/** All withdrawals for `acct`, oldest first, for the user export. */
export function withdrawalsOf(book, acct) {
  return book.rows('SELECT id, service, target, remaining, requested_at, due_at, status FROM withdrawals WHERE account = ? ORDER BY requested_at, id', acct);
}

/** Problems for `checkBooks`: no lease may exceed its hold balance. */
export function leaseProblems(book) {
  return book.rows(
    "SELECT l.account, l.service, l.leased, COALESCE((SELECT balance_after FROM entries e WHERE e.account_id = 'hold:' || l.account || ':' || l.service ORDER BY seq DESC LIMIT 1), 0) AS held FROM leases l WHERE l.leased > 0"
  ).filter(l => l.leased > l.held).map(l => `lease ${l.account}/${l.service} ${l.leased} exceeds hold ${l.held}`);
}
