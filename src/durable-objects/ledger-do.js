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
 * principal; `LedgerDO.call` checks each op's declared `OP_ACCESS` policy once before running its
 * idempotency wrapper and handler, and the posting rules (src/ledger/rules.js) check it again.
 */
import { Book } from '../ledger/book.js';
import { isPaymentPrincipal } from '../ledger/rules.js';
import { bindPaymentProvider } from '../ledger/payment-provider.js';
import { LedgerError, assert } from '../ledger/errors.js';
import { recordOpening, registerService, serviceByKeyHash, serviceCredit, listServices } from '../ledger/services.js';
import { allocate, lease, nextWithdrawalDue, processDueWithdrawals, requestWithdrawal, setRule, settleBatch } from '../ledger/allowances.js';
import { reverseTxn } from '../ledger/spend-only.js';
import { freezeAccount, transfer } from '../ledger/transfers.js';
import { createRefund, recordDispute, recordExternalRefund, recordFailedRefund, recordProcessorFee, recordTopup } from '../ledger/payments.js';
import { monthlyBooks } from '../ledger/books.js';
import { checkBooks, requireTxn, serviceAccountView, statement, trialBalance } from '../ledger/queries.js';
import { PAYMENT_PRINCIPAL } from '../ledger/accounts.js';
import { limits } from '../config.js';
import { topupFeeRule } from '../prices.js';
import { startAgentTopup } from '../ledger/agent-topups.js';
import { exportBook } from '../ledger/export.js';
import { exportAccount } from '../ledger/user-export.js';
import { accountSummary } from '../ledger/summary.js';
import { archivePage, listArchives, nextArchive, recordArchive } from '../ledger/archive.js';
import { claimRecharges, clearRecharge, finishRecharge, recordRechargePaid, saveCard, setRecharge } from '../ledger/recharge.js';
import { completeCheckout, prepareCheckout, prepareSignup, signupContext, topupContext } from '../ledger/checkouts.js';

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
 * the handler manages per-item transactions). Each handler is one call into `src/ledger/`.
 */
