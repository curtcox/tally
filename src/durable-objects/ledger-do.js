/**
 * LedgerDO: the one Durable Object that owns the whole book (docs/DECISIONS.md T1).
 *
 * The Worker calls it with `POST {op, args}` (src/ledger-client.js), as the siblings call their
 * own objects. Each operation runs synchronously inside one `transactionSync`: the posting, its
 * idempotency record and any state change land together or not at all. The object runs one
 * request at a time and no operation awaits inside its transaction, so operations are
 * serialisable.
 *
 * Callers are already authenticated by the Worker. `args.principal` is the authenticated
 * principal, and the posting rules (src/ledger/rules.js) check it again.
 */
import { Book } from '../ledger/book.js';
import { isPaymentPrincipal } from '../ledger/rules.js';
import { bindPaymentProvider } from '../ledger/payment-provider.js';
import { LedgerError, assert } from '../ledger/errors.js';
import { registerService, serviceByKeyHash, listServices, getService } from '../ledger/services.js';
import { allocate, lease, processDueWithdrawals, requestWithdrawal, setRule, settle } from '../ledger/allowances.js';
import { addSpendOnly, beforeReversal, returnedTo } from '../ledger/spend-only.js';
import { transfer, setFrozen } from '../ledger/transfers.js';
import { createRefund, recordDispute, recordExternalRefund, recordFailedRefund, recordProcessorFee, recordTopup } from '../ledger/payments.js';
import { monthlyBooks } from '../ledger/books.js';
import { checkBooks, serviceAccountView, statement, trialBalance } from '../ledger/queries.js';
import { PAYMENT_PRINCIPAL, assertAcct, assertServiceId, holdAccount, openingAccount, userAccount, revenueAccount } from '../ledger/accounts.js';
import { assertAmount } from '../ledger/money.js';
import { limits } from '../config.js';
import { topupFeeRule } from '../prices.js';
import { assertWithinBudget, lossBudget } from '../ledger/loss-budget.js';
import { startAgentTopup } from '../ledger/agent-topups.js';
import { exportBook } from '../ledger/export.js';
import { exportAccount } from '../ledger/user-export.js';
import { accountSummary } from '../ledger/summary.js';
import { archivePage, listArchives, nextArchive, recordArchive } from '../ledger/archive.js';
import { claimRecharges, clearRecharge, finishRecharge, rechargeAttempt, saveCard, savedCustomer, setRecharge } from '../ledger/recharge.js';
import { completeCheckout, prepareCheckout } from '../ledger/checkouts.js';

/**
 * Every LedgerDO operation declares one of these access policies, checked once in `LedgerDO.call`
 * before idempotency or handler execution (just as `API_ROUTES` declares HTTP access).
 */
export const OP_ACCESS = Object.freeze({
  PUBLIC: Object.freeze({ allow: () => true, message: 'Forbidden' }),
  INTERNAL: Object.freeze({ allow: () => true, message: 'Forbidden' }),
  USER: Object.freeze({ allow: p => p?.type === 'user', message: 'Only user principals may do this' }),
  SERVICE: Object.freeze({ allow: p => p?.type === 'service', message: 'Only service principals may do this' }),
  OPERATOR: Object.freeze({ allow: p => p?.type === 'operator', message: 'Only operator principals may do this' }),
  PAYMENT_ADAPTER: Object.freeze({ allow: p => p?.type === 'system' && p.id === PAYMENT_PRINCIPAL.id, message: 'Only the payment adapter binds its provider' }),
  PROCESSOR: Object.freeze({ allow: p => isPaymentPrincipal(p), message: 'Only the payment processor may do this' }),
  PROCESSOR_OR_OPERATOR: Object.freeze({ allow: p => isPaymentPrincipal(p) || p?.type === 'operator', message: 'Only the payment processor or operator may do this' }),
  RECHARGE: Object.freeze({ allow: p => p?.type === 'system' && p.id === 'recharge', message: 'Only recharge may do this' }),
  PROCESSOR_OR_RECHARGE: Object.freeze({ allow: p => isPaymentPrincipal(p) || (p?.type === 'system' && p.id === 'recharge'), message: 'Only recharge or the payment processor may do this' }),
  ARCHIVE: Object.freeze({ allow: p => p?.type === 'system' && p.id === 'archive', message: 'Only the archive job may do this' }),
  OPERATOR_OR_ARCHIVE: Object.freeze({ allow: p => p?.type === 'operator' || (p?.type === 'system' && p.id === 'archive'), message: 'Only the operator or archive job may do this' })
});

