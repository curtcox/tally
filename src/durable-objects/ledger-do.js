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
import { assertAcct, assertServiceId, holdAccount, openingAccount, userAccount, revenueAccount } from '../ledger/accounts.js';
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

/** Writes keyed by the caller's Idempotency-Key; `args` carry `idempotency_key` and `request_hash`. */
const once = fn => (book, args, env) => book.idempotent(args.principal, args.idempotency_key, args.request_hash, () => fn(book, args, env));
const system = (args, ...ids) => assert(args.principal?.type === 'system' && ids.includes(args.principal.id), 403, 'forbidden', 'Only the payment processor may do this');
const needs = (args, type) => assert(args.principal?.type === type, 403, 'forbidden', `Only ${type} principals may do this`);

export const OPS = {
  bind_payment_provider: (book, a) => bindPaymentProvider(book, a),
  // Users
  statement: (book, a, env) => { needs(a, 'user'); book.ensureAccount(userAccount(a.principal.id)); return statement(book, a.principal.id, { cursor: a.cursor ?? null, limit: a.limit, limits: limits(env) }); },
  // Everything tally holds for the user (task B9).
  export_account: (book, a) => { needs(a, 'user'); book.ensureAccount(userAccount(a.principal.id)); return exportAccount(book, a.principal.id, { cursor: a.cursor ?? null, limit: a.limit }); },
  // When the account opened: the first week's deposit cap (PLAN §4.5) counts from here.
  topup_context: (book, a, env) => { needs(a, 'user'); assertWithinBudget(book, limits(env)); return { account_created_at: book.ensureAccount(userAccount(a.principal.id)).created_at, saved_customer: savedCustomer(book, a.principal.id) }; },
  prepare_checkout: (book, a, env) => { needs(a, 'user'); return prepareCheckout(book, a, limits(env)); },
  complete_checkout: (book, a) => { needs(a, 'user'); return completeCheckout(book, a); },
  // Auto-recharge (task B1). Clearing returns the forgotten Stripe customer for the Worker to delete.
  set_recharge: once((book, a, env) => { needs(a, 'user'); return setRecharge(book, a.principal.id, a, limits(env)); }),
  clear_recharge: once((book, a) => { needs(a, 'user'); return clearRecharge(book, a.principal.id); }),
  summary: (book, a) => { needs(a, 'user'); book.ensureAccount(userAccount(a.principal.id)); return accountSummary(book, a.principal.id, { site: a.site, origin: a.origin }); },
  agent_topup: (book, a, env) => { needs(a, 'user'); return startAgentTopup(book, { account: a.principal.id, key: a.key, credit_microdollars: a.credit_microdollars, agent: a.agent ?? null, cap: limits(env).AGENT_TOPUP_DAILY_MICRODOLLARS }); },
  allocate: once((book, a) => { needs(a, 'user'); return allocate(book, a.principal, a.principal.id, a.service, a.amount_microdollars); }),
  withdraw: once((book, a) => { needs(a, 'user'); return requestWithdrawal(book, a.principal, a.principal.id, a.service, a.amount_microdollars, 'balance'); }),
  move: once((book, a) => { needs(a, 'user'); return requestWithdrawal(book, a.principal, a.principal.id, a.from, a.amount_microdollars, a.to); }),
  set_rule: once((book, a) => { needs(a, 'user'); return { rule: setRule(book, a.principal.id, a.service, a) }; }),
  transfer: once((book, a, env) => { needs(a, 'user'); return transfer(book, a.principal, { from: a.principal.id, to: a.to, amount_microdollars: a.amount_microdollars, memo: a.memo }, limits(env)); }),

  // Services: the principal's id names the service, never the request body.
  service_by_key_hash: (book, a) => serviceByKeyHash(book, a.key_hash),
  lease: once((book, a) => { needs(a, 'service'); return lease(book, { id: a.principal.id }, a.account, a.want_microdollars ?? 0); }),
  // Each settlement in a batch is its own transaction (see settleBatch), so no outer one.
  settle: Object.assign((book, a) => { needs(a, 'service'); return settleBatch(book, a); }, { ownTransactions: true }),
  // `into: 'allowance'` pays the user's allowance for this service instead of their balance. With
  // `spend_only` the user can spend it there but never take it out (T30).
  service_credit: once((book, a) => {
    needs(a, 'service'); assertAcct(a.account); assertAmount(a.amount_microdollars);
    assert(a.into === undefined || a.into === 'balance' || a.into === 'allowance', 400, 'invalid_request', 'into is balance or allowance');
    assert(a.spend_only === undefined || typeof a.spend_only === 'boolean', 400, 'invalid_request', 'spend_only is true or false');
    assert(!a.spend_only || a.into === 'allowance', 400, 'invalid_request', 'Spend-only credit goes into the allowance');
    book.ensureAccount(userAccount(a.account));
    const to = a.into === 'allowance' ? holdAccount(a.account, a.principal.id) : userAccount(a.account);
    if (a.into === 'allowance') book.ensureAccount(to);
    const posted = book.post({ kind: 'service_credit', principal: a.principal, memo: a.reason, ...(a.spend_only ? { meta: { spend_only: true } } : {}), legs: [{ account: revenueAccount(a.principal.id), amount: -a.amount_microdollars }, { account: to, amount: a.amount_microdollars }] });
    if (a.into === 'allowance') (a.spend_only ? addSpendOnly : returnedTo)(book, a.account, a.principal.id, a.amount_microdollars);
    return { txn_id: posted.txn_id };
  }),
  account_view: (book, a) => { needs(a, 'service'); return serviceAccountView(book, a.principal.id, a.account); },
  // A paid sign-up (T14) is only for an account tally has never seen.
  signup_context: (book, a, env) => {
    needs(a, 'service'); assertAcct(a.account); assertWithinBudget(book, limits(env));
    assert(!book.account(userAccount(a.account)), 409, 'account_exists', 'That account already exists; it adds money with a top-up');
    return { ok: true };
  },
  prepare_signup: (book, a, env) => {
    needs(a, 'service'); assertAcct(a.account); assertWithinBudget(book, limits(env));
    return prepareCheckout(book, { ...a, agent: null, checkout: { ...a.checkout, allocate_service: a.principal.id } }, limits(env), () => {
      assert(!book.account(userAccount(a.account)), 409, 'account_exists', 'That account already exists; it adds money with a top-up');
    });
  },
  complete_signup: (book, a) => { needs(a, 'service'); return completeCheckout(book, a); },

  // Stripe's verified webhook (system:stripe) and the local dev route (system:local).
  topup: (book, a) => { assert(a.principal?.type === 'system', 403, 'forbidden', 'Top-ups come only from the payment processor'); return recordTopup(book, a, a.principal); },
  processor_fee: (book, a) => recordProcessorFee(book, a, a.principal),
  external_refund: (book, a) => recordExternalRefund(book, a),
  failed_refund: (book, a) => { assert(isPaymentPrincipal(a.principal), 403, 'forbidden', 'Only the verified processor reports failed refunds'); return recordFailedRefund(book, a); },
  dispute: (book, a) => recordDispute(book, a),
  save_card: (book, a) => { assert(isPaymentPrincipal(a.principal), 403, 'forbidden', 'Only the verified processor may report payments'); return saveCard(book, a); },
  // The Worker's scheduled run (system:recharge) claims what to charge; Stripe's answer books it.
  recharge_claim: (book, a, env) => { system(a, 'recharge'); return claimRecharges(book, { limits: limits(env), feeRule: topupFeeRule(env), newId: () => `rch_${crypto.randomUUID()}` }); },
  recharge_paid: (book, a) => {
    assert(isPaymentPrincipal(a.principal), 403, 'forbidden', 'Only the verified processor may report payments');
    const attempt = rechargeAttempt(book, a.recharge_id);
    assert(attempt, 404, 'not_found', 'No such recharge');
    // Book what Stripe says it received: the attempt's credit at most, then its fee, then card cost.
    assertAmount(a.received_microdollars, 'received_microdollars');
    const credit = Math.min(attempt.credit, a.received_microdollars);
    const fee = Math.min(attempt.topup_fee, a.received_microdollars - credit);
    const booked = recordTopup(book, { session_id: a.payment_intent, payment_intent: a.payment_intent, account: attempt.account, credit_microdollars: credit, card_cost_microdollars: a.received_microdollars - credit - fee, topup_fee_microdollars: fee, memo: 'auto-recharge' }, a.principal);
    finishRecharge(book, { id: attempt.id, status: 'succeeded' });
    return booked;
  },
  // Monthly archive files (task B2): the Worker's archive run (system:archive) and the operator.
  archive_next: (book, a) => { system(a, 'archive'); return { next: nextArchive(book) }; },
  archive_page: (book, a) => { system(a, 'archive'); return archivePage(book, a); },
  archive_record: (book, a) => { system(a, 'archive'); return recordArchive(book, a); },
  archives: (book, a) => { assert(a.principal?.type === 'operator' || (a.principal?.type === 'system' && a.principal.id === 'archive'), 403, 'forbidden', 'Operator only'); return { archives: listArchives(book) }; },
  recharge_failed: (book, a) => { assert(isPaymentPrincipal(a.principal) || (a.principal?.type === 'system' && a.principal.id === 'recharge'), 403, 'forbidden', 'Only recharge or the verified processor may report failure'); return finishRecharge(book, { id: a.recharge_id, status: 'failed', code: a.code }); },

  // Operator
  register_service: (book, a) => { needs(a, 'operator'); return registerService(book, a); },
  list_services: (book, a) => { needs(a, 'operator'); return { services: listServices(book) }; },
  opening: once((book, a) => {
    needs(a, 'operator'); assertServiceId(a.service); assertAcct(a.account); assertAmount(a.amount_microdollars);
    assert(getService(book, a.service), 404, 'unknown_service', 'No such service');
    book.ensureAccount(userAccount(a.account));
    const posted = book.post({ kind: 'opening', principal: a.principal, memo: a.memo ?? `opening balance from ${a.service}`, meta: { local_ref: a.local_ref ?? null },
      legs: [{ account: openingAccount(a.service), amount: -a.amount_microdollars }, { account: userAccount(a.account), amount: a.amount_microdollars }] });
    return { txn_id: posted.txn_id, balance_microdollars: book.balance(userAccount(a.account)) };
  }),
  reversal: once((book, a) => { needs(a, 'operator'); beforeReversal(book, a.txn_id); return book.reverse(a.txn_id, a.principal, a.memo); }),
  refund_create: once((book, a) => { needs(a, 'operator'); return createRefund(book, a.principal, a); }),
  // A refund Stripe definitively refused: reverse the posting (no idempotency key; once per txn).
  refund_failed: (book, a) => { needs(a, 'operator'); return book.reverse(a.txn_id, a.principal, `Stripe refused refund ${a.refund_id}`); },
  freeze: once((book, a) => { needs(a, 'operator'); setFrozen(book, a.account, a.frozen, a.reason ?? null); return { account: a.account, frozen: !!a.frozen }; }),
  trial_balance: (book, a, env) => { needs(a, 'operator'); return { ...trialBalance(book), loss_budget: lossBudget(book, limits(env)) }; },
  export_book: (book, a) => { needs(a, 'operator'); return exportBook(book, a); },
  check: book => checkBooks(book),
  // Public: aggregates of closed months only.
  monthly_books: book => monthlyBooks(book),
  txn: (book, a) => { needs(a, 'operator'); return book.txn(a.txn_id) ?? (() => { throw new LedgerError(404, 'unknown_transaction', 'No such transaction'); })(); }
};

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
    const fn = Object.hasOwn(OPS, op) ? OPS[op] : null;
    if (!fn) throw new LedgerError(400, 'unknown_op', `Unknown ledger operation: ${String(op).slice(0, 40)}`);
    const normalized = args.principal ? { ...args, principal: this.book.normalizePrincipal(args.principal) } : args;
    if (fn.ownTransactions) return fn(this.book, normalized, this.env);
    return this.ctx.storage.transactionSync(() => fn(this.book, normalized, this.env));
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