export const OPS = Object.freeze({
  bind_payment_provider: { access: PAYMENT_ADAPTER, idempotent: false, handler: (book, a) => bindPaymentProvider(book, a) },

  // Users
  statement: { access: USER, idempotent: false, handler: (book, a, env) => statement(book, a.principal.id, { cursor: a.cursor ?? null, limit: a.limit, limits: limits(env) }) },
  export_account: { access: USER, idempotent: false, handler: (book, a) => exportAccount(book, a.principal.id, { cursor: a.cursor ?? null, limit: a.limit }) },
  topup_context: { access: USER, idempotent: false, handler: (book, a, env) => topupContext(book, a.principal.id, limits(env)) },
  prepare_checkout: { access: USER, idempotent: false, handler: (book, a, env) => prepareCheckout(book, a, limits(env)) },
  complete_checkout: { access: USER, idempotent: false, handler: (book, a) => completeCheckout(book, a) },
  set_recharge: { access: USER, idempotent: true, handler: (book, a, env) => setRecharge(book, a.principal.id, a, limits(env)) },
  clear_recharge: { access: USER, idempotent: true, handler: (book, a) => clearRecharge(book, a.principal.id) },
  summary: { access: USER, idempotent: false, handler: (book, a) => accountSummary(book, a.principal.id, { site: a.site, origin: a.origin }) },
  agent_topup: { access: USER, idempotent: false, handler: (book, a, env) => startAgentTopup(book, { account: a.principal.id, key: a.key, credit_microdollars: a.credit_microdollars, agent: a.agent ?? null, cap: limits(env).AGENT_TOPUP_DAILY_MICRODOLLARS }) },
  allocate: { access: USER, idempotent: true, handler: (book, a) => allocate(book, a.principal, a.principal.id, a.service, a.amount_microdollars) },
  withdraw: { access: USER, idempotent: true, handler: (book, a) => requestWithdrawal(book, a.principal, a.principal.id, a.service, a.amount_microdollars, 'balance') },
  move: { access: USER, idempotent: true, handler: (book, a) => requestWithdrawal(book, a.principal, a.principal.id, a.from, a.amount_microdollars, a.to) },
  set_rule: { access: USER, idempotent: true, handler: (book, a) => ({ rule: setRule(book, a.principal.id, a.service, a) }) },
  transfer: { access: USER, idempotent: true, handler: (book, a, env) => transfer(book, a.principal, { from: a.principal.id, to: a.to, amount_microdollars: a.amount_microdollars, memo: a.memo }, limits(env)) },

  // Services: the principal's id names the service, never the request body.
  service_by_key_hash: { access: INTERNAL, idempotent: false, handler: (book, a) => serviceByKeyHash(book, a.key_hash) },
  lease: { access: SERVICE, idempotent: true, handler: (book, a) => lease(book, { id: a.principal.id }, a.account, a.want_microdollars ?? 0) },
  settle: { access: SERVICE, idempotent: false, ownTransactions: true, handler: (book, a) => settleBatch(book, a.principal, a.items) },
  service_credit: { access: SERVICE, idempotent: true, handler: (book, a) => serviceCredit(book, a.principal, a) },
  account_view: { access: SERVICE, idempotent: false, handler: (book, a) => serviceAccountView(book, a.principal.id, a.account) },
  signup_context: { access: SERVICE, idempotent: false, handler: (book, a, env) => signupContext(book, a.account, limits(env)) },
  prepare_signup: { access: SERVICE, idempotent: false, handler: (book, a, env) => prepareSignup(book, a, limits(env)) },
  complete_signup: { access: SERVICE, idempotent: false, handler: (book, a) => completeCheckout(book, a) },

  // Payment processor (system:payments) and the local dev route (system:local).
  topup: { access: PROCESSOR, idempotent: false, handler: (book, a) => recordTopup(book, a, a.principal) },
  processor_fee: { access: PROCESSOR_OR_OPERATOR, idempotent: false, handler: (book, a) => recordProcessorFee(book, a, a.principal) },
  external_refund: { access: PROCESSOR, idempotent: false, handler: (book, a) => recordExternalRefund(book, a) },
  failed_refund: { access: PROCESSOR, idempotent: false, handler: (book, a) => recordFailedRefund(book, a) },
  dispute: { access: PROCESSOR, idempotent: false, handler: (book, a) => recordDispute(book, a) },
  save_card: { access: PROCESSOR, idempotent: false, handler: (book, a) => saveCard(book, a) },
  recharge_claim: { access: RECHARGE, idempotent: false, handler: (book, a, env) => claimRecharges(book, { limits: limits(env), feeRule: topupFeeRule(env), newId: () => `rch_${crypto.randomUUID()}` }) },
  recharge_paid: { access: PROCESSOR, idempotent: false, handler: (book, a) => recordRechargePaid(book, a.principal, a) },
  recharge_failed: { access: PROCESSOR_OR_RECHARGE, idempotent: false, handler: (book, a) => finishRecharge(book, { id: a.recharge_id, status: 'failed', code: a.code }) },
  archive_next: { access: ARCHIVE, idempotent: false, handler: book => ({ next: nextArchive(book) }) },
  archive_page: { access: ARCHIVE, idempotent: false, handler: (book, a) => archivePage(book, a) },
  archive_record: { access: ARCHIVE, idempotent: false, handler: (book, a) => recordArchive(book, a) },
  archives: { access: OPERATOR_OR_ARCHIVE, idempotent: false, handler: book => ({ archives: listArchives(book) }) },

  // Operator
  register_service: { access: OPERATOR, idempotent: false, handler: (book, a) => registerService(book, a) },
  list_services: { access: OPERATOR, idempotent: false, handler: book => ({ services: listServices(book) }) },
  opening: { access: OPERATOR, idempotent: true, handler: (book, a) => recordOpening(book, a.principal, a) },
  reversal: { access: OPERATOR, idempotent: true, handler: (book, a) => reverseTxn(book, a.principal, a.txn_id, a.memo) },
  refund_create: { access: OPERATOR, idempotent: true, handler: (book, a) => createRefund(book, a.principal, a) },
  refund_failed: { access: OPERATOR, idempotent: false, handler: (book, a) => book.reverse(a.txn_id, a.principal, `Stripe refused refund ${a.refund_id}`) },
  freeze: { access: OPERATOR, idempotent: true, handler: (book, a) => freezeAccount(book, a) },
  trial_balance: { access: OPERATOR, idempotent: false, handler: (book, a, env) => trialBalance(book, limits(env)) },
  export_book: { access: OPERATOR, idempotent: false, handler: (book, a) => exportBook(book, a) },
  check: { access: PUBLIC, idempotent: false, handler: book => checkBooks(book) },
  monthly_books: { access: PUBLIC, idempotent: false, handler: book => monthlyBooks(book) },
  txn: { access: OPERATOR, idempotent: false, handler: (book, a) => requireTxn(book, a.txn_id) }
});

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
    const next = nextWithdrawalDue(this.book);
    if (next === null) return;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
  }
}

function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