const { PUBLIC, INTERNAL, USER, SERVICE, OPERATOR, PAYMENT_ADAPTER, PROCESSOR, PROCESSOR_OR_OPERATOR, RECHARGE, PROCESSOR_OR_RECHARGE, ARCHIVE, OPERATOR_OR_ARCHIVE } = OP_ACCESS;

/**
 * Every operation LedgerDO accepts: `{ access, idempotent, handler }` (plus `ownTransactions` when
 * the handler manages per-item transactions). Writes with `idempotent: true` are wrapped in
 * `book.idempotent` keyed by `(principal, idempotency_key, request_hash)`.
 */
export const OPS = Object.freeze({
  bind_payment_provider: { access: PAYMENT_ADAPTER, idempotent: false, handler: (book, a) => bindPaymentProvider(book, a) },

  // Users
  statement: { access: USER, idempotent: false, handler: (book, a, env) => { book.ensureAccount(userAccount(a.principal.id)); return statement(book, a.principal.id, { cursor: a.cursor ?? null, limit: a.limit, limits: limits(env) }); } },
  // Everything tally holds for the user (task B9).
  export_account: { access: USER, idempotent: false, handler: (book, a) => { book.ensureAccount(userAccount(a.principal.id)); return exportAccount(book, a.principal.id, { cursor: a.cursor ?? null, limit: a.limit }); } },
  // When the account opened: the first week's deposit cap (PLAN §4.5) counts from here.
  topup_context: { access: USER, idempotent: false, handler: (book, a, env) => { assertWithinBudget(book, limits(env)); return { account_created_at: book.ensureAccount(userAccount(a.principal.id)).created_at, saved_customer: savedCustomer(book, a.principal.id) }; } },
  prepare_checkout: { access: USER, idempotent: false, handler: (book, a, env) => prepareCheckout(book, a, limits(env)) },
  complete_checkout: { access: USER, idempotent: false, handler: (book, a) => completeCheckout(book, a) },
  // Auto-recharge (task B1). Clearing returns the forgotten customer for the Worker to delete.
  set_recharge: { access: USER, idempotent: true, handler: (book, a, env) => setRecharge(book, a.principal.id, a, limits(env)) },
  clear_recharge: { access: USER, idempotent: true, handler: (book, a) => clearRecharge(book, a.principal.id) },
  summary: { access: USER, idempotent: false, handler: (book, a) => { book.ensureAccount(userAccount(a.principal.id)); return accountSummary(book, a.principal.id, { site: a.site, origin: a.origin }); } },
  agent_topup: { access: USER, idempotent: false, handler: (book, a, env) => startAgentTopup(book, { account: a.principal.id, key: a.key, credit_microdollars: a.credit_microdollars, agent: a.agent ?? null, cap: limits(env).AGENT_TOPUP_DAILY_MICRODOLLARS }) },
  allocate: { access: USER, idempotent: true, handler: (book, a) => allocate(book, a.principal, a.principal.id, a.service, a.amount_microdollars) },
  withdraw: { access: USER, idempotent: true, handler: (book, a) => requestWithdrawal(book, a.principal, a.principal.id, a.service, a.amount_microdollars, 'balance') },
  move: { access: USER, idempotent: true, handler: (book, a) => requestWithdrawal(book, a.principal, a.principal.id, a.from, a.amount_microdollars, a.to) },
  set_rule: { access: USER, idempotent: true, handler: (book, a) => ({ rule: setRule(book, a.principal.id, a.service, a) }) },
  transfer: { access: USER, idempotent: true, handler: (book, a, env) => transfer(book, a.principal, { from: a.principal.id, to: a.to, amount_microdollars: a.amount_microdollars, memo: a.memo }, limits(env)) },

  // Services: the principal's id names the service, never the request body.
  service_by_key_hash: { access: INTERNAL, idempotent: false, handler: (book, a) => serviceByKeyHash(book, a.key_hash) },
  lease: { access: SERVICE, idempotent: true, handler: (book, a) => lease(book, { id: a.principal.id }, a.account, a.want_microdollars ?? 0) },
  // Each settlement in a batch is its own transaction (see settleBatch), so no outer one.
  settle: { access: SERVICE, idempotent: false, ownTransactions: true, handler: (book, a) => settleBatch(book, a) },
  // `into: 'allowance'` pays the user's allowance for this service instead of their balance. With
  // `spend_only` the user can spend it there but never take it out (T30).
  service_credit: { access: SERVICE, idempotent: true, handler: (book, a) => {
    assertAcct(a.account); assertAmount(a.amount_microdollars);
    assert(a.into === undefined || a.into === 'balance' || a.into === 'allowance', 400, 'invalid_request', 'into is balance or allowance');
    assert(a.spend_only === undefined || typeof a.spend_only === 'boolean', 400, 'invalid_request', 'spend_only is true or false');
    assert(!a.spend_only || a.into === 'allowance', 400, 'invalid_request', 'Spend-only credit goes into the allowance');
    book.ensureAccount(userAccount(a.account));
    const to = a.into === 'allowance' ? holdAccount(a.account, a.principal.id) : userAccount(a.account);
    if (a.into === 'allowance') book.ensureAccount(to);
    const posted = book.post({ kind: 'service_credit', principal: a.principal, memo: a.reason, ...(a.spend_only ? { meta: { spend_only: true } } : {}), legs: [{ account: revenueAccount(a.principal.id), amount: -a.amount_microdollars }, { account: to, amount: a.amount_microdollars }] });
    if (a.into === 'allowance') (a.spend_only ? addSpendOnly : returnedTo)(book, a.account, a.principal.id, a.amount_microdollars);
    return { txn_id: posted.txn_id };
  } },
  account_view: { access: SERVICE, idempotent: false, handler: (book, a) => serviceAccountView(book, a.principal.id, a.account) },
  // A paid sign-up (T14) is only for an account tally has never seen.
  signup_context: { access: SERVICE, idempotent: false, handler: (book, a, env) => {
    assertAcct(a.account); assertWithinBudget(book, limits(env));
    assert(!book.account(userAccount(a.account)), 409, 'account_exists', 'That account already exists; it adds money with a top-up');
    return { ok: true };
  } },
  prepare_signup: { access: SERVICE, idempotent: false, handler: (book, a, env) => {
    assertAcct(a.account); assertWithinBudget(book, limits(env));
    return prepareCheckout(book, { ...a, agent: null, checkout: { ...a.checkout, allocate_service: a.principal.id } }, limits(env), () => {
      assert(!book.account(userAccount(a.account)), 409, 'account_exists', 'That account already exists; it adds money with a top-up');
    });
  } },
  complete_signup: { access: SERVICE, idempotent: false, handler: (book, a) => completeCheckout(book, a) },

  // Payment processor (system:payments) and the local dev route (system:local).
  topup: { access: PROCESSOR, idempotent: false, handler: (book, a) => recordTopup(book, a, a.principal) },
  processor_fee: { access: PROCESSOR_OR_OPERATOR, idempotent: false, handler: (book, a) => recordProcessorFee(book, a, a.principal) },
  external_refund: { access: PROCESSOR, idempotent: false, handler: (book, a) => recordExternalRefund(book, a) },
  failed_refund: { access: PROCESSOR, idempotent: false, handler: (book, a) => recordFailedRefund(book, a) },
  dispute: { access: PROCESSOR, idempotent: false, handler: (book, a) => recordDispute(book, a) },
  save_card: { access: PROCESSOR, idempotent: false, handler: (book, a) => saveCard(book, a) },
  // The Worker's scheduled run (system:recharge) claims what to charge; processor's answer books it.
  recharge_claim: { access: RECHARGE, idempotent: false, handler: (book, a, env) => claimRecharges(book, { limits: limits(env), feeRule: topupFeeRule(env), newId: () => `rch_${crypto.randomUUID()}` }) },
  recharge_paid: { access: PROCESSOR, idempotent: false, handler: (book, a) => {
    const attempt = rechargeAttempt(book, a.recharge_id);
    assert(attempt, 404, 'not_found', 'No such recharge');
    // Book what the processor says it received: the attempt's credit at most, then its fee, then card cost.
    assertAmount(a.received_microdollars, 'received_microdollars');
    const credit = Math.min(attempt.credit, a.received_microdollars);
    const fee = Math.min(attempt.topup_fee, a.received_microdollars - credit);
    const booked = recordTopup(book, { session_id: a.payment_intent, payment_intent: a.payment_intent, account: attempt.account, credit_microdollars: credit, card_cost_microdollars: a.received_microdollars - credit - fee, topup_fee_microdollars: fee, memo: 'auto-recharge' }, a.principal);
    finishRecharge(book, { id: attempt.id, status: 'succeeded' });
    return booked;
  } },
  recharge_failed: { access: PROCESSOR_OR_RECHARGE, idempotent: false, handler: (book, a) => finishRecharge(book, { id: a.recharge_id, status: 'failed', code: a.code }) },
  // Monthly archive files (task B2): the Worker's archive run (system:archive) and the operator.
  archive_next: { access: ARCHIVE, idempotent: false, handler: book => ({ next: nextArchive(book) }) },
  archive_page: { access: ARCHIVE, idempotent: false, handler: (book, a) => archivePage(book, a) },
  archive_record: { access: ARCHIVE, idempotent: false, handler: (book, a) => recordArchive(book, a) },
  archives: { access: OPERATOR_OR_ARCHIVE, idempotent: false, handler: book => ({ archives: listArchives(book) }) },

  // Operator
  register_service: { access: OPERATOR, idempotent: false, handler: (book, a) => registerService(book, a) },
  list_services: { access: OPERATOR, idempotent: false, handler: book => ({ services: listServices(book) }) },
  opening: { access: OPERATOR, idempotent: true, handler: (book, a) => {
    assertServiceId(a.service); assertAcct(a.account); assertAmount(a.amount_microdollars);
    assert(getService(book, a.service), 404, 'unknown_service', 'No such service');
    book.ensureAccount(userAccount(a.account));
    const posted = book.post({ kind: 'opening', principal: a.principal, memo: a.memo ?? `opening balance from ${a.service}`, meta: { local_ref: a.local_ref ?? null },
      legs: [{ account: openingAccount(a.service), amount: -a.amount_microdollars }, { account: userAccount(a.account), amount: a.amount_microdollars }] });
    return { txn_id: posted.txn_id, balance_microdollars: book.balance(userAccount(a.account)) };
  } },
  reversal: { access: OPERATOR, idempotent: true, handler: (book, a) => { beforeReversal(book, a.txn_id); return book.reverse(a.txn_id, a.principal, a.memo); } },
  refund_create: { access: OPERATOR, idempotent: true, handler: (book, a) => createRefund(book, a.principal, a) },
  // A refund the processor definitively refused: reverse the posting (no idempotency key; once per txn).
  refund_failed: { access: OPERATOR, idempotent: false, handler: (book, a) => book.reverse(a.txn_id, a.principal, `Stripe refused refund ${a.refund_id}`) },
  freeze: { access: OPERATOR, idempotent: true, handler: (book, a) => { setFrozen(book, a.account, a.frozen, a.reason ?? null); return { account: a.account, frozen: !!a.frozen }; } },
  trial_balance: { access: OPERATOR, idempotent: false, handler: (book, a, env) => ({ ...trialBalance(book), loss_budget: lossBudget(book, limits(env)) }) },
  export_book: { access: OPERATOR, idempotent: false, handler: (book, a) => exportBook(book, a) },
  check: { access: PUBLIC, idempotent: false, handler: book => checkBooks(book) },
  // Public: aggregates of closed months only.
  monthly_books: { access: PUBLIC, idempotent: false, handler: book => monthlyBooks(book) },
  txn: { access: OPERATOR, idempotent: false, handler: (book, a) => book.txn(a.txn_id) ?? (() => { throw new LedgerError(404, 'unknown_transaction', 'No such transaction'); })() }
});

/**
 * Settles a batch of users for one service. Each item is its own transaction keyed by its
 * `settlement_id`, so one refused item never undoes another, and a retried batch posts nothing
 * twice.
 */
function settleBatch(book, args) {
  assert(Array.isArray(args.items) && args.items.length >= 1 && args.items.length <= 500, 400, 'invalid_batch', 'items must hold 1–500 settlements');
  return {
    results: args.items.map(item => {
      try {
        assert(typeof item?.settlement_id === 'string', 400, 'idempotency_key_required', 'Every settlement needs a settlement_id');
        return book.storageTransaction(() => book.idempotent(args.principal, `settle:${item.settlement_id}`, JSON.stringify(item), () => settle(book, { id: args.principal.id }, item)));
      } catch (error) {
        if (!(error instanceof LedgerError)) throw error;
        return { settlement_id: item?.settlement_id ?? null, account: item?.account ?? null, ...error.toJSON(), status: error.status };
      }
    })
  };
}

export class LedgerDO {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    this.now = () => Date.now();
    this.book = new Book(ctx.storage.sql, () => this.now());
    // One transaction per settlement inside a batch.
    this.book.storageTransaction = fn => ctx.storage.transactionSync(fn);
    ctx.storage.transactionSync(() => this.book.migrate());
  }

  /** Runs one operation in its own transaction; returns its result or throws LedgerError. */
  call(op, args = {}) {
    const spec = Object.hasOwn(OPS, op) ? OPS[op] : null;
    if (!spec) throw new LedgerError(400, 'unknown_op', `Unknown ledger operation: ${String(op).slice(0, 40)}`);
    const normalized = args.principal ? { ...args, principal: this.book.normalizePrincipal(args.principal) } : args;
    assert(spec.access.allow(normalized.principal), 403, 'forbidden', spec.access.message);
    const run = () => spec.idempotent
      ? this.book.idempotent(normalized.principal, normalized.idempotency_key, normalized.request_hash, () => spec.handler(this.book, normalized, this.env))
      : spec.handler(this.book, normalized, this.env);
    if (spec.ownTransactions) return run();
    return this.ctx.storage.transactionSync(run);
  }

  async fetch(request) {
    let body;
    try { body = await request.json(); } catch { return json({ error: 'Invalid ledger request', code: 'invalid_request' }, 400); }
    try {
      const result = this.call(body.op, body.args);
      await this.scheduleWithdrawals();
      return json(result, 200);
    } catch (error) {
      if (error instanceof LedgerError) return json(error.toJSON(), error.status);
      console.error('ledger operation failed', body?.op, error?.message);
      return json({ error: 'Ledger operation failed', code: 'internal_error' }, 500);
    }
  }

  /** Runs withdrawals whose lease expired past its grace period, then re-arms. */
  async alarm() {
    this.ctx.storage.transactionSync(() => processDueWithdrawals(this.book));
    await this.scheduleWithdrawals();
  }

  async scheduleWithdrawals() {
    const next = this.book.row("SELECT MIN(due_at) AS next FROM withdrawals WHERE status = 'pending'")?.next ?? null;
    if (next === null) return;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
  }
}

function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
